import { existsSync } from "node:fs";
import * as pty from "@lydell/node-pty";

export interface TerminalOpen {
  /** Folder the shell starts in (a task's worktree, or the repo). */
  cwd: string;
  /** Extra environment, e.g. the agent's account config dir. */
  env?: Record<string, string>;
  /** Run this in the shell right away (e.g. resume the agent's session). */
  command?: string;
  cols?: number;
  rows?: number;
}

/**
 * Interactive terminals for the app, each a real PTY running the user's shell. The renderer
 * draws them with xterm.js; keystrokes and output go over IPC. Terminals belong to the
 * window: they are killed when it closes.
 */
export class Terminals {
  private terms = new Map<string, pty.IPty>();
  private next = 1;

  constructor(
    private onData: (id: string, data: string) => void,
    private onExit: (id: string, code: number) => void,
  ) {}

  open(o: TerminalOpen): string {
    if (!existsSync(o.cwd)) throw new Error(`Folder not found: ${o.cwd}`);
    const id = `t${this.next++}`;
    const win = process.platform === "win32";
    const shell = win ? "powershell.exe" : process.env.SHELL || "/bin/bash";
    // Windows consoles default to an old code page: switch to UTF-8 so Unicode output
    // (test reporters, Turkish text) is not garbled.
    const args = win
      ? ["-NoLogo", "-NoExit", "-Command", "[Console]::InputEncoding=[Console]::OutputEncoding=[Text.Encoding]::UTF8"]
      : ["-l"];
    const p = pty.spawn(shell, args, {
      name: "xterm-256color",
      cols: o.cols ?? 100,
      rows: o.rows ?? 30,
      cwd: o.cwd,
      env: { ...process.env, ...o.env, TERM: "xterm-256color" } as Record<string, string>,
    });
    p.onData((d) => this.onData(id, d));
    p.onExit(({ exitCode }) => {
      this.terms.delete(id);
      this.onExit(id, exitCode);
    });
    this.terms.set(id, p);
    if (o.command) p.write(`${o.command}\r`);
    return id;
  }

  write(id: string, data: string): void {
    this.terms.get(id)?.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    if (cols > 0 && rows > 0) this.terms.get(id)?.resize(cols, rows);
  }

  kill(id: string): void {
    const p = this.terms.get(id);
    if (!p) return;
    this.terms.delete(id);
    try {
      p.kill();
    } catch {
      // Already gone.
    }
  }

  killAll(): void {
    for (const id of [...this.terms.keys()]) this.kill(id);
  }
}
