import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeProvider } from "./fake-provider.js";

const home = await mkdtemp(join(tmpdir(), "lantern-swarm-"));
process.env.LANTERN_HOME = home;
const { runSwarm, parsePlan, pickWorkers, SWARM_MAX } = await import("../src/swarm.js");
const { newSession } = await import("../src/sessions.js");
const { relayChat } = await import("../src/cerebras.js");
const { TOOL_DEFS, NEEDS_APPROVAL, runTool } = await import("../src/tools.js");
const readTools = TOOL_DEFS.filter((t) => !NEEDS_APPROVAL.has(t.function.name));

let fake, work;
before(async () => {
  fake = await startFakeProvider();
  work = await mkdtemp(join(tmpdir(), "lantern-swarm-work-"));
  await writeFile(join(work, "notes.txt"), "alpha\n");
});
after(async () => {
  fake.server.close();
  await rm(home, { recursive: true, force: true });
  await rm(work, { recursive: true, force: true });
});
const link = (name, path) => ({ name, baseUrl: fake.url(path), apiKey: "k", model: "m" });
const run = async (providers, message) => {
  const events = [], calls = [], session = newSession(work);
  await runSwarm({ providers, root: work, session, message, emit: (e) => events.push(e), onCall: (c) => calls.push(c),
    chat: relayChat, readTools, runTool: (name, args) => runTool(name, work, args, { undo: [] }) });
  return { events, calls, session, of: (stage) => events.filter((e) => e.type === "swarm" && e.stage === stage) };
};

test("parsePlan reads a JSON array, a fenced one with chatter, objects, or a list", () => {
  assert.deepEqual(parsePlan('["a","b"]', 2), ["a", "b"]);
  assert.deepEqual(parsePlan('Sure!\n```json\n["a", "b", "c"]\n```\nDone.', 2), ["a", "b"]);
  assert.deepEqual(parsePlan('[{"task":"x"},{"part":"y"}]', 2), ["x", "y"]);
  assert.deepEqual(parsePlan("1. first thing\n2) second thing\n- third", 3), ["first thing", "second thing", "third"]);
  assert.equal(parsePlan('["only one"]', 2), null);
  assert.equal(parsePlan("no plan here", 2), null);
  assert.equal(parsePlan('["a", ""]', 2), null);
});

test("pickWorkers takes one worker per provider, skips links without a model, caps the swarm", () => {
  const p = (b, model = "m") => ({ name: b, baseUrl: `https://${b}.test/v1`, model });
  assert.deepEqual(pickWorkers([p("a"), { ...p("a"), baseUrl: "https://a.test/v1/" }, p("b", ""), p("c")]).map((x) => x.name), ["a", "c"]);
  assert.equal(pickWorkers("abcdefg".split("").map((x) => p(x))).length, SWARM_MAX);
  assert.deepEqual(pickWorkers(), []);
});

test("a swarm plans, runs one worker per provider at once, and combines into one answer", async () => {
  const { events, calls, session, of } = await run([link("one", "ok-s1"), link("two", "ok-s2"), link("three", "ok-s3")], "Review the notes");
  assert.deepEqual(of("plan")[0].workers.map((w) => w.name), ["one", "two", "three"]);
  const parts = of("parts")[0];
  assert.equal(parts.split, true);
  assert.deepEqual(parts.parts.map((p) => [p.name, p.task]), [["one", "part 1 of the job"], ["two", "part 2 of the job"], ["three", "part 3 of the job"]]);
  assert.deepEqual(of("worker").map((w) => [w.name, w.ok]).sort(), [["one", true], ["three", true], ["two", true]]);
  assert.deepEqual([of("combine")[0].reports, of("combine")[0].failed], [3, 0]);
  const done = events.find((e) => e.type === "assistant_done");
  assert.equal(done.text, "Hello from ok-s1.");
  assert.equal(events.at(-1).type, "done");
  assert.ok(!events.some((e) => e.type === "error"));
  // planner + combiner + its own worker on the first link, one worker call on each of the others
  const by = (n) => calls.filter((c) => c.provider.name === n).length;
  assert.deepEqual([by("one"), by("two"), by("three")], [3, 1, 1]);
  assert.ok(calls.every((c) => c.ok));
  assert.deepEqual(session.messages.map((m) => m.role), ["user", "assistant"]);
  assert.equal(session.messages[0].content, "Review the notes");
  assert.equal(session.usage.prompt, 12 * 5);
  assert.deepEqual(events.filter((e) => e.type === "usage").at(-1).total, session.usage);
});

