import type { AgentAdapter } from "./types.js";
import { cliVersion, runCli } from "./cli.js";

/**
 * Google Antigravity CLI (`agy`) in print mode: `agy -p`.
 * Replaces Gemini CLI for individual Google accounts.
 */
export const antigravity: AgentAdapter = {
  key: "antigravity",
  displayName: "Antigravity CLI",
  async detect() {
    const version = await cliVersion("agy");
    return { installed: !!version, version };
  },
  run(req, onOutput) {
    const args = ["-p", req.prompt, "--output-format", "text"];
    if (req.model) args.push("--model", req.model);
    // `--mode plan` alone is advisory: in testing agy still wrote files. `--sandbox` blocks them.
    if (req.permission === "read-only") args.push("--mode", "plan", "--sandbox");
    if (req.permission === "supervised") args.push("--mode", "accept-edits");
    if (req.permission === "auto") args.push("--mode", "accept-edits", "--dangerously-skip-permissions");
    return runCli("agy", args, req.cwd, onOutput, req.signal, req.timeoutMs);
  },
};
