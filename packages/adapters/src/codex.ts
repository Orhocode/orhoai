import type { AgentAdapter } from "./types.js";
import { cliVersion, runCli } from "./cli.js";

/** OpenAI Codex CLI in non-interactive mode: `codex exec`. */
export const codex: AgentAdapter = {
  key: "codex",
  displayName: "Codex",
  async detect() {
    const version = await cliVersion("codex");
    return { installed: !!version, version };
  },
  run(req, onOutput) {
    const args = ["exec"];
    if (req.model) args.push("--model", req.model);
    args.push("--sandbox", req.permission === "read-only" ? "read-only" : "workspace-write");
    args.push(req.prompt);
    return runCli("codex", args, req.cwd, onOutput, req.signal, req.timeoutMs);
  },
};
