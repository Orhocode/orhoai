import type { AgentAdapter } from "./types.js";
import { capture, cliVersion, collect, lastJson, runCli } from "./cli.js";

/**
 * Permission rules that let Claude Code run the task's check commands in print mode,
 * where nobody can answer a permission prompt. Each command is allowed exactly; for
 * package-manager scripts (`npm test`, `pnpm run lint`) the script is allowed with any
 * extra arguments, so the agent can also run a single test file.
 */
export function bashRules(commands: string[]): string[] {
  const rules = new Set<string>();
  for (const raw of commands) {
    const cmd = raw.trim();
    if (!cmd) continue;
    // Claude Code runs shell commands through Bash, or PowerShell on Windows.
    for (const tool of ["Bash", "PowerShell"]) {
      rules.add(`${tool}(${cmd})`);
      const pm = cmd.match(/^(npm|pnpm|yarn|bun)(\s+run)?\s+([\w:.-]+)/);
      if (pm) rules.add(`${tool}(${pm[0]}:*)`);
    }
  }
  return [...rules];
}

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
  async models() {
    // Claude Code has no model list command; its aliases always map to the latest
    // model of each family the account can use.
    return [
      { id: "opus", label: "Opus (latest)" },
      { id: "sonnet", label: "Sonnet (latest)" },
      { id: "haiku", label: "Haiku (latest)" },
    ];
  },
  async authStatus(env) {
    const r = await capture("claude", ["auth", "status"], env);
    try {
      const s = JSON.parse(r.out) as {
        loggedIn?: boolean;
        email?: string;
        authMethod?: string;
        subscriptionType?: string;
      };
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
    if (req.permission !== "read-only" && req.allowedCommands?.length) {
      args.push("--allowedTools", ...bashRules(req.allowedCommands));
    }
    // Workers don't need the user's MCP connectors; skipping them saves time and noise.
    args.push("--strict-mcp-config");
    return runCli("claude", args, req.cwd, onOutput, { ...req, input: req.prompt });
  },
  async ask(req) {
    // Plan mode = read-only. --strict-mcp-config skips the user's MCP servers: the lead
    // only needs the repo, and connectors add cost and noise.
    const args = [
      "-p",
      "--output-format",
      "json",
      "--json-schema",
      JSON.stringify(req.schema),
      "--permission-mode",
      "plan",
      "--strict-mcp-config",
    ];
    if (req.model) args.push("--model", req.model);
    const r = await collect("claude", args, req.cwd, { ...req, input: req.prompt });
    const out = lastJson(r.stdout || r.stderr);
    if (out.is_error || out.structured_output === undefined) {
      throw new Error(`Claude Code returned no structured answer: ${String(out.result ?? r.stderr).slice(0, 300)}`);
    }
    const usage = (out.usage ?? {}) as { input_tokens?: number; output_tokens?: number };
    return {
      data: out.structured_output as never,
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
      costUsd: typeof out.total_cost_usd === "number" ? out.total_cost_usd : undefined,
    };
  },
};
