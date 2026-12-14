import type { AgentAdapter } from "./types.js";
import { cliVersion, runCli } from "./cli.js";

/** Google Gemini CLI in non-interactive mode: `gemini -p`. */
export const gemini: AgentAdapter = {
  key: "gemini",
  displayName: "Gemini CLI",
  async detect() {
    const version = await cliVersion("gemini");
    return { installed: !!version, version };
  },
  run(req, onOutput) {
    const args = ["-p", req.prompt];
    if (req.model) args.push("--model", req.model);
    if (req.permission === "auto") args.push("--yolo");
    return runCli("gemini", args, req.cwd, onOutput, req.signal, req.timeoutMs);
  },
};
