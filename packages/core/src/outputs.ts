import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { scopeMatcher } from "./review.js";

/** Folders never searched for outputs: tools, dependencies, VCS. */
const SKIP = new Set([".git", "node_modules", ".dart_tool", ".venv", "venv", "__pycache__"]);

/** The fixed folder a glob starts in ("renders/**\/*.mp4" -> "renders"), "" for anywhere. */
function staticBase(glob: string): string {
  const parts = glob.replace(/\\/g, "/").replace(/^\.\//, "").split("/");
  const fixed: string[] = [];
  for (const p of parts.slice(0, -1)) {
    if (/[*?[\]{}]/.test(p)) break;
    fixed.push(p);
  }
  return fixed.join("/");
}

/** Files in the worktree that match the task's output globs (relative, forward slashes). */
export function findOutputs(worktree: string, globs: string[]): string[] {
  if (!globs.length) return [];
  const match = scopeMatcher(globs);
  const found = new Set<string>();
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (SKIP.has(e.name)) continue;
      const abs = join(dir, e.name);
      // Never follow links (dependency links point into the user's own checkout).
      if (lstatSync(abs).isSymbolicLink()) continue;
      if (e.isDirectory()) walk(abs);
      else if (e.isFile()) {
        const rel = relative(worktree, abs).replace(/\\/g, "/");
        if (match(rel)) found.add(rel);
      }
    }
  };
  for (const base of new Set(globs.map(staticBase))) walk(base ? join(worktree, base) : worktree);
  return [...found].sort();
}

/**
 * Take the outputs out of the worktree before review and commit: move them to a holding
 * folder. Tracked files that matched are restored to their committed version, so the task's
 * commit never contains them. Returns what was held.
 */
export function holdOutputs(worktree: string, globs: string[], holding: string): string[] {
  const files = findOutputs(worktree, globs);
  if (!files.length) return [];
  rmSync(holding, { recursive: true, force: true });
  const tracked = new Set(
    execFileSync("git", ["ls-files", "-z"], { cwd: worktree, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
      .split("\0")
      .filter(Boolean),
  );
  for (const rel of files) {
    const dest = join(holding, rel);
    mkdirSync(dirname(dest), { recursive: true });
    if (tracked.has(rel)) {
      copyFileSync(join(worktree, rel), dest);
      execFileSync("git", ["checkout", "--", rel], { cwd: worktree, stdio: "ignore" });
    } else {
      try {
        renameSync(join(worktree, rel), dest);
      } catch {
        // Across drives: copy, then remove.
        copyFileSync(join(worktree, rel), dest);
        rmSync(join(worktree, rel), { force: true });
      }
    }
  }
  return files;
}

/** "renders/intro.mp4" taken -> "renders/intro.orhoai-<tag>.mp4" (never overwrite the user's file). */
function freeName(repo: string, rel: string, tag: string): string {
  if (!existsSync(join(repo, rel))) return rel;
  const ext = extname(rel);
  const stem = rel.slice(0, rel.length - ext.length);
  for (let i = 0; ; i++) {
    const candidate = `${stem}.orhoai-${tag}${i ? `-${i}` : ""}${ext}`;
    if (!existsSync(join(repo, candidate))) return candidate;
  }
}

/**
 * Copy held outputs into the user's checkout, at the same relative paths. A file that is
 * already there is kept; the new one gets a ".orhoai-<tag>" name next to it.
 */
export function deliverOutputs(
  holding: string,
  files: string[],
  repo: string,
  tag: string,
): { path: string; dest: string; bytes: number }[] {
  const out: { path: string; dest: string; bytes: number }[] = [];
  for (const rel of files) {
    const src = join(holding, rel);
    if (!existsSync(src)) continue;
    const destRel = freeName(repo, rel, tag);
    const dest = join(repo, destRel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
    out.push({ path: rel, dest, bytes: statSync(dest).size });
  }
  rmSync(holding, { recursive: true, force: true });
  return out;
}

/** Files under these folders with their size and modification time, to see what a task changed. */
export function snapshot(root: string, folders: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (SKIP.has(e.name)) continue;
      const abs = join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.isFile()) {
        const st = statSync(abs);
        out.set(relative(root, abs).replace(/\\/g, "/"), `${st.size}:${st.mtimeMs}`);
      }
    }
  };
  for (const f of folders) walk(join(root, f));
  return out;
}

/** What changed between two snapshots: "+ new", "~ changed", "- removed" lines, sorted. */
export function snapshotChanges(before: Map<string, string>, after: Map<string, string>): string[] {
  const lines: string[] = [];
  for (const [p, v] of after) {
    if (!before.has(p)) lines.push(`+ ${p}`);
    else if (before.get(p) !== v) lines.push(`~ ${p}`);
  }
  for (const p of before.keys()) if (!after.has(p)) lines.push(`- ${p}`);
  return lines.sort((a, b) => a.slice(2).localeCompare(b.slice(2)));
}
