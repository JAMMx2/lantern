// A tiny OpenAI-compatible server for tests and local UI checks.
// Each first path segment is its own "provider", behaving by prefix:
// /ok…/v1, /limited…/v1 (429s on chat), /badkey…/v1 (401 everywhere).
// Chat replies stream as SSE; a user message containing "write" gets a
// write_file tool call first.
import http from "node:http";

const MODELS = ["llama-3.3-70b", "qwen-3-coder-480b", "text-embedding-3"];
// A formatted answer for messages that ask for a plan, to exercise the chat's Markdown.
const PLAN = "## Your week of meals\n\nHere's a simple plan:\n\n1. **Monday**: pasta with tomato sauce\n2. **Tuesday**: tacos\n   - use the leftover beans\n3. **Wednesday**: soup\n\n| Day | Cost |\n|---|--:|\n| Mon | $6 |\n| Tue | $8 |\n\n> Tip: cook double on Monday.\n\nMore ideas at https://example.com/recipes.";

// Rate-limit headers in two common spellings, for the key dashboard tests.
const LIMITS = {
  "x-ratelimit-limit-requests": "14400",
  "x-ratelimit-remaining-requests": "14399",
  "x-ratelimit-reset-requests": "6s",
  "x-ratelimit-limit-tokens-minute": "6000",
  "x-ratelimit-remaining-tokens-minute": "5983",
};

function sse(res, chunks) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Access-Control-Allow-Origin": "*", ...LIMITS });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.end("data: [DONE]\n\n");
}

export function startFakeProvider(port = 0) {
  const server = http.createServer((req, res) => {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    };
    if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
    const [, name, , route] = req.url.split("?")[0].split("/");
    const json = (code, body) => { res.writeHead(code, { "Content-Type": "application/json", ...cors }); res.end(JSON.stringify(body)); };
    if (name.startsWith("badkey")) return json(401, { error: { message: "Invalid API key" } });
    if (route === "models") return json(200, { data: (name.startsWith("empty") ? [] : MODELS).map((id) => ({ id })) });
    if (route === "pull") {
      // Ollama's /api/pull: NDJSON progress, or an error line.
      res.writeHead(200, { "Content-Type": "application/x-ndjson", ...cors });
      if (name.startsWith("pullfail")) return res.end(JSON.stringify({ error: "pull model manifest: file does not exist" }) + "\n");
      const lines = [{ status: "pulling manifest" }, { status: "pulling 6a0746a1ec1a", total: 4_683_073_184, completed: 2_000_000_000 },
        { status: "pulling 6a0746a1ec1a", total: 4_683_073_184, completed: 4_683_073_184 }, { status: "success" }];
      return res.end(lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    }
    if (route !== "chat") return json(404, { error: { message: "not found" } });
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (name.startsWith("limited")) {
        res.writeHead(429, { "Content-Type": "application/json", "retry-after": "7", ...cors });
        return res.end(JSON.stringify({ error: { message: "Too many requests" } }));
      }
      const body = JSON.parse(raw || "{}");
      const last = (body.messages || []).at(-1) || {};
      const usage = { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 };
      // A swarm planner prompt gets a JSON plan back (or chatter, from a "noplan…" provider).
      const sys = (body.messages || [])[0] || {};
      if (sys.role === "system" && /Reply with only a JSON array/.test(sys.content || "")) {
        const n = +(/exactly (\d+) parts/.exec(sys.content) || [])[1] || 2;
        const plan = name.startsWith("noplan") ? "Let me think about how to split this." : "Here you go:\n```json\n" + JSON.stringify(Array.from({ length: n }, (_, i) => `part ${i + 1} of the job`)) + "\n```";
        return sse(res, [{ choices: [{ delta: { content: plan } }] }, { choices: [], usage }]);
      }
      if (last.role === "user" && /write/i.test(last.content || "")) {
        return sse(res, [
          { choices: [{ delta: { content: "I'll create hello.txt." } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "write_file", arguments: "" } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ path: "hello.txt", content: "hi from lantern\n" }) } }] } }] },
          { choices: [], usage },
        ]);
      }
      const text = last.role === "tool" ? "Done. hello.txt is ready."
        : /\bplan\b/i.test(last.content || "") ? PLAN
        : `Hello from ${name}.`;
      sse(res, [...text.match(/[\s\S]{1,6}/g).map((t) => ({ choices: [{ delta: { content: t } }] })), { choices: [], usage }]);
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    resolve({ server, base, url: (name) => `${base}/${name}/v1` });
  }));
}

// `node test/fake-provider.js 4499` runs it standalone for manual UI checks.
if (import.meta.url === `file://${process.argv[1]}`) {
  const { base } = await startFakeProvider(Number(process.argv[2]) || 4499);
  console.log(`fake provider at ${base}/{ok,limited,badkey}/v1`);
}
