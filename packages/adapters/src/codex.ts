import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter, ModelOption } from "./types.js";
import { capture, cliVersion, runCli } from "./cli.js";
import { readCodexQuota } from "./quota.js";
import { findCodexSession } from "./sessions.js";

/** OpenAI Codex CLI in non-interactive mode: `codex exec`. Accounts isolated by CODEX_HOME. */
export const codex: AgentAdapter = {
  key: "codex",
  displayName: "Codex",
  command: "codex",
  accounts: {
    mode: "isolated",
    envVar: "CODEX_HOME",
    loginCommand: ["codex", "login"],
    logoutCommand: ["codex", "logout"],
  },
  async resume(cwd, env) {
    // `codex resume --last` is the newest session anywhere; find the newest one in this folder.
    const home = env?.CODEX_HOME ?? process.env.CODEX_HOME ?? join(homedir(), ".codex");
    const id = findCodexSession(home, cwd);
    return id ? ["codex", "resume", id] : undefined;
  },
  async detect() {
    const version = await cliVersion("codex");
    return { installed: !!version, version };
  },
  async quota(env) {
    return readCodexQuota(env?.CODEX_HOME ?? process.env.CODEX_HOME ?? join(homedir(), ".codex"));
  },
  async models(env) {
    // Codex caches the account's model catalog in CODEX_HOME/models_cache.json;
    // entries with visibility "list" are the ones its own picker shows.
    const home = env?.CODEX_HOME ?? process.env.CODEX_HOME ?? join(homedir(), ".codex");
    const read = (dir: string): ModelOption[] => {
      const f = join(dir, "models_cache.json");
      if (!existsSync(f)) return [];
      try {
        const data = JSON.parse(readFileSync(f, "utf8")) as {
          models?: { slug: string; display_name?: string; visibility?: string }[];
        };
        return (data.models ?? [])
          .filter((m) => m.visibility === "list")
          .map((m) => ({ id: m.slug, label: m.display_name ?? m.slug }));
      } catch {
        return [];
      }
    };
    // A freshly added account has no cache until Codex runs once; fall back to the default home.
    const own = read(home);
    return own.length ? own : read(join(homedir(), ".codex"));
  },
  async authStatus(env) {
    const r = await capture("codex", ["login", "status"], env);
    const line = r.out
      .split("\n")
      .filter((l) => !l.startsWith("WARNING"))
      .join(" ")
      .trim();
    return {
      loggedIn: r.code === 0 && /logged in/i.test(line) && !/not logged in/i.test(line),
      detail: line || undefined,
    };
  },
  run(req, onOutput) {
    const args = ["exec", "--skip-git-repo-check"];
    if (req.model) args.push("--model", req.model);
    // Full also lifts the sandbox, so it can write to shared folders outside the worktree.
    args.push(
      "--sandbox",
      req.permission === "read-only"
        ? "read-only"
        : req.permission === "full"
          ? "danger-full-access"
          : "workspace-write",
    );
    args.push("-"); // read the prompt from stdin (multi-line safe on every platform)
    return runCli("codex", args, req.cwd, onOutput, { ...req, input: req.prompt });
  },
};
