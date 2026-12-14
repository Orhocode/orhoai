import type { AgentAdapter } from "./types.js";
import { antigravity } from "./antigravity.js";
import { claudeCode } from "./claude-code.js";
import { codex } from "./codex.js";
import { gemini } from "./gemini.js";

export * from "./types.js";
export { antigravity, claudeCode, codex, gemini };

/** Built-in adapters. Third-party adapters register through the plugin system (Phase 3). */
export const builtinAdapters: AgentAdapter[] = [claudeCode, codex, antigravity, gemini];