test("a swarm needs two providers", async () => {
  const { events, calls, session } = await run([link("solo", "ok-s4")], "anything");
  assert.equal(events.length, 1);
  assert.match(events[0].message, /at least two/);
  assert.equal(calls.length, 0);
  assert.equal(session.messages.length, 0);
});

test("a worker whose provider is rate-limited is answered by another link", async () => {
  const { of, events } = await run([link("good", "ok-s5"), link("busy", "limited-s6")], "Check things");
  const busy = of("worker").find((w) => w.name === "busy");
  assert.equal(busy.ok, true);
  assert.equal(busy.by, "good");
  assert.equal(events.at(-1).type, "done");
});

test("when the plan can't be read every worker gets the whole task", async () => {
  const { of, events } = await run([link("vague", "noplan-s7"), link("other", "ok-s8")], "Explain the notes");
  assert.equal(of("parts")[0].split, false);
  assert.deepEqual(of("parts")[0].parts.map((p) => p.task), ["Explain the notes", "Explain the notes"]);
  assert.equal(events.at(-1).type, "done");
});

test("workers are read-only: a write is refused and nothing lands on disk", async () => {
  // The fake provider answers anything containing "write" with a write_file tool call.
  const { of, events } = await run([link("vague", "noplan-s9"), link("other", "ok-s10")], "write hello.txt for me");
  assert.deepEqual(of("worker").map((w) => w.ok), [true, true]);
  assert.deepEqual((await readdir(work)).sort(), ["notes.txt"]);
  assert.ok(!events.some((e) => e.type === "tool_request"));
});

test("if every worker fails the swarm says so instead of inventing an answer", async () => {
  const { events, session, of } = await run([link("a", "badkey-s11"), link("b", "badkey-s12")], "Do the thing");
  assert.deepEqual(of("worker").map((w) => w.ok), [false, false]);
  assert.match(events.at(-1).message, /Every worker in the swarm failed/);
  assert.ok(!events.some((e) => e.type === "assistant_done"));
  assert.equal(session.messages.length, 0);
});

test("/api/chat with swarm:true runs the swarm and feeds the key dashboard", async () => {
  await writeFile(join(home, "config.json"), JSON.stringify({ providers: [link("one", "ok-s13"), link("two", "ok-s14")], lastCwd: work }));
  const { startServer } = await import("../src/server.js");
  const { server } = await startServer(0);
  const port = server.address().port;
  try {
    const token = (await (await fetch(`http://127.0.0.1:${port}/`)).text()).match(/const TOKEN = "([^"]+)"/)[1];
    const headers = { "X-Lantern-Token": token, "Content-Type": "application/json" };
    const res = await fetch(`http://127.0.0.1:${port}/api/chat`, { method: "POST", headers, body: JSON.stringify({ message: "Summarise", swarm: true }) });
    const events = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(events.some((e) => e.type === "swarm" && e.stage === "combine"));
    assert.equal(events.at(-1).type, "done");
    const { keys } = await (await fetch(`http://127.0.0.1:${port}/api/keys`, { headers })).json();
    assert.deepEqual(keys.map((k) => [k.name, k.today.requests]), [["one", 3], ["two", 1]]);
  } finally {
    server.close();
  }
});
