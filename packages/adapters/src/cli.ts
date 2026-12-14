import { spawn } from "node:child_process";
import type { AgentRunResult } from "./types.js";

/** Spawn a CLI, stream its output, resolve with the exit code. */
export function runCli(
  command: string,
  args: string[],
  cwd: string,
  onOutput: (chunk: string) => void,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<AgentRunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell: process.platform === "win32", signal });
    const timer = timeoutMs ? setTimeout(() => child.kill(), timeoutMs) : undefined;
    child.stdout.on("data", (d: Buffer) => onOutput(d.toString()));
    child.stderr.on("data", (d: Buffer) => onOutput(d.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ exitCode: code ?? -1 });
    });
  });
}

/** Return the CLI's --version output, or undefined if it is not installed. */
export function cliVersion(command: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = spawn(command, ["--version"], { shell: process.platform === "win32" });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.on("error", () => resolve(undefined));
    child.on("close", (code) => resolve(code === 0 ? out.trim() : undefined));
  });
}
