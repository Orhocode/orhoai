import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import type { RunId, TaskId } from "@orhoai/shared";
import { prepareWorktreeDeps, runSetup, unlinkWorktreeDeps, type DepsResult } from "./worktree-deps.js";

export interface Worktree {
  runId: RunId;
  taskId: TaskId;
  path: string;
  branch: string;
  /** Set when this call created the worktree: what was done to make its dependencies available. */
  prepared?: DepsResult & { setupError?: string };
}

const ID = /^[\w-]{1,64}$/;

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/**
 * One git worktree per task, so agents never touch each other's files or the user's checkout.
 *
 * Worktrees live outside the repository, under
 * `~/.orhoai/worktrees/<repo>-<hash>/<run>/<task>`, on branch `orhoai/<run>/<task>`.
 * Keeping them out of the repo means no .gitignore entry is needed and tools that scan
 * the project (editors, test runners, other agents) never see them.
 */
export class WorktreeManager {
  readonly repo: string;
  readonly root: string;

  constructor(
    repo: string,
    orhoHome = process.env.ORHOAI_HOME ?? join(homedir(), ".orhoai"),
    /** Project setup commands run in every new worktree (orhoai.config.json `setup`). */
    private setup: string[] = [],
    /** Folders of the user's checkout linked into every worktree (orhoai.config.json `shared`). */
    readonly shared: string[] = [],
  ) {
    this.repo = realpathSync.native(git(resolve(repo), ["rev-parse", "--show-toplevel"]));
    const id = createHash("sha1").update(this.repo.toLowerCase()).digest("hex").slice(0, 8);
    // Resolve symlinks (macOS /var -> /private/var) and Windows 8.3 short names
    // (RUNNER~1): git reports real, long paths. realpathSync.native handles both.
    const root = join(orhoHome, "worktrees", `${basename(this.repo)}-${id}`);
    mkdirSync(root, { recursive: true });
    this.root = realpathSync.native(root);
  }

  static branchName(runId: RunId, taskId: TaskId): string {
    return `orhoai/${runId}/${taskId}`;
  }

  pathFor(runId: RunId, taskId: TaskId): string {
    if (!ID.test(runId) || !ID.test(taskId)) throw new Error(`Invalid run or task id: ${runId}/${taskId}`);
    return join(this.root, runId, taskId);
  }

