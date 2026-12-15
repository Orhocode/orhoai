import { spawn } from "node:child_process";

export interface GateCommandResult {
  command: string;
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
  /** Last part of combined stdout/stderr. */
  output: string;
}

export interface GateResult {
  ok: boolean;
  results: GateCommandResult[];
}

export interface GateOptions {
  /** Per command. Default 10 minutes. */
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: Record<string, string>;
  /** Keep this many trailing characters of output per command. */
  maxOutput?: number;
}

/**
 * Run a task's acceptance commands (e.g. `pnpm test`) in its worktree, in order,
 * stopping at the first failure. Commands come from the project config and the
 * approved plan, and run through the shell like they would in a terminal.
 */
export async function runGate(commands: string[], cwd: string, opts: GateOptions = {}): Promise<GateResult> {
  const results: GateCommandResult[] = [];
  for (const command of commands) {
    const r = await runOne(command, cwd, opts);
    results.push(r);
    if (r.exitCode !== 0) return { ok: false, results };
  }
  return { ok: true, results };
}

function runOne(command: string, cwd: string, opts: GateOptions): Promise<GateCommandResult> {
  const max = opts.maxOutput ?? 4000;
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      env: { ...process.env, CI: "1", ...opts.env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    let timedOut = false;
    const append = (d: Buffer) => {
      output += d.toString();
      if (output.length > max * 2) output = output.slice(-max);
    };
    const kill = () => {
      if (process.platform === "win32" && child.pid) {
        spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true });
      } else child.kill("SIGKILL");
    };
    const timer = setTimeout(
      () => {
        timedOut = true;
        kill();
      },
      opts.timeoutMs ?? 10 * 60_000,
    );
    opts.signal?.addEventListener("abort", kill, { once: true });
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    const done = (code: number) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", kill);
      resolve({
        command,
        exitCode: timedOut ? -1 : code,
        timedOut,
        durationMs: Date.now() - started,
        output: output.slice(-max),
      });
    };
    child.on("error", (e) => {
      output += String(e);
      done(-1);
    });
    child.on("close", (code) => done(code ?? -1));
  });
}

/** A failure description the agent can act on in its next attempt. */
export function describeGateFailure(g: GateResult): string {
  const failed = g.results.find((r) => r.exitCode !== 0);
  if (!failed) return "";
  const why = failed.timedOut ? "timed out" : `exited with code ${failed.exitCode}`;
  return `Acceptance check \`${failed.command}\` ${why}.\n\nOutput (last part):\n${failed.output.trim()}`;
}
