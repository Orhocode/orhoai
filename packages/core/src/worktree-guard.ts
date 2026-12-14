import { execFileSync } from "node:child_process";

/**
 * Agents' own permission modes are not always a hard guarantee (see Antigravity
 * `--mode plan`). OrhoAI checks the worktree itself after every read-only turn.
 */
export function changedFiles(cwd: string): string[] {
  const out = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd, encoding: "utf8" });
  return out
    .split("\n")
    .map((l) => l.slice(3).trim())
    .filter(Boolean);
}

/** Discard every change in the worktree: tracked edits and untracked files. */
export function revertWorktree(cwd: string): void {
  execFileSync("git", ["checkout", "--", "."], { cwd, stdio: "ignore" });
  execFileSync("git", ["clean", "-fd"], { cwd, stdio: "ignore" });
}
