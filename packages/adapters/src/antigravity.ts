import type { AgentAdapter } from "./types.js";
import { capture, cliVersion, runCli } from "./cli.js";

/**
 * Google Antigravity CLI (`agy`) in print mode: `agy -p`.
 * Replaces Gemini CLI for individual Google accounts.
 *
 * agy keeps its sign-in in the OS credential store, not in a config directory
 * (an isolated home dir still showed the signed-in account), so it supports one
 * account at a time: switching = `agy logout` + `agy login`.
 */
export const antigravity: AgentAdapter = {
  key: "antigravity",
  displayName: "Antigravity CLI",
  command: "agy",
  accounts: { mode: "single", loginCommand: ["agy", "login"], logoutCommand: ["agy", "logout"] },
  async detect() {
    const version = await cliVersion("agy");
    return { installed: !!version, version };
  },
  async authStatus(env) {
    // `agy usage` prints quota rows only when signed in.
    const r = await capture("agy", ["usage"], env);
    const loggedIn = r.code === 0 && /Remaining/i.test(r.out);
    const quota = r.out.split("\n").find((l) => /Gemini Models\s+Five Hour/i.test(l));
    return { loggedIn, detail: loggedIn ? quota?.replace(/\s+/g, " ").trim() : r.out.slice(0, 200) || undefined };
  },
  run(req, onOutput) {
    // agy does not read the prompt from stdin, but it is a native binary (no cmd.exe),
    // so a multi-line argument is passed intact. `-p=<prompt>` keeps it attached to the flag.
    const args = [`-p=${req.prompt}`, "--output-format", "text"];
    if (req.model) args.push("--model", req.model);
    // `--mode plan` alone is advisory: in testing agy still wrote files. `--sandbox` blocks them.
    if (req.permission === "read-only") args.push("--mode", "plan", "--sandbox");
    if (req.permission === "supervised") args.push("--mode", "accept-edits");
    if (req.permission === "auto") args.push("--mode", "accept-edits", "--dangerously-skip-permissions");
    return runCli("agy", args, req.cwd, onOutput, req);
  },
};
