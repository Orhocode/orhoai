import type { AgentAdapter } from "./types.js";
import { capture, cliVersion, collect, runCli } from "./cli.js";
import { newestSessionIn, parseJsonArray } from "./sessions.js";

interface OpenCodeEvent {
  type?: string;
  part?: {
    text?: string;
    tool?: string;
    state?: { status?: string; title?: string; input?: { filePath?: string; command?: string } };
    tokens?: { input?: number; output?: number };
    cost?: number;
  };
  error?: { data?: { message?: string }; message?: string };
}

/**
 * Turns `opencode run --format json` events into readable output and usage totals.
 * Exported for tests.
 */
export function openCodeEvents() {
  let buffer = "";
  const usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  let summary: string | undefined;
  const render = (e: OpenCodeEvent): string => {
    const p = e.part ?? {};
    if (e.type === "text" && p.text) {
      summary = p.text;
      return p.text + "\n";
    }
    if (e.type === "tool_use" && p.tool) {
      const what = p.state?.title ?? p.state?.input?.command ?? p.state?.input?.filePath ?? "";
      return `› ${p.tool} ${what}`.trimEnd() + "\n";
    }
    if (e.type === "step_finish") {
      usage.inputTokens += p.tokens?.input ?? 0;
      usage.outputTokens += p.tokens?.output ?? 0;
      usage.costUsd += p.cost ?? 0;
    }
    if (e.type === "error") return `Error: ${e.error?.data?.message ?? e.error?.message ?? "unknown"}\n`;
    return "";
  };
  return {
    usage,
    get summary() {
      return summary;
    },
    /** Feed raw stdout; returns the text to show. Non-JSON lines pass through. */
    push(chunk: string): string {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      return lines
        .map((l) => {
          const t = l.trim();
          if (!t) return "";
          try {
            return render(JSON.parse(t) as OpenCodeEvent);
          } catch {
            return l + "\n";
          }
        })
        .join("");
    },
  };
}

/**
 * OpenCode (opencode.ai): `opencode run`. Works with many providers, including free
 * OpenCode models and local Ollama models ("ollama/<model>" once Ollama is set up
 * as a provider). Credentials live in one place per computer.
 */
export const openCode: AgentAdapter = {
  key: "opencode",
  displayName: "OpenCode",
  command: "opencode",
  accounts: {
    mode: "single",
    loginCommand: ["opencode", "auth", "login"],
    logoutCommand: ["opencode", "auth", "logout"],
  },
  async resume(cwd, env) {
    // OpenCode groups sessions by repository (all worktrees share one), so --continue could
    // open another task's session. Pick the newest session started in this exact folder.
    const r = await collect("opencode", ["session", "list", "--format", "json"], cwd, { env, timeoutMs: 30_000 });
    const id = newestSessionIn(cwd, parseJsonArray(r.stdout));
    return id ? ["opencode", "--session", id] : undefined;
  },
  async detect() {
    const version = await cliVersion("opencode");
    return { installed: !!version, version };
  },
  async models(env) {
    const r = await capture("opencode", ["models"], env, 60_000);
    return r.out
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /^[\w.-]+\/[\w.:/-]+$/.test(l))
      .map((id) => ({ id, label: id }));
  },
  async authStatus(env) {
    // Free OpenCode models need no sign-in, so a working CLI counts as ready.
    const r = await capture("opencode", ["auth", "list"], env);
    // eslint-disable-next-line no-control-regex
    const plain = r.out.replace(/\x1b\[[0-9;]*m/g, "");
    const n = /(\d+)\s+credentials?/i.exec(plain)?.[1];
    return { loggedIn: r.code === 0, detail: n ? `${n} provider credential(s)` : "free models only" };
  },
  async run(req, onOutput) {
    // opencode picks its project folder from PWD, not the process cwd, so name it explicitly.
    const args = ["run", "--format", "json", "--dir", req.cwd];
    if (req.model) args.push("--model", req.model);
    if (req.permission === "read-only") args.push("--agent", "plan");
    if (req.permission === "auto" || req.permission === "full") args.push("--auto");
    const events = openCodeEvents();
    // The prompt goes on stdin: opencode is an npm .cmd shim on Windows.
    const res = await runCli(
      "opencode",
      args,
      req.cwd,
      (chunk) => {
        const text = events.push(chunk);
        if (text) onOutput(text);
      },
      { ...req, env: { ...req.env, PWD: req.cwd }, input: req.prompt },
    );
    const tail = events.push("\n");
    if (tail) onOutput(tail);
    return { ...res, ...events.usage, summary: events.summary };
  },
};
