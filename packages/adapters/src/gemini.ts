import type { AgentAdapter } from "./types.js";
import { capture, cliVersion, runCli } from "./cli.js";

/** Google Gemini CLI in non-interactive mode: `gemini -p`. Not verified yet (not installed here). */
export const gemini: AgentAdapter = {
  key: "gemini",
  displayName: "Gemini CLI",
  command: "gemini",
  accounts: { mode: "single", loginCommand: ["gemini"], logoutCommand: ["gemini"] },
  async detect() {
    const version = await cliVersion("gemini");
    return { installed: !!version, version };
  },
  async models() {
    return [];
  },
  async authStatus(env) {
    const r = await capture("gemini", ["--version"], env);
    return { loggedIn: r.code === 0, detail: "Sign-in status is not reported by this CLI." };
  },
  run(req, onOutput) {
    // Not verified (Gemini CLI not installed here). npm installs it as a .cmd shim, so the
    // prompt goes on stdin, which Gemini CLI reads in non-interactive mode.
    const args: string[] = [];
    if (req.model) args.push("--model", req.model);
    if (req.permission === "auto" || req.permission === "full") args.push("--yolo");
    return runCli("gemini", args, req.cwd, onOutput, { ...req, input: req.prompt });
  },
};
