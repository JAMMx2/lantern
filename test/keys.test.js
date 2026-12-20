import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeProvider } from "./fake-provider.js";

// Scratch home BEFORE the server (and its config) is imported.
const home = await mkdtemp(join(tmpdir(), "lantern-keys-"));
process.env.LANTERN_HOME = home;
const SECRET = "csk-supersecretkey-1234567890abcd";

const { rateLimits, maskKey, recordCall, recordCheck, keyReport, dayKey } = await import("../src/keys.js");
const { relayChat, relayStatus } = await import("../src/cerebras.js");

let fake, server, port, token;
const url = (p) => `http://127.0.0.1:${port}${p}`;
before(async () => {
  fake = await startFakeProvider();
  await writeFile(join(home, "config.json"), JSON.stringify({
    providers: [
      { name: "good", baseUrl: fake.url("ok-keys"), apiKey: SECRET, model: "llama-3.3-70b" },
      { name: "bad", baseUrl: fake.url("badkey-keys"), apiKey: "gsk_wrong-key-0000000000zzzz", model: "m" },
    ],
  }));
  const { startServer } = await import("../src/server.js");
  ({ server } = await startServer(0));
  port = server.address().port;
  token = (await (await fetch(url("/"))).text()).match(/const TOKEN = "([^"]+)"/)[1];
});
after(async () => {
  server.close(); fake.server.close();
  await rm(home, { recursive: true, force: true });
});

test("rateLimits keeps every window a provider sends and ignores everything else", () => {
  assert.equal(rateLimits(null), null);
  assert.equal(rateLimits(new Headers({ "content-type": "text/plain" })), null);
  const r = rateLimits(new Headers({
    "x-ratelimit-limit-requests": "14400", "x-ratelimit-remaining-requests": "14399", "x-ratelimit-reset-requests": "6s",
    "x-ratelimit-limit-tokens-minute": "6000", "x-ratelimit-remaining-tokens-minute": "5983",
    "x-ratelimit-remaining-tokens": "not-a-number", "retry-after": "7",
  }));
  assert.equal(r.retryAfter, 7);
  assert.deepEqual(r.windows.find((w) => w.kind === "requests"), { kind: "requests", window: "", limit: 14400, remaining: 14399, reset: "6s" });
  assert.deepEqual(r.windows.find((w) => w.kind === "tokens"), { kind: "tokens", window: "minute", limit: 6000, remaining: 5983 });
  assert.equal(r.windows.length, 2);
  // A bare retry-after still comes through (a 429 with no other headers).
  assert.deepEqual(rateLimits({ "Retry-After": "30" }), { windows: [], retryAfter: 30 });
});

test("maskKey shows at most the last four characters", () => {
  assert.equal(maskKey(SECRET), "…abcd");
  assert.equal(maskKey("short"), "…");
  assert.equal(maskKey("local"), "");
  assert.equal(maskKey(""), "");
});

test("recordCall counts requests, failures and tokens per day; the file never holds a key", async () => {
  const p = { name: "x", baseUrl: "https://example.test/v1/", apiKey: SECRET, model: "m" };
  recordCall({ provider: p, ok: true, status: 200, ms: 321.4, usage: { prompt_tokens: 100, completion_tokens: 20 },
    rate: { windows: [{ kind: "requests", window: "day", limit: 10, remaining: 9 }], retryAfter: null } });
  recordCall({ provider: p, ok: false, status: 429, ms: 12, reason: "rate-limited" });
  recordCall(null); recordCall({}); // ignored, never throws
  const [row] = keyReport([p], relayStatus([p]));
  assert.deepEqual(row.today, { requests: 2, ok: 1, failed: 1, prompt: 100, completion: 20 });
  assert.deepEqual(row.total, row.today);
  assert.equal(row.last.ok, false);
  assert.equal(row.last.reason, "rate-limited");
  assert.equal(row.last.status, 429);
  assert.equal(row.limits.windows[0].remaining, 9);
  assert.equal(row.key, "…abcd");
  assert.equal(row.baseUrl, "https://example.test/v1");
  assert.ok(!("apiKey" in row));
  const saved = await readFile(join(home, "usage.json"), "utf8");
  assert.ok(!saved.includes(SECRET) && !saved.includes("abcd"));
  assert.ok(JSON.parse(saved).providers["https://example.test/v1"].days[dayKey()]);
});

