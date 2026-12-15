import type { AgentAdapter } from "./types.js";
import { capture, cliVersion, collect, lastJson, runCli } from "./cli.js";
import { parseAgyUsage } from "./quota.js";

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
  async resume() {
    return ["agy", "--continue"];
  },
  async detect() {
    const version = await cliVersion("agy");
    return { installed: !!version, version };
  },
  async models(env) {
    // `agy models` prints "<id>\t<label>" for every model the signed-in account can use.
    const r = await capture("agy", ["models"], env, 60_000);
    return r.out
      .split("\n")
      .map((l) => l.split("\t"))
      .filter((p) => p.length >= 2 && /^[\w.-]+$/.test(p[0]!.trim()))
      .map(([id, label]) => ({ id: id!.trim(), label: label!.trim() }));
  },
  async quota(env) {
    const r = await capture("agy", ["usage"], env);
    return r.code === 0 ? parseAgyUsage(r.out) : undefined;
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
    if (req.permission === "auto" || req.permission === "full")
      args.push("--mode", "accept-edits", "--dangerously-skip-permissions");
    return runCli("agy", args, req.cwd, onOutput, req);
  },
  async ask(req) {
    const args = [
      `-p=${req.prompt}`,
      "--output-format",
      "json",
      "--json-schema",
      JSON.stringify(req.schema),
      "--mode",
      "plan",
      "--sandbox",
    ];
    if (req.model) args.push("--model", req.model);
    const r = await collect("agy", args, req.cwd, req);
    const out = lastJson(r.stdout || r.stderr);
    if (out.status !== "SUCCESS" || out.structured_output === undefined) {
      throw new Error(`Antigravity returned no structured answer: ${String(out.response ?? r.stderr).slice(0, 300)}`);
    }
    const usage = (out.usage ?? {}) as { input_tokens?: number; output_tokens?: number };
    return { data: out.structured_output as never, inputTokens: usage.input_tokens, outputTokens: usage.output_tokens };
  },
};
