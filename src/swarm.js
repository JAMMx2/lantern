// Swarm: one task, several providers at once.
//
//   planner (the chain, first link first) splits the task into parts
//   one worker per provider runs its part in parallel, READ-ONLY
//   combiner (the chain again) merges the reports into one answer
//
// Workers can list, read and search files and look at git, nothing else:
// several models writing to the same folder at once is how files get
// corrupted, so every change still goes through the normal chat, one at a
// time, with its approval card.
//
// Shared by both builds. The app imports this file; lantern-lite.html embeds
// a copy between its <swarm> markers (run `npm run sync` after editing).
// Keep it free of Node and DOM APIs: the caller passes in how to chat, which
// tools are read-only, and how to run one.

export const SWARM_MAX = 4;      // workers per swarm
export const WORKER_STEPS = 6;   // tool rounds each worker may take
const REPORT_CAP = 6000;         // chars of each report handed to the combiner

const baseOf = (u) => String(u || "").replace(/\/+$/, "");

/** One worker per distinct provider, in chain order, at most SWARM_MAX. */
export function pickWorkers(providers = []) {
  const seen = new Set(), out = [];
  for (const p of providers) {
    const b = baseOf(p && p.baseUrl);
    if (!b || !p.model || seen.has(b)) continue;
    seen.add(b); out.push(p);
    if (out.length === SWARM_MAX) break;
  }
  return out;
}

/**
 * Pull n sub-tasks out of the planner's reply. Accepts a JSON array (with or
 * without a code fence or chatter around it) or a numbered / bulleted list.
 * Returns null when the reply can't be read as exactly-or-more-than n parts.
 */
export function parsePlan(text, n) {
  const src = String(text || "");
  const clean = (list) => {
    const parts = list.map((s) => String(s == null ? "" : s).trim()).filter(Boolean);
    return parts.length >= n ? parts.slice(0, n) : null;
  };
  const a = src.indexOf("["), b = src.lastIndexOf("]");
  if (a >= 0 && b > a) {
    try {
      const arr = JSON.parse(src.slice(a, b + 1));
      if (Array.isArray(arr)) {
        const got = clean(arr.map((x) => (x && typeof x === "object" ? x.task || x.part || x.text || "" : x)));
        if (got) return got;
      }
    } catch { /* not JSON: try a list */ }
  }
  const lines = src.split(/\r?\n/).map((l) => /^\s*(?:\d+[.)]|[-*•])\s+(.+)$/.exec(l)).filter(Boolean).map((m) => m[1]);
  return clean(lines);
}

const PLANNER = (n) => `You are the planner for a team of ${n} AI assistants that work at the same time and cannot talk to each other.
Split the user's task into exactly ${n} parts. Each part must make sense on its own and say exactly what to produce.
If the task is one question that cannot be split, give each assistant a different angle on it instead (for example: answer it directly; look for mistakes and risks; find a simpler or cheaper way; check the facts and edge cases).
The assistants can read files in the user's project folder but cannot change anything or run commands.
Reply with only a JSON array of ${n} strings. No other text.`;

const WORKER = (root, names, n, task, part) => `You are one of ${n} AI assistants working at the same time on parts of a larger task. You cannot talk to the others.
You can look at the user's files${root ? ` in ${root}` : ""} with your tools (${names.join(", ")}). You cannot change files or run commands; if a change is needed, describe it exactly so it can be made afterwards.
Do your part and report what you found or produced. Be specific and keep it under 400 words. Do not pad.

The whole task:
${task}

Your part:
${part}`;

const COMBINER = `Several AI assistants each worked on a part of the user's task and reported back. Write the one answer the user asked for.
Use what is right in the reports, drop what is repeated, and where reports disagree say so and say which you trust and why.
Do not mention the assistants, the reports or this process unless a part failed and that leaves a gap the user should know about.`;

/**
 * @param {object} o
 * @param {Array}  o.providers  the relay chain [{name, baseUrl, apiKey, model}]
 * @param {string} o.root       working folder (workers may read it)
 * @param {object} o.session    { messages, usage }
 * @param {string} o.message    the task
 * @param {Function} o.emit     streams events to the page
 * @param {Function} [o.persist] saves the session
 * @param {Function} [o.onCall]  key dashboard hook, fired after every provider attempt
 * @param {Function} o.chat      relayChat-shaped: ({providers, messages, tools, onDelta, onProvider, onCall}) => reply
 * @param {Array}  o.readTools   tool definitions the workers may use (read-only ones only)
 * @param {Function} o.runTool   (name, args) => {ok, content} for those tools
 */
