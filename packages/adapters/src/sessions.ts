import { closeSync, existsSync, openSync, readdirSync, readSync } from "node:fs";
import { join, resolve } from "node:path";

/** Same folder? Case-insensitive on Windows, separators normalised. */
export function samePath(a: string, b: string): boolean {
  const n = (p: string) => {
    const r = resolve(p).replace(/[\\/]+$/, "");
    return process.platform === "win32" ? r.toLowerCase() : r;
  };
  return n(a) === n(b);
}

export function parseJsonArray(text: string): Record<string, unknown>[] {
  try {
    const start = text.indexOf("[");
    const v = JSON.parse(start >= 0 ? text.slice(start) : text) as unknown;
    return Array.isArray(v) ? (v as Record<string, unknown>[]) : [];
  } catch {
    return [];
  }
}

/** OpenCode `session list --format json`: the newest session whose directory is `cwd`. */
export function newestSessionIn(cwd: string, sessions: Record<string, unknown>[]): string | undefined {
  const mine = sessions
    .filter((s) => typeof s.directory === "string" && typeof s.id === "string" && samePath(s.directory, cwd))
    .sort((a, b) => Number(b.updated ?? 0) - Number(a.updated ?? 0));
  return mine[0]?.id as string | undefined;
}

/** First line of a file (session logs start with their metadata). */
function firstLine(file: string, max = 64 * 1024): string {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(max);
    const n = readSync(fd, buf, 0, max, 0);
    return buf.subarray(0, n).toString("utf8").split("\n")[0] ?? "";
  } finally {
    closeSync(fd);
  }
}

/**
 * Codex writes one log per session under sessions/YYYY/MM/DD, starting with a session_meta
 * line that holds the session id and its working directory. Newest first, a bounded scan.
 */
export function findCodexSession(home: string, cwd: string, limit = 300): string | undefined {
  const root = join(home, "sessions");
  if (!existsSync(root)) return undefined;
  const files: string[] = [];
  const walk = (dir: string, depth: number) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => b.name.localeCompare(a.name));
    for (const e of entries) {
      if (files.length >= limit) return;
      const p = join(dir, e.name);
      if (e.isDirectory() && depth > 0) walk(p, depth - 1);
      else if (e.isFile() && e.name.endsWith(".jsonl")) files.push(p);
    }
  };
  walk(root, 3);
  for (const f of files) {
    try {
      const meta = JSON.parse(firstLine(f)) as { payload?: { id?: string; session_id?: string; cwd?: string } };
      const p = meta.payload;
      if (p?.cwd && samePath(p.cwd, cwd)) return p.session_id ?? p.id;
    } catch {
      // Not a session log.
    }
  }
  return undefined;
}