test("only the last 30 days are kept", async () => {
  const p = { name: "old", baseUrl: "https://old.test/v1", apiKey: "k" };
  const days = {};
  for (let i = 1; i <= 40; i++) days[`2025-01-${String(i).padStart(2, "0")}`] = { requests: 1, ok: 1, failed: 0, prompt: 1, completion: 1 };
  const file = join(home, "usage.json");
  const data = JSON.parse(await readFile(file, "utf8"));
  data.providers["https://old.test/v1"] = { days };
  await writeFile(file, JSON.stringify(data));
  recordCall({ provider: p, ok: true, status: 200, ms: 1 });
  const [row] = keyReport([p]);
  assert.equal(row.days, 30);
  assert.equal(row.today.requests, 1);
});

test("a corrupt usage file is replaced, not fatal", async () => {
  await writeFile(join(home, "usage.json"), "{not json");
  const p = { name: "y", baseUrl: "https://y.test/v1", apiKey: "k" };
  recordCall({ provider: p, ok: true, status: 200, ms: 5 });
  assert.equal(keyReport([p])[0].today.requests, 1);
});

test("relayChat reports every attempt, with limits and retry-after, and honours retry-after", async () => {
  const providers = [
    { name: "first", baseUrl: fake.url("limited-keys"), apiKey: "k", model: "m" },
    { name: "second", baseUrl: fake.url("ok-keys2"), apiKey: "k", model: "m" },
  ];
  const calls = [];
  const before = Date.now();
  const reply = await relayChat({ providers, messages: [{ role: "user", content: "hi" }], onCall: (c) => calls.push(c) });
  assert.equal(reply.content, "Hello from ok-keys2.");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].ok, false);
  assert.equal(calls[0].status, 429);
  assert.equal(calls[0].reason, "rate-limited");
  assert.equal(calls[0].rate.retryAfter, 7);
  assert.equal(calls[1].ok, true);
  assert.equal(calls[1].usage.prompt_tokens, 12);
  assert.equal(calls[1].rate.windows.length, 2);
  assert.ok(calls.every((c) => c.ms >= 0));
  // Benched for the 7 s the provider asked for, not the default minute.
  const until = relayStatus(providers)[0].until;
  assert.ok(until - before >= 6_500 && until - before <= 9_000, `benched ${until - before} ms`);
});

test("/api/keys needs the token and never returns a key", async () => {
  assert.equal((await fetch(url("/api/keys"))).status, 403);
  const res = await fetch(url("/api/keys"), { headers: { "X-Lantern-Token": token } });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(!text.includes(SECRET) && !text.includes("wrong-key"));
  const j = JSON.parse(text);
  assert.equal(j.day, dayKey());
  assert.deepEqual(j.keys.map((k) => [k.name, k.key, k.state]), [["good", "…abcd", "ready"], ["bad", "…zzzz", "ready"]]);
});

test("/api/keys/check tests every key and reports which work", async () => {
  assert.equal((await fetch(url("/api/keys/check"), { method: "POST" })).status, 403);
  const res = await fetch(url("/api/keys/check"), { method: "POST", headers: { "X-Lantern-Token": token } });
  const { keys } = await res.json();
  assert.equal(keys[0].check.ok, true);
  assert.equal(keys[0].check.models, 2); // the embedding model is filtered out
  assert.equal(keys[1].check.ok, false);
  assert.match(keys[1].check.error, /key/i);
  // A check is not a chat request: usage counts stay untouched.
  assert.equal(keys[0].today.requests, 0);
});

test("a chat through the server lands on the dashboard", async () => {
  const res = await fetch(url("/api/chat"), {
    method: "POST", headers: { "X-Lantern-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "hi" }),
  });
  assert.equal(res.status, 200);
  await res.text(); // drain the stream
  const { keys } = await (await fetch(url("/api/keys"), { headers: { "X-Lantern-Token": token } })).json();
  assert.equal(keys[0].today.requests, 1);
  assert.equal(keys[0].today.ok, 1);
  assert.equal(keys[0].today.prompt, 12);
  assert.equal(keys[0].today.completion, 5);
  assert.equal(keys[0].last.ok, true);
  assert.equal(keys[0].limits.windows.find((w) => w.kind === "tokens").remaining, 5983);
});

test("recordCheck stores the outcome", () => {
  recordCheck("https://z.test/v1/", { ok: false, ms: 40, error: "nope" });
  const [row] = keyReport([{ name: "z", baseUrl: "https://z.test/v1", apiKey: "k" }]);
  assert.deepEqual([row.check.ok, row.check.error, row.check.ms], [false, "nope", 40]);
});
