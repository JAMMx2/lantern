import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { SPARK_PROVIDERS } from "./spark.js";

// LANTERN_HOME overrides where config + session history live (tests, portable installs).
const DIR = process.env.LANTERN_HOME || join(homedir(), ".lantern");
const FILE = join(DIR, "config.json");

// v0.3: an ordered relay chain instead of a single provider.
const DEFAULTS = {
  providers: [], // [{ name, baseUrl, apiKey, model }]
  lastCwd: "",
};

export function nameFor(baseUrl = "") {
  if (baseUrl.includes("cerebras")) return "cerebras";
  if (baseUrl.includes("groq")) return "groq";
  if (baseUrl.includes("sambanova")) return "sambanova";
  if (baseUrl.includes("googleapis")) return "gemini";
  if (baseUrl.includes("mistral.ai")) return "mistral";
  if (baseUrl.includes("openrouter.ai")) return "openrouter";
  if (baseUrl.includes(":11434")) return "ollama";
  // Anything else in the catalog, matched by host (Cohere, Z.ai, Anthropic, …).
  try {
    const host = new URL(baseUrl).host;
    const hit = SPARK_PROVIDERS.find((p) => p.kind !== "local" && new URL(p.baseUrl).host === host);
    if (hit) return hit.id;
  } catch { /* not a URL */ }
  return "custom";
}

export function loadConfig() {
  try {
    if (!existsSync(FILE)) return { ...DEFAULTS };
    const raw = JSON.parse(readFileSync(FILE, "utf8"));
    const cfg = { ...DEFAULTS, ...raw };
    // Migrate a v0.2 single-provider config into a one-link chain.
    if ((!cfg.providers || !cfg.providers.length) && raw.apiKey) {
      cfg.providers = [
        {
          name: nameFor(raw.baseUrl || ""),
          baseUrl: raw.baseUrl || "https://api.cerebras.ai/v1",
          apiKey: raw.apiKey,
          model: raw.model || "",
        },
      ];
    }
    return cfg;
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveConfig(patch) {
  const next = { ...loadConfig(), ...patch };
  if (!existsSync(DIR)) mkdirSync(DIR, { recursive: true, mode: 0o700 });
  writeFileSync(FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
  return next;
}

export { FILE as CONFIG_PATH, DIR as CONFIG_DIR };
