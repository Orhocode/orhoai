import spawn from "cross-spawn";
import type { AgentRunResult } from "./types.js";

/**
 * Spawn a CLI, stream its output, resolve with the exit code.
 * cross-spawn resolves Windows .cmd shims (e.g. npm-installed `claude`) and quotes
 * arguments correctly, so prompts with spaces and quotes reach the agent intact.
 */
export function runCli(
  command: string,
  args: string[],
  cwd: string,
  onOutput: (chunk: string) => void,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<AgentRunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const kill = () => child.kill();
    const timer = timeoutMs ? setTimeout(kill, timeoutMs) : undefined;
    signal?.addEventListener("abort", kill, { once: true });
    child.stdout?.on("data", (d: Buffer) => onOutput(d.toString()));
    child.stderr?.on("data", (d: Buffer) => onOutput(d.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", kill);
      resolve({ exitCode: code ?? -1 });
    });
  });
}

/** Return the CLI's --version output, or undefined if it is not installed. */
export function cliVersion(command: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = spawn(command, ["--version"], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    let out = "";
    child.stdout?.on("data", (d: Buffer) => (out += d.toString()));
    child.on("error", () => resolve(undefined));
    child.on("close", (code) => resolve(code === 0 ? out.trim() : undefined));
  });
}
