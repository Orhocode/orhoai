import { execFileSync } from "node:child_process";

/**
 * Agents' own permission modes are not always a hard guarantee (see Antigravity
 * `--mode plan`). OrhoAI checks the worktree itself after every read-only turn.
 */
export function changedFiles(cwd: string): string[] {
  // Compare content, not file stats: with core.autocrlf=true, a file an agent rewrites
  // with LF endings shows as modified in `git status` although `git diff` (which applies
  // the line-ending filter) sees no change.
  const run = (args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).split("\0").filter(Boolean);
  const tracked = run(["diff", "--name-only", "-z", "HEAD"]);
  const untracked = run(["ls-files", "--others", "--exclude-standard", "-z"]);
  return [...new Set([...tracked, ...untracked])];
}

/** Discard every change in the worktree: tracked edits and untracked files. */
export function revertWorktree(cwd: string): void {
  execFileSync("git", ["checkout", "--", "."], { cwd, stdio: "ignore" });
  execFileSync("git", ["clean", "-fd"], { cwd, stdio: "ignore" });
}

/** Tracked files the agent deleted. */
export function deletedFiles(cwd: string): string[] {
  const out = execFileSync("git", ["diff", "--name-only", "-z", "--diff-filter=D", "HEAD"], {
    cwd,
    encoding: "utf8",
  });
  return out.split("\0").filter(Boolean);
}
