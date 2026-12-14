import spawn from "cross-spawn";
import type { AgentRunResult } from "./types.js";

/**
 * Spawn a CLI, stream its output, resolve with the exit code.
 * cross-spawn resolves Windows .cmd shims (e.g. npm-installed `claude`) and quotes
 * arguments correctly. cmd.exe still cannot pass line breaks in an argument, so CLIs
 * installed as .cmd shims receive multi-line prompts on stdin (`input`) instead.
 */
export function runCli(
  command: string,
  args: string[],
  cwd: string,
  onOutput: (chunk: string) => void,
  opts: { signal?: AbortSignal; timeoutMs?: number; env?: Record<string, string>; input?: string } = {},
): Promise<AgentRunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...opts.env },
      stdio: [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    if (opts.input !== undefined) child.stdin?.end(opts.input);
    const kill = () => child.kill();
    const timer = opts.timeoutMs ? setTimeout(kill, opts.timeoutMs) : undefined;
    opts.signal?.addEventListener("abort", kill, { once: true });
    child.stdout?.on("data", (d: Buffer) => onOutput(d.toString()));
    child.stderr?.on("data", (d: Buffer) => onOutput(d.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", kill);
      resolve({ exitCode: code ?? -1 });
    });
  });
}

/** Run a short command and capture its output (for version / auth checks). */
export function capture(
  command: string,
  args: string[],
  env?: Record<string, string>,
  timeoutMs = 20_000,
): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let out = "";
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout?.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr?.on("data", (d: Buffer) => (out += d.toString()));
    child.on("error", () => resolve({ code: -1, out }));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, out: out.trim() });
    });
  });
}

/** Return the CLI's --version output, or undefined if it is not installed. */
export async function cliVersion(command: string): Promise<string | undefined> {
  const r = await capture(command, ["--version"]);
  return r.code === 0 ? r.out.split("\n")[0] : undefined;
}