  /**
   * Create the task's worktree from `baseRef` (default: the repo's current HEAD).
   * Idempotent: an existing worktree for the task is returned as is, so a resumed
   * run keeps the agent's previous work.
   */
  create(runId: RunId, taskId: TaskId, baseRef = "HEAD"): Worktree {
    const path = this.pathFor(runId, taskId);
    const branch = WorktreeManager.branchName(runId, taskId);
    const existing = this.list().find((w) => w.runId === runId && w.taskId === taskId);
    if (existing) return existing;

    mkdirSync(join(this.root, runId), { recursive: true });
    const branchExists = this.branchExists(branch);
    git(this.repo, branchExists ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path, baseRef]);
    // A fresh checkout has no installed dependencies: link or resolve them, then run the project's setup.
    const deps = prepareWorktreeDeps(this.repo, path, this.shared);
    const setupError = this.setup.length ? runSetup(path, this.setup) : undefined;
    // Preparing must not leave changes the agent would hand in as its own (flutter pub get
    // regenerates tracked plugin files, for example). The worktree is fresh: revert them.
    const touched = git(path, ["diff", "--name-only"]).split("\n").filter(Boolean);
    if (touched.length) {
      git(path, ["checkout", "--", "."]);
      deps.warnings.push(
        `Reverted ${touched.length} tracked file(s) that preparing changed: ${touched.slice(0, 3).join(", ")}${touched.length > 3 ? "…" : ""}.`,
      );
    }
    const created = git(path, ["ls-files", "--others", "--exclude-standard"]).split("\n").filter(Boolean);
    if (created.length)
      deps.warnings.push(
        `Preparing created ${created.length} untracked file(s) that the task could commit: ${created.slice(0, 3).join(", ")}${created.length > 3 ? "…" : ""}. Add them to .gitignore.`,
      );
    return { runId, taskId, path, branch, prepared: { ...deps, setupError } };
  }

  /** OrhoAI worktrees of this repo, from `git worktree list`. */
  list(): Worktree[] {
    const out = git(this.repo, ["worktree", "list", "--porcelain"]);
    const result: Worktree[] = [];
    for (const block of out.split(/\r?\n\r?\n/)) {
      const path = block.match(/^worktree (.+)$/m)?.[1];
      const ref = block.match(/^branch refs\/heads\/(.+)$/m)?.[1];
      if (!path || !ref?.startsWith("orhoai/")) continue;
      const real = existsSync(path) ? realpathSync.native(path) : resolve(path);
      const rel = relative(this.root, real);
      if (rel.startsWith("..")) continue;
      const [runId, taskId] = rel.split(sep);
      if (runId && taskId) result.push({ runId, taskId, path: real, branch: ref });
    }
    return result;
  }

  /** Stage and commit everything in the worktree. Returns the commit sha, or undefined if nothing changed. */
  commitAll(w: Worktree, message: string, author = "OrhoAI agent <orhoai@localhost>"): string | undefined {
    git(w.path, ["add", "-A"]);
    if (!git(w.path, ["status", "--porcelain"])) return undefined;
    const m = author.match(/^(.*?)\s*<(.+)>$/);
    const [name, email] = m ? [m[1], m[2]] : [author, "orhoai@localhost"];
    git(w.path, ["-c", `user.name=${name}`, "-c", `user.email=${email}`, "commit", "-q", "-m", message]);
    return git(w.path, ["rev-parse", "HEAD"]);
  }

  /** Diff of the task branch against `baseRef`, including uncommitted changes. */
  diff(w: Worktree, baseRef: string): string {
    const mergeBase = git(w.path, ["merge-base", baseRef, "HEAD"]);
    // Mark only *untracked* files as intent-to-add so they show up in the diff.
    // (`git add -A -N` would also stage edits to tracked files, freezing them in the
    // index even after the agent reverts them.)
    const untracked = git(w.path, ["ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean);
    if (untracked.length) git(w.path, ["add", "--intent-to-add", "--", ...untracked]);
    return git(w.path, ["diff", mergeBase]);
  }

  /** Remove the worktree. The branch is kept unless `deleteBranch` is set. */
  remove(runId: RunId, taskId: TaskId, opts: { deleteBranch?: boolean } = {}): void {
    const path = this.pathFor(runId, taskId);
    // Links first: removing the worktree must never reach through them into the user's folders.
    unlinkWorktreeDeps(path);
    if (existsSync(path)) {
      try {
        git(this.repo, ["worktree", "remove", "--force", path]);
      } catch {
        rmSync(path, { recursive: true, force: true });
      }
    }
    git(this.repo, ["worktree", "prune"]);
    const branch = WorktreeManager.branchName(runId, taskId);
    if (opts.deleteBranch && this.branchExists(branch)) git(this.repo, ["branch", "-D", branch]);
  }

  /**
   * Startup recovery: remove worktrees whose task is not in `keep` (e.g. left behind
   * by a crash or a cancelled run) and prune stale entries whose folder is gone.
   * Branches are kept so no agent work is lost. Returns the removed worktrees.
   */
  recover(keep: (w: Worktree) => boolean): Worktree[] {
    git(this.repo, ["worktree", "prune"]);
    const orphans = this.list().filter((w) => !keep(w));
    for (const w of orphans) this.remove(w.runId, w.taskId);
    return orphans;
  }

  private branchExists(branch: string): boolean {
    try {
      git(this.repo, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
      return true;
    } catch {
      return false;
    }
  }
}
