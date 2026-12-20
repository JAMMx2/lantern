// Key dashboard: what each link in the relay chain has done, and what its
// provider says is left. Counts, timings and limits only. The keys themselves
// are never written here and never sent to the page (only their last 4 chars).
import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const KEEP_DAYS = 30;
const dir = () => process.env.LANTERN_HOME || join(homedir(), ".lantern");
const file = () => join(dir(), "usage.json");
const baseOf = (u) => String(u || "").replace(/\/+$/, "");

/** Local calendar day, YYYY-MM-DD. */
export function dayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** "…a1b2" for a real key, "" for keyless local apps. Never more than 4 chars. */
export function maskKey(key) {
  const k = String(key || "");
  if (!k || k === "local") return "";
  return k.length > 8 ? "…" + k.slice(-4) : "…";
}

/**
 * Read whatever rate-limit headers a provider sent. Providers name these
 * differently (x-ratelimit-remaining-requests, …-requests-day, …-tokens-minute),
 * so this keeps every window it sees and reports it as sent, without guessing.
 * Returns null when the response carried none.
 */
export function rateLimits(headers) {
  if (!headers) return null;
  const entries = typeof headers.entries === "function" ? [...headers.entries()] : Object.entries(headers);
  const windows = new Map(); // "requests|day" -> { kind, window, limit?, remaining?, reset? }
  let retryAfter = null;
  for (const [rawName, rawValue] of entries) {
    const name = String(rawName).toLowerCase();
    const value = String(rawValue).trim();
    if (name === "retry-after") {
      const n = Number(value);
      if (Number.isFinite(n)) retryAfter = n;
      continue;
    }
    const m = /^x-ratelimit-(limit|remaining|reset)-(requests|tokens)(?:-([a-z0-9-]+))?$/.exec(name);
    if (!m) continue;
    const [, field, kind, window = ""] = m;
    const id = `${kind}|${window}`;
    const w = windows.get(id) || { kind, window };
    if (field === "reset") w.reset = value.slice(0, 40);
    else {
      const n = Number(value);
      if (Number.isFinite(n)) w[field] = n;
    }
    windows.set(id, w);
  }
  const list = [...windows.values()].filter((w) => w.limit != null || w.remaining != null);
  if (!list.length && retryAfter == null) return null;
  return { windows: list, retryAfter };
}

function load() {
  try {
    const raw = JSON.parse(readFileSync(file(), "utf8"));
    if (raw && typeof raw === "object" && raw.providers && typeof raw.providers === "object") return raw;
  } catch { /* missing or unreadable: start fresh */ }
  return { v: 1, providers: {} };
}

function save(data) {
  const d = dir();
  if (!existsSync(d)) mkdirSync(d, { recursive: true, mode: 0o700 });
  writeFileSync(file(), JSON.stringify(data), { mode: 0o600 });
}

function entryFor(data, baseUrl) {
  const b = baseOf(baseUrl);
  if (!data.providers[b]) data.providers[b] = { days: {} };
  const e = data.providers[b];
  if (!e.days || typeof e.days !== "object") e.days = {};
  return e;
}

function prune(entry) {
  const keep = Object.keys(entry.days).sort().slice(-KEEP_DAYS);
  for (const k of Object.keys(entry.days)) if (!keep.includes(k)) delete entry.days[k];
}

const blankDay = () => ({ requests: 0, ok: 0, failed: 0, prompt: 0, completion: 0 });

/**
 * Record one attempt against a provider. Best effort: a full disk or a
 * read-only home folder must never break a chat.
 * call: { provider, ok, status, ms, usage?, rate?, reason? }
 */
export function recordCall(call) {
  try {
    if (!call || !call.provider || !call.provider.baseUrl) return;
    const data = load();
    const e = entryFor(data, call.provider.baseUrl);
    const today = dayKey();
    const d = e.days[today] || (e.days[today] = blankDay());
    d.requests += 1;
    if (call.ok) d.ok += 1; else d.failed += 1;
    if (call.usage) {
      d.prompt += call.usage.prompt_tokens | 0;
      d.completion += call.usage.completion_tokens | 0;
    }
    e.last = {
      at: Date.now(),
      ok: Boolean(call.ok),
      status: call.status | 0,
      ms: Math.max(0, Math.round(call.ms || 0)),
      reason: call.ok ? "" : String(call.reason || "failed").slice(0, 80),
    };
    if (call.rate && call.rate.windows && call.rate.windows.length) {
      e.limits = { at: Date.now(), windows: call.rate.windows };
    }
    prune(e);
    save(data);
  } catch { /* best effort */ }
}

/** Record the result of a "check this key" probe. result: { ok, ms, models?, error? } */
export function recordCheck(baseUrl, result) {
  try {
    const data = load();
    const e = entryFor(data, baseUrl);
    e.check = {
      at: Date.now(),
      ok: Boolean(result.ok),
      ms: Math.max(0, Math.round(result.ms || 0)),
      models: result.models | 0,
      error: result.ok ? "" : String(result.error || "failed").slice(0, 200),
    };
    save(data);
  } catch { /* best effort */ }
}

/**
 * One row per link in the chain, ready for the page.
 * status = relayStatus(providers) from cerebras.js (ready / benched).
 */
export function keyReport(providers = [], status = []) {
  const data = load();
  const today = dayKey();
  return providers.map((p, i) => {
    const e = data.providers[baseOf(p.baseUrl)] || { days: {} };
    const total = blankDay();
    for (const d of Object.values(e.days || {})) {
      for (const k of Object.keys(total)) total[k] += d[k] | 0;
    }
    const s = status[i] || {};
    return {
      name: p.name || baseOf(p.baseUrl),
      baseUrl: baseOf(p.baseUrl),
      model: p.model || "",
      key: maskKey(p.apiKey),
      state: s.state || "ready",
      reason: s.reason || "",
      until: s.until || 0,
      today: { ...blankDay(), ...(e.days && e.days[today]) },
      total,
      days: Object.keys(e.days || {}).length,
      last: e.last || null,
      limits: e.limits || null,
      check: e.check || null,
    };
  });
}
