import type { AgentAdapter } from "./types.js";
import { capture, cliVersion, collect, lastJson, runCli } from "./cli.js";
import { parseClaudeRateLimit, readClaudeQuota, saveClaudeQuota } from "./quota.js";
import type { QuotaReport } from "./types.js";

/**
 * Claude Code reports `input_tokens` without the prompt tokens it wrote to or read from
 * its cache. Count new input (fresh + written to cache); cache reads are cheap re-reads
 * of the same context and would swamp a token budget.
 */
export function claudeUsage(u: unknown): { inputTokens: number; outputTokens: number } {
  const x = (u ?? {}) as Record<string, number | undefined>;
  return {
    inputTokens: (x.input_tokens ?? 0) + (x.cache_creation_input_tokens ?? 0),
    outputTokens: x.output_tokens ?? 0,
  };
}

interface ClaudeBlock {
  type?: string;
  text?: string;
  name?: string;
  input?: { file_path?: string; command?: string; pattern?: string; description?: string };
}

/** Turns `claude -p --output-format stream-json --verbose` lines into readable output and usage. */
export function claudeStreamEvents() {
  let buffer = "";
  let summary: string | undefined;
  let quota: QuotaReport | undefined;
  const usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  const render = (e: Record<string, unknown>): string => {
    if (e.type === "rate_limit_event") {
      quota = parseClaudeRateLimit(e.rate_limit_info, new Date().toISOString()) ?? quota;
      return "";
    }
    if (e.type === "assistant") {
      const blocks = ((e.message as { content?: ClaudeBlock[] })?.content ?? []) as ClaudeBlock[];
      return blocks
        .map((b) => {
          if (b.type === "text" && b.text) {
            summary = b.text;
            return b.text + "\n";
          }
          if (b.type === "tool_use" && b.name) {
            const what = b.input?.command ?? b.input?.file_path ?? b.input?.pattern ?? b.input?.description ?? "";
            return `› ${b.name} ${String(what).split("\n")[0]}`.trimEnd() + "\n";
          }
          return "";
        })
        .join("");
    }
    if (typeof e.total_cost_usd === "number") {
      // The final result line.
      usage.costUsd = e.total_cost_usd;
      Object.assign(usage, claudeUsage(e.usage));
      if (e.is_error && typeof e.result === "string") return `Error: ${e.result}\n`;
    }
    return "";
  };
  return {
    usage,
    get summary() {
      return summary;
    },
    /** The account's limits from the last rate_limit_event, if any. */
    get quota() {
      return quota;
    },
    push(chunk: string): string {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      return lines
        .map((l) => {
          const t = l.trim();
          if (!t) return "";
          if (!t.startsWith("{")) return l + "\n";
          try {
            return render(JSON.parse(t) as Record<string, unknown>);
          } catch {
            return l + "\n";
          }
        })
        .join("");
    },
  };
}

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

/**
 * Who the lead is, above any project instructions: it answers in the requested JSON and never
 * carries out the work itself (OrhoAI's workers do, after the user approves the plan).
 */
export const LEAD_ROLE =
  "You are running as OrhoAI's lead agent, not as an interactive assistant. You only read the repository and answer with the requested JSON. Never carry out the work yourself, never start sub-agents, skills or workflows, never write or plan files on disk, and never wait for permission to write: OrhoAI's worker agents do all the work after the user approves the plan you put in the JSON. Project instructions (CLAUDE.md, AGENTS.md, skills) describe how the work must be done: put those requirements into the tasks you plan.";

/** Tools the lead must not use: sub-agents, plan-mode exit, skill runs. */
export const LEAD_BLOCKED_TOOLS = ["Task", "Agent", "ExitPlanMode", "Skill", "TodoWrite"];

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
  async quota(env) {
    // Claude Code has no quota command; it reports limits while it runs. Show the last seen.
    return readClaudeQuota(env?.CLAUDE_CONFIG_DIR);
  },
  async resume() {
    // Claude Code keeps sessions per folder: --continue picks this worktree's last one.
    return ["claude", "--continue"];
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
  async run(req, onOutput) {
    // Prompt on stdin: npm installs `claude` as a .cmd shim, and cmd.exe rejects line breaks in arguments.
    // stream-json: live output to render, and cost and tokens in the final result line.
    const args = ["-p", "--output-format", "stream-json", "--verbose"];
    if (req.model) args.push("--model", req.model);
    if (req.permission === "read-only") args.push("--permission-mode", "plan");
    if (req.permission === "auto" || req.permission === "full") args.push("--permission-mode", "acceptEdits");
    // Full: any shell command (print mode cannot ask). Otherwise only the task's checks.
    if (req.permission === "full") args.push("--allowedTools", "Bash", "PowerShell");
    else if (req.permission !== "read-only" && req.allowedCommands?.length) {
      args.push("--allowedTools", ...bashRules(req.allowedCommands));
    }
    // Workers don't need the user's MCP connectors; skipping them saves time and noise.
    args.push("--strict-mcp-config");
    const events = claudeStreamEvents();
    const res = await runCli(
      "claude",
      args,
      req.cwd,
      (chunk) => {
        const text = events.push(chunk);
        if (text) onOutput(text);
      },
      { ...req, input: req.prompt },
    );
    const tail = events.push("\n");
    if (tail) onOutput(tail);
    if (events.quota) saveClaudeQuota(req.env?.CLAUDE_CONFIG_DIR, events.quota);
    return { ...res, ...events.usage, summary: events.summary };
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
      // The project's own instructions and skills load here too (CLAUDE.md, film or deploy
      // workflows). They must not turn the lead into a worker: it only reads and answers.
      "--append-system-prompt",
      LEAD_ROLE,
      "--disallowedTools",
      ...LEAD_BLOCKED_TOOLS,
    ];
    if (req.model) args.push("--model", req.model);
    const r = await collect("claude", args, req.cwd, { ...req, input: req.prompt });
    const out = lastJson(r.stdout || r.stderr);
    if (out.is_error || out.structured_output === undefined) {
      throw new Error(`Claude Code returned no structured answer: ${String(out.result ?? r.stderr).slice(0, 300)}`);
    }
    const u = claudeUsage(out.usage);
    return {
      data: out.structured_output as never,
      inputTokens: u.inputTokens,
      outputTokens: u.outputTokens,
      costUsd: typeof out.total_cost_usd === "number" ? out.total_cost_usd : undefined,
    };
  },
};
