# Changelog

All notable changes to Lantern. Versions follow [semver](https://semver.org).

## 0.9.1 — 2026-12-20

### Added — Lantern Lite
- **`/swarm <task>` in Lite.** The same planner, parallel read-only workers and combiner as the app, running in the browser against the chain saved in Lite. Workers can list, read and search the workspace or folder; they cannot write.

### Developer
- `src/swarm.js` is now a shared module with no imports: the caller passes in `chat`, `readTools` and `runTool`. `npm run sync` embeds it in `lantern-lite.html` between its `<swarm>` markers, and `test/shared-sync.test.js` checks the copy.

## 0.9.0 — 2026-12-20

Stack your providers: one task, every provider in your chain working on it at once.

### Added — the app
- **`/swarm <task>`.** A planner splits the task into one part per provider (up to four). Each provider works its part at the same time, then one answer comes back, streamed like any other. If the task can't be split, every provider answers the whole thing from its own angle and the answers are merged.
- **Workers are read-only.** They can list, read and search your files and look at git. They cannot write, edit or run commands, so several models never touch the same file at once; any change still goes through the normal chat with its approval card.
- **Failover inside a swarm.** A worker whose provider is rate-limited or down is answered by the next link in the chain; the transcript says which provider answered. If every worker fails, Lantern says so instead of making up an answer.
- Swarm calls are counted in the Keys panel like any other request. A swarm costs roughly (workers + 2) requests per task.

### Added — both builds
- **Eleven more providers** in the catalog and the provider dropdown.
  - Free: **Cohere** (free trial key, 1,000 calls a month per Cohere's docs), **Z.ai** (GLM; Lantern only auto-picks its Flash models, the ones listed as free).
  - Paid, tried last: **Anthropic**, **DeepInfra**, **Nebius**, **Hyperbolic**, **Novita**, **Moonshot**, **Alibaba Model Studio**, **Scaleway** (first 1M tokens free, then billed), **Vercel AI Gateway**.
  - Recognised by key format: Anthropic (`sk-ant-`), Z.ai (`id.secret`). The rest are recognised when named on the key's line (`COHERE_API_KEY=…`) or by their endpoint URL.
- Every new base URL was checked to answer on its model-list route. None was tested with a live key.

### Not in this release
- `/swarm` is in the app only, not Lantern Lite.
- GitHub Models was considered and left out: GitHub retired it on July 30, 2026.

### Developer
- `src/swarm.js` (`runSwarm`, `parsePlan`, `pickWorkers`); `POST /api/chat` takes `swarm: true`. `nameFor` now resolves any catalog provider by host.
- `test/swarm.test.js`: 9 tests against the fake provider, which now answers planner prompts.

## 0.8.0 — 2026-12-20

Lantern now shows what every key is doing.

### Added — the app
- **Keys panel** (the **Keys** button, or `/keys`): one row per link in the chain with its status (working, resting after a rate limit, or rejected), today's requests, failures and tokens, a 30-day total, the last response time, and the rate limits the provider reported on its last answer (requests and tokens left, per window, as sent).
- **Check all keys** tests every key at once with one cheap model-list call each (8 second limit), so a dead key shows up before a chat hits it.
- Counts live in `~/.lantern/usage.json` (owner-only, last 30 days). The file holds counts, timings and limits, never a key; the page only ever sees a key's last four characters.

### Changed
- A rate-limited provider now rests for as long as its `Retry-After` header asks (5 seconds to 10 minutes) instead of always one minute.

### Not in this release
- Lantern Lite has no Keys panel yet. It runs in the browser, where most providers do not expose their rate-limit headers to the page. Its version string moves to 0.8.0 with the app; nothing else in Lite changed.

### Developer
- `src/keys.js` (`rateLimits`, `recordCall`, `recordCheck`, `keyReport`, `maskKey`), `GET /api/keys`, `POST /api/keys/check`. `relayChat` and `runAgent` take an optional `onCall` callback fired after every provider attempt.
- `test/keys.test.js`: 10 tests; the fake provider now sends rate-limit and `Retry-After` headers.

## 0.7.0 — 2026-10-26

Lantern becomes a free AI helper for people who have never used AI, not only a coding agent.

### Added — both builds
- **Home screen with things to try:** Write an email, Explain it simply, Fix my writing, Plan something, Brainstorm ideas, Quiz me, Make a web page, Read a document. A card fills the message box with a sentence to finish and selects the first `[blank]`; the hint line says what to do.
- **Guided free key:** setup walks through getting a free key from Gemini (a Google account is enough), Groq or Cerebras, with a button that opens the right page. Coming back to the tab puts the cursor in the paste box, and pasting connects by itself.
- **Everyday-helper instructions:** the model is told it's a friendly assistant for people who may never have used AI (questions, writing, explaining, planning, tutoring, building), to use file tools only when the request involves files or making something, and today's date (it changes once a day, so prompt caching still works).
- **Readable answers:** a shared, safe Markdown renderer (`src/markdown.js`) for headings, nested lists, numbered lists with a start, tables with alignment, quotes, rules, links and code. All text is escaped first, and links must be http(s) or mailto and open in a new tab without access to the page.

### Changed
- Setup reads as four plain steps: *Get a free AI key*, *Or use AI already on this computer*, *Your AI: check it, then save*, *Take it to another device*. "Spark" is now the **Connect** button, "Save chain" is **Save and start**, and successful connections name the service ("Connected Groq") instead of counting links.
- The message box says "Ask anything…"; the footer hint is written for non-programmers.

### Developer
- `scripts/sync-lite.js` is now `scripts/sync-shared.js` (`npm run sync`): it embeds `src/spark.js` in Lite and `src/markdown.js` in both pages, and `test/shared-sync.test.js` checks every copy, including that both pages render Markdown exactly like the module.
- `test/fake-provider.js` streams newlines correctly and answers "plan" requests with a formatted reply, for checking the renderer in the UI.

## 0.6.0 — 2026-10-22

Lantern now works with the AI people already have, with no terminal anywhere in the path, and recognises many more APIs.

### Added — AI on this computer
- **Finds local AI apps** on their usual ports: Ollama, LM Studio, Jan, GPT4All, Msty, KoboldCpp, llamafile / llama.cpp, Docker Model Runner, Text Generation WebUI and vLLM. Running apps with a model are added to the chain; setup scans automatically on first run (the app, and Lite when it isn't on a hosted page).
- **Installed but switched off** (the app): Lantern spots Ollama, LM Studio, Jan, GPT4All, Msty and Docker Desktop in their usual install folders and shows, in clicks, how to switch each server on. **Start Ollama** and **Start LM Studio's server** buttons do it for you; Jan, Msty and Docker Desktop get an Open button.
- **One-click model download into Ollama**, through Ollama's own API with a progress bar and Cancel. Lantern suggests the largest tool-capable coding model that fits the computer's memory (`qwen2.5-coder` 1.5B–14B, `qwen3-coder:30b`). Works in Lite too when Ollama allows the page.
- If nothing is installed, setup points to the normal Ollama and LM Studio installers.

### Added — more APIs
- Recognised by key format: **NVIDIA** (`nvapi-`), **Hugging Face** (`hf_`), **OpenAI** (`sk-proj-`), **xAI** (`xai-`), **Together AI** (`tgp_v1_`, or older keys named on their line), **Fireworks** (`fw_`); **DeepSeek** when named (`DEEPSEEK_API_KEY=sk-…`), since bare `sk-` keys could belong to several services.
- Providers now come in three kinds. Chains are ordered free cloud tiers, custom endpoints, AI on this computer, then **paid APIs last**, so money is only spent when nothing free can answer.
- The provider dropdown is grouped: Free cloud, On this computer, Paid cloud, Custom.
- Model picks for the new providers favour the cheaper capable model on paid APIs (`gpt-5-mini`, `deepseek-chat`, `grok-code-fast-1`).

### Changed
- An empty local app now says what to do ("Lantern can download one for you" for Ollama, "load a model in the app" elsewhere) instead of suggesting a terminal command.
- OpenAI's realtime, transcription, search and codex models are left out of model lists, since they don't take chat completions.
- "1 MODELS" reads "1 MODEL".

### Developer
- `src/local.js`: installed-app detection, start plans and Ollama pulls, all injectable for tests. `test/local.test.js` covers macOS, Windows and Linux paths, fixed start commands, pull progress and errors, and model-name checks.
- `discoverLocal`, `OLLAMA_MODELS` and `recommendOllamaModel` live in the shared `src/spark.js`.
- `GET /api/local`, `POST /api/local/start`, `POST /api/local/pull`.

## 0.5.0 — 2026-10-22

Setup goes from "fill in a form per provider" to "paste once", and your setup now travels between the app, Lite, and other devices.

### Added — both builds
- **Spark: paste anything.** One box at the top of setup takes API keys in any order (a whole `.env` file is fine), endpoint URLs, or a Lantern Pass. Keys are matched to providers by format (`csk-`, `gsk_`, `AIza`, `sk-or-v1-`) or by a provider named on the same or previous line; every link is tested in parallel, a tool-calling coding model is picked for each, and the chain is ordered fastest-first with Ollama last. The app also adds Ollama automatically when it's running locally. Pasting runs Spark immediately; Ctrl/Cmd+Enter re-runs it.
- **Lantern Pass.** Export the saved chain as a **sealed** pass (keys included, AES-256-GCM, PBKDF2-SHA256 600k) or a **recipe** (endpoints and models only). Passes are interchangeable between the app and Lite, and come with a link to the hosted Lite (`…/#pass=…`) that sets it up in one step. A suggested random passphrase (~78 bits) is offered.
- **Relay lights.** One lamp per link in the header (ready, answering, answered last, resting with a countdown). Click to open setup. Failovers show in the chat as `cerebras rate-limited · trying groq`.
- **More free providers:** Mistral and OpenRouter presets (OpenRouter prefers `:free` models).
- **Smarter Test button:** picks a coding model from the list instead of the alphabetically first one.
- `/spark` and `/pass` slash commands.

### Added — the app
- `POST /api/spark` and `POST /api/pass`; `/api/config` now returns the provider catalog the setup screen is built from.
- NDJSON events `relay` and `hop`.
- One-command start documented: `npx github:JAMMx2/lantern`.

### Added — Lantern Lite
- Opening a pass link removes the pass from the address bar and asks for the passphrase if the pass is sealed.
- The footer hint and the model's instructions point to `npx github:JAMMx2/lantern` when a task needs real commands.

### Changed
- Custom endpoints are named by host (`api.together.xyz`) instead of `custom`, so lamps and failover notes say where they point.
- Saved keyless links (Ollama, custom endpoints) no longer have to be re-tested every time setup is reopened.
- The setup card scrolls instead of clipping on short screens.

### Developer
- `src/spark.js` is shared: the app imports it and `npm run sync-lite` embeds it in `lantern-lite.html`. The suite fails if they drift, and also checks that a pass sealed by one build opens in the other.
- `test/fake-provider.js`: a local OpenAI-compatible stub (rate-limited, bad-key and tool-calling providers) used by the new relay tests and handy for UI work.
- CI runs `npm test` on Node 18, 20 and 22.

## 0.4.0 — 2026-10-13

### Fixed
- **The app could not start.** `src/agent.js` imported `src/tools.js`, which was never committed. The module is back, rebuilt with the full tool set below.
- The app's boot screen now shows the provider's real error (for example a rejected key) instead of a generic "couldn't reach your provider", and keeps the saved model selectable so a flaky connection doesn't block the composer.
- Lite: a saved chain whose provider is unreachable no longer bounces you back to the setup screen; it tells you why and keeps the saved model.
- Tool-call arguments that arrive malformed (trailing text, double-encoded JSON) are salvaged instead of silently becoming `{}`.

### Added — the app
- **Tools:** `edit_file` (exact-snippet replace), `search_files` (text/regex across the folder, skips `.git`/`node_modules`), and read-only `git` (status / diff / log) alongside `list_dir`, `read_file`, `write_file`, `run_command`.
- **Diff preview.** Approval cards for `write_file` on an existing file and for every `edit_file` show a unified diff with +/- line counts. New files still show their content.
- **Chat history with resume.** Every chat is saved to `~/.lantern/sessions/<id>.json` after each step. A **History** button lists saved chats; click one to continue it. Delete from the same panel.
- **`/undo`.** Reverts the last file Lantern wrote or edited in the chat (created files are removed, edited files restored). Repeat to step further back. Also `/history`, `/new`, `/help`.
- **Token usage** in the header (prompt / completion for the chat), fed by `stream_options.include_usage`; falls back gracefully on providers that reject the option.
- **`LANTERN.md`** in the working folder is loaded into the system prompt every turn (capped at 8k chars). The transcript notes when it was loaded.
- **CLI flags:** `--port`, `--dir`, `--model`, `--no-open`, `--version`, `--help`. `LANTERN_HOME` overrides `~/.lantern`.
- **Friendlier provider errors** for 401/403, 404, 429, 413, 5xx, DNS/connection failures, and a specific hint when Ollama isn't running.
- **Tests:** `npm test` runs a `node:test` suite covering path confinement (including symlink escapes), edit/undo, search, the diff engine, CLI parsing, and server auth/token checks. Still zero dependencies.
- `/api/config` reports the version; the header shows it.

### Added — Lantern Lite
- **Edit tool with diff preview** (`edit_file`) and **search** (`search_files`) in both real-folder and in-browser workspace modes.
- **Chat history** saved in this browser's `localStorage` (never leaves the device), with a History panel to resume or delete chats.
- **`/undo`** for the last file change, plus `/history`, `/new`, `/export`, `/help`.
- **Export** the current chat as Markdown.
- **Token usage** counter in the header.
- **`LANTERN.md`** project notes loaded from the workspace.
- Friendlier error messages, including the https-page-to-http-endpoint case and the Ollama `OLLAMA_ORIGINS` hint.
- A version string (`v0.4.0`) in the header and `<meta name="version">`.

### Changed
- UI labels use inline SVG icons instead of the `⚙` glyph (Settings, History, Export).
- README, SECURITY and CONTRIBUTING updated for the new tools, history files, flags and tests.

## 0.3.1 and earlier

Relay chain of OpenAI-compatible providers with automatic 429 failover, streaming responses, session token + Host check against drive-by requests, Lantern Lite with real-folder access on Chrome/Edge and an in-browser workspace elsewhere.
