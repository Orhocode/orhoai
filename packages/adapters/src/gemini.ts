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
  async authStatus(env) {
    const r = await capture("gemini", ["--version"], env);
    return { loggedIn: r.code === 0, detail: "Sign-in status is not reported by this CLI." };
  },
  run(req, onOutput) {
    const args = ["-p", req.prompt];
    if (req.model) args.push("--model", req.model);
    if (req.permission === "auto") args.push("--yolo");
    return runCli("gemini", args, req.cwd, onOutput, req);
  },
};
