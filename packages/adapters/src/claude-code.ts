import type { AgentAdapter } from "./types.js";
import { cliVersion, runCli } from "./cli.js";

/** Claude Code in headless mode: `claude -p`. */
export const claudeCode: AgentAdapter = {
  key: "claude-code",
  displayName: "Claude Code",
  async detect() {
    const version = await cliVersion("claude");
    return { installed: !!version, version };
  },
  run(req, onOutput) {
    const args = ["-p", req.prompt, "--output-format", "text"];
    if (req.model) args.push("--model", req.model);
    if (req.permission === "read-only") args.push("--permission-mode", "plan");
    if (req.permission === "auto") args.push("--permission-mode", "acceptEdits");
    return runCli("claude", args, req.cwd, onOutput, req.signal, req.timeoutMs);
  },
};
