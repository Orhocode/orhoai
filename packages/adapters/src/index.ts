import type { AgentAdapter } from "./types.js";
import { antigravity } from "./antigravity.js";
import {
  LEAD_BLOCKED_TOOLS,
  LEAD_ROLE,
  bashRules,
  claudeCode,
  claudeStreamEvents,
  claudeUsage,
} from "./claude-code.js";
import { codex } from "./codex.js";
import { gemini } from "./gemini.js";
import { openCode, openCodeEvents } from "./opencode.js";

export * from "./types.js";
export { findCodexSession, newestSessionIn, samePath } from "./sessions.js";
export {
  claudeQuotaFile,
  claudeWindowLabel,
  parseAgyUsage,
  parseClaudeRateLimit,
  parseCodexRateLimits,
  readClaudeQuota,
  readCodexQuota,
  saveClaudeQuota,
  windowLabel,
} from "./quota.js";
export {
  LEAD_BLOCKED_TOOLS,
  LEAD_ROLE,
  antigravity,
  bashRules,
  claudeCode,
  claudeStreamEvents,
  claudeUsage,
  codex,
  gemini,
  openCode,
  openCodeEvents,
};

/** Built-in adapters. Third-party adapters register through the plugin system (Phase 3). */
export const builtinAdapters: AgentAdapter[] = [claudeCode, codex, antigravity, openCode, gemini];