export async function runSwarm({ providers, root, session, message, emit, persist, onCall, chat, readTools = [], runTool }) {
  const READ_TOOLS = readTools;
  const READ_NAMES = new Set(READ_TOOLS.map((t) => t.function.name));
  const save = async () => { if (persist) { try { await persist(); } catch { /* best effort */ } } };
  const label = (p) => (p && (p.name || p.baseUrl)) || "provider";
  const addUsage = (u) => {
    if (!u) return;
    session.usage.prompt += u.prompt_tokens | 0;
    session.usage.completion += u.completion_tokens | 0;
  };

  const workers = pickWorkers(providers);
  if (workers.length < 2) {
    emit({ type: "error", message: "A swarm needs at least two different providers in your chain. Open Settings and add another key, then try /swarm again." });
    return;
  }
  const n = workers.length;
  emit({ type: "swarm", stage: "plan", workers: workers.map((p) => ({ name: label(p), model: p.model })) });

  // 1. plan
  let parts = null;
  try {
    const plan = await chat({ providers, messages: [{ role: "system", content: PLANNER(n) }, { role: "user", content: message }], onCall });
    addUsage(plan.usage);
    parts = parsePlan(plan.content, n);
  } catch { /* planning failed: fall through to the same task for everyone */ }
  const split = Boolean(parts);
  if (!parts) parts = workers.map(() => message);
  emit({ type: "swarm", stage: "parts", split, parts: parts.map((task, i) => ({ name: label(workers[i]), task })) });

  // 2. work, in parallel, read-only
  const runWorker = async (p, i) => {
    const started = Date.now();
    // Own provider first; the rest of the chain is the fallback if it is busy or down.
    const chain = [p, ...providers.filter((x) => baseOf(x.baseUrl) !== baseOf(p.baseUrl))];
    const messages = [
      { role: "system", content: WORKER(root, [...READ_NAMES], n, message, parts[i]) },
      { role: "user", content: parts[i] },
    ];
    let answeredBy = p;
    for (let step = 0; step < WORKER_STEPS; step++) {
      const last = step === WORKER_STEPS - 1;
      const reply = await chat({ providers: chain, messages, tools: last || !READ_TOOLS.length ? undefined : READ_TOOLS, onCall });
      addUsage(reply.usage);
      answeredBy = reply.provider || p;
      const calls = reply.tool_calls || [];
      if (!calls.length) {
        return { name: label(p), by: label(answeredBy), text: String(reply.content || "").trim(), ms: Date.now() - started };
      }
      messages.push({ role: "assistant", content: reply.content || "", tool_calls: calls });
      for (const call of calls) {
        const name = call.function?.name;
        let content;
        if (!READ_NAMES.has(name)) {
          content = "Not available: this assistant is read-only. Describe the change in your report instead.";
        } else {
          let args = {};
          try { args = JSON.parse(call.function?.arguments || "{}") || {}; } catch { args = {}; }
          try { content = (await runTool(name, args)).content; } catch (e) { content = e.message; }
        }
        messages.push({ role: "tool", tool_call_id: call.id, content: String(content) });
      }
    }
    throw new Error("ran out of steps");
  };

  const settled = await Promise.all(workers.map(async (p, i) => {
    try {
      const r = await runWorker(p, i);
      if (!r.text) throw new Error("returned nothing");
      emit({ type: "swarm", stage: "worker", index: i, name: r.name, by: r.by, ok: true, ms: r.ms });
      return r;
    } catch (e) {
      emit({ type: "swarm", stage: "worker", index: i, name: label(p), ok: false, note: String(e.message || e).slice(0, 200) });
      return null;
    }
  }));
  const reports = settled.map((r, i) => (r ? { ...r, part: parts[i] } : null)).filter(Boolean);
  if (!reports.length) {
    emit({ type: "usage", total: { ...session.usage } });
    emit({ type: "error", message: "Every worker in the swarm failed, so there is nothing to combine. Check your keys in the Keys panel and try again." });
    await save();
    return;
  }

  // 3. combine, streamed to the page like any answer
  emit({ type: "swarm", stage: "combine", reports: reports.length, failed: n - reports.length });
  const body = [
    `The task:\n${message}`,
    ...reports.map((r, i) => `Report ${i + 1}${split ? ` (part: ${r.part})` : ""}:\n${r.text.slice(0, REPORT_CAP)}`),
    n > reports.length ? `${n - reports.length} of ${n} parts failed and produced no report.` : "",
  ].filter(Boolean).join("\n\n---\n\n");
  let final;
  try {
    final = await chat({
      providers,
      messages: [{ role: "system", content: COMBINER }, { role: "user", content: body }],
      onDelta: (text) => emit({ type: "assistant_delta", text }),
      onProvider: (p) => emit({ type: "provider", name: label(p), model: p.model }),
      onCall,
    });
  } catch (e) {
    emit({ type: "usage", total: { ...session.usage } });
    emit({ type: "error", message: `The workers finished but combining their reports failed: ${e.message}` });
    await save();
    return;
  }
  addUsage(final.usage);
  emit({ type: "assistant_done", text: final.content || "" });
  emit({ type: "usage", total: { ...session.usage } });

  // The chat remembers the task and the combined answer, so follow-ups work.
  session.messages.push({ role: "user", content: message });
  session.messages.push({ role: "assistant", content: final.content || "" });
  await save();
  emit({ type: "done" });
}
