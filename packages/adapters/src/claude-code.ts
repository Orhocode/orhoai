import type { AgentAdapter } from "./types.js";
import { capture, cliVersion, runCli } from "./cli.js";

/** Claude Code in headless mode: `claude -p`. Accounts isolated by CLAUDE_CONFIG_DIR. */
export const claudeCode: AgentAdapter = {
  key: "claude-code",
  displayName: "Claude Code",
  command: "claude",
  accounts: {
    mode: "isolated",
    envVar: "CLAUDE_CONFIG_DIR",
    loginCommand: ["claude", "auth", "login"],
    logoutCommand: ["claude", "auth", "logout"],
  },
  async detect() {
    const version = await cliVersion("claude");
    return { installed: !!version, version };
  },
  async authStatus(env) {
    const r = await capture("claude", ["auth", "status"], env);
    try {
      const s = JSON.parse(r.out) as { loggedIn?: boolean; email?: string; authMethod?: string; subscriptionType?: string };
      const detail = [s.email, s.subscriptionType ?? s.authMethod].filter(Boolean).join(" · ");
      return { loggedIn: !!s.loggedIn, detail: detail || undefined };
    } catch {
      return { loggedIn: false, detail: r.out.slice(0, 200) || undefined };
    }
  },
  run(req, onOutput) {
    // Prompt on stdin: npm installs `claude` as a .cmd shim, and cmd.exe rejects line breaks in arguments.
    const args = ["-p", "--output-format", "text"];
    if (req.model) args.push("--model", req.model);
    if (req.permission === "read-only") args.push("--permission-mode", "plan");
    if (req.permission === "auto") args.push("--permission-mode", "acceptEdits");
    return runCli("claude", args, req.cwd, onOutput, { ...req, input: req.prompt });
  },
};
