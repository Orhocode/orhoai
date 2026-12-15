import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

/**
 * A task's worktree is a fresh checkout: folders git ignores, like installed dependencies,
 * are not there, so the task's checks (tests, typecheck, analyze) cannot run. OrhoAI fills
 * them in from the user's own checkout:
 *
 * - Dependency folders that only need to be read are linked, not copied (a junction on
 *   Windows, a symlink elsewhere): node_modules, Python virtualenvs.
 * - Dart/Flutter packages are resolved in the worktree itself (`pub get --offline`, from the
 *   machine's package cache), because .dart_tool holds paths of the project it belongs to.
 * - The project can add its own setup commands (orhoai.config.json `setup`).
 */

/** Ignored folders worth linking, by name. */
const LINKABLE = new Set(["node_modules", ".venv", "venv"]);

export interface DepsResult {
  /** Paths (relative to the worktree) linked to the user's checkout. */
  linked: string[];
  /** Dart/Flutter package folders resolved with pub get. */
  pub: string[];
  /** Problems that did not stop the task (shown to the user). */
  warnings: string[];
}

/** Ignored folders in the user's checkout, e.g. ["node_modules/", "apps/mobile/.dart_tool/"]. */
function ignoredDirs(repo: string): string[] {
  try {
    const out = execFileSync("git", ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"], {
      cwd: repo,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    return out
      .split("\0")
      .filter((p) => p.endsWith("/"))
      .map((p) => p.slice(0, -1));
  } catch {
    return [];
  }
}

/** Remember the links per worktree, so they can be removed safely before the worktree is. */
const manifest = (worktree: string) => `${worktree}.links.json`;

/**
 * Make sure git never sees the links as new files: on macOS/Linux a symlink is not a
 * directory, so `node_modules/` in .gitignore does not match it. The exact paths go into
 * the repository's local exclude file (never committed, shared by all its worktrees).
 */
function excludeInGit(worktree: string, paths: string[]) {
  try {
    const common = execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd: worktree, encoding: "utf8" }).trim();
    const dir = join(common.match(/^([a-zA-Z]:|\/)/) ? common : join(worktree, common), "info");
    const file = join(dir, "exclude");
    mkdirSync(dir, { recursive: true });
    const have = existsSync(file) ? readFileSync(file, "utf8") : "";
    const lines = paths.map((p) => `/${p}`).filter((l) => !have.split(/\r?\n/).includes(l));
    if (!lines.length) return;
    const header = have.includes("# OrhoAI dependency links") ? "" : "\n# OrhoAI dependency links in task worktrees\n";
    appendFileSync(file, `${have && !have.endsWith("\n") ? "\n" : ""}${header}${lines.join("\n")}\n`);
  } catch {
    // Best effort: on Windows the links are directories to git anyway.
  }
}

/** Is this path ignored by git in the repo? */
function isIgnored(repo: string, rel: string): boolean {
  try {
    execFileSync("git", ["check-ignore", "-q", rel], { cwd: repo, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Link dependency folders and resolve Dart packages in a new worktree. Never throws. */
export function prepareWorktreeDeps(repo: string, worktree: string, shared: string[] = []): DepsResult {
  const res: DepsResult = { linked: [], pub: [], warnings: [] };
  // The project's shared work folders: the user's real folder, linked (created if missing).
  for (const rel of shared) {
    if (!isIgnored(repo, rel)) {
      res.warnings.push(`Shared folder ${rel} is not ignored by git, so it is not linked (add it to .gitignore).`);
      continue;
    }
    const src = join(repo, rel);
    const dest = join(worktree, rel);
    try {
      mkdirSync(src, { recursive: true });
      if (existsSync(dest)) continue;
      mkdirSync(dirname(dest), { recursive: true });
      symlinkSync(src, dest, process.platform === "win32" ? "junction" : "dir");
      res.linked.push(rel);
    } catch (err) {
      res.warnings.push(`Could not link shared folder ${rel}: ${(err as Error).message}`);
    }
  }
  const dirs = ignoredDirs(repo);
  for (const rel of dirs) {
    const name = rel.split("/").pop()!;
    if (
      !LINKABLE.has(name) ||
      rel
        .split("/")
        .slice(0, -1)
        .some((s) => LINKABLE.has(s))
    )
      continue;
    const src = join(repo, rel);
    const dest = join(worktree, rel);
    if (existsSync(dest) || !existsSync(dirname(dest))) continue;
    try {
      symlinkSync(src, dest, process.platform === "win32" ? "junction" : "dir");
      res.linked.push(rel);
    } catch (err) {
      res.warnings.push(`Could not link ${rel}: ${(err as Error).message}`);
    }
  }
  if (res.linked.length) {
    excludeInGit(worktree, res.linked);
    writeFileSync(manifest(worktree), JSON.stringify(res.linked));
  }
  // Dart / Flutter: where the user has resolved packages (.dart_tool exists), do the same here.
  for (const rel of dirs.filter((d) => d.split("/").pop() === ".dart_tool")) {
    const pkg = dirname(join(worktree, rel));
    const pubspec = join(pkg, "pubspec.yaml");
    if (!existsSync(pubspec)) continue;
    const flutter = /sdk:\s*flutter/.test(readFileSync(pubspec, "utf8"));
    const tool = flutter ? "flutter" : "dart";
    // One command string: flutter/dart are .bat files on Windows and need a shell.
    const r = spawnSync(`${tool} pub get --offline`, {
      cwd: pkg,
      encoding: "utf8",
      shell: true,
      timeout: 5 * 60_000,
      windowsHide: true,
    });
    const where = rel.split("/").slice(0, -1).join("/") || ".";
    if (r.status === 0) res.pub.push(where);
    else
      res.warnings.push(
        `${tool} pub get in ${where} failed: ${(r.stderr || r.stdout || String(r.error ?? "")).trim().slice(0, 300)}`,
      );
  }
  return res;
}

/** Run the project's own setup commands in a new worktree. Returns the first failure. */
export function runSetup(worktree: string, commands: string[]): string | undefined {
  for (const command of commands) {
    const r = spawnSync(command, {
      cwd: worktree,
      shell: true,
      encoding: "utf8",
      timeout: 10 * 60_000,
      windowsHide: true,
    });
    if (r.status !== 0)
      return `Setup command failed: ${command}\n${(r.stderr || r.stdout || String(r.error ?? "")).trim().slice(-1500)}`;
  }
  return undefined;
}

/**
 * Remove the dependency links of a worktree before the worktree itself is removed, so
 * that nothing ever deletes through a link into the user's own folders.
 */
export function unlinkWorktreeDeps(worktree: string): void {
  const file = manifest(worktree);
  if (!existsSync(file)) return;
  let links: string[] = [];
  try {
    links = JSON.parse(readFileSync(file, "utf8")) as string[];
  } catch {
    links = [];
  }
  for (const rel of links) {
    const p = join(worktree, rel);
    try {
      if (!lstatSync(p).isSymbolicLink()) continue; // replaced by a real folder: not ours to touch
    } catch {
      continue;
    }
    try {
      unlinkSync(p);
    } catch {
      rmdirSync(p); // directory junctions on some Windows setups
    }
  }
  try {
    unlinkSync(file);
  } catch {
    // Already gone.
  }
}
