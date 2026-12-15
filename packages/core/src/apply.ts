import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunState } from "./projection.js";

/** Runs a command in a folder and returns stdout; throws with stderr on failure. */
export type Exec = (cmd: string, args: string[], cwd: string) => string;

export const defaultExec: Exec = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true }).trim();

const errText = (e: unknown) => {
  const x = e as { stderr?: Buffer | string; message?: string };
  return String(x.stderr || x.message || e).trim();
};

/** What the repository looks like right now, for the "apply" buttons. */
export interface ApplyStatus {
  /** The user's checked-out branch (undefined when HEAD is detached). */
  branch?: string;
  /** Tracked files with uncommitted changes: merging would mix them in, so it is refused. */
  dirty: string[];
  /** Integration commits not yet in the user's branch. */
  ahead: number;
  /** `origin` remote URL, if any. */
  remote?: string;
  /** Is the GitHub CLI installed and signed in? */
  gh: boolean;
}

export function applyStatus(repo: string, integration: string, exec: Exec = defaultExec): ApplyStatus {
  const git = (...a: string[]) => exec("git", a, repo);
  let branch: string | undefined = git("rev-parse", "--abbrev-ref", "HEAD");
  if (branch === "HEAD") branch = undefined;
  // Staged or unstaged edits to tracked files (untracked files never block a merge here).
  const dirty = git("diff", "--name-only", "HEAD")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  let ahead = 0;
  try {
    ahead = Number(git("rev-list", "--count", `HEAD..${integration}`)) || 0;
  } catch {
    ahead = 0;
  }
  let remote: string | undefined;
  try {
    remote = git("remote", "get-url", "origin") || undefined;
  } catch {
    remote = undefined;
  }
  let gh = false;
  if (remote) {
    try {
      exec("gh", ["auth", "status"], repo);
      gh = true;
    } catch {
      gh = false;
    }
  }
  return { branch, dirty, ahead, remote, gh };
}

/**
 * Merge the run's integration branch into the user's checked-out branch (a merge commit,
 * so the run stays one unit in history and can be reverted). Refuses when tracked files
 * have uncommitted changes; aborts cleanly on conflicts.
 */
export function mergeIntegration(
  repo: string,
  integration: string,
  message: string,
  exec: Exec = defaultExec,
): { commit: string; branch: string } {
  const st = applyStatus(repo, integration, exec);
  if (!st.branch) throw new Error("The repository is not on a branch (detached HEAD). Check out a branch first.");
  if (st.dirty.length)
    throw new Error(
      `Commit or stash your changes first; these files have uncommitted edits: ${st.dirty.slice(0, 5).join(", ")}${st.dirty.length > 5 ? "…" : ""}`,
    );
  if (!st.ahead) throw new Error(`${st.branch} already contains everything from this run.`);
  try {
    exec("git", ["merge", "--no-ff", "-m", message, integration], repo);
  } catch (e) {
    try {
      exec("git", ["merge", "--abort"], repo);
    } catch {
      // Nothing to abort.
    }
    throw new Error(`The merge conflicts with changes on ${st.branch}; nothing was changed. ${errText(e)}`);
  }
  return { commit: exec("git", ["rev-parse", "HEAD"], repo), branch: st.branch };
}

/** Branch name the run is pushed as: orhoai/<runId>. */
export const prBranch = (runId: string) => `orhoai/${runId}`;

/** A pull request description written from the run: goal, tasks, checks, cost. */
export function prBody(s: RunState): string {
  const tasks = Object.values(s.tasks);
  const lines = [
    `## Goal`,
    s.goal ?? "",
    ``,
    `## Tasks`,
    ...tasks.map((t) => `- **${t.title}** (\`${t.id}\`, ${t.assignee ?? "?"}): ${t.status}`),
  ];
  const checks = [...new Set(tasks.flatMap((t) => t.acceptance))];
  if (checks.length) lines.push(``, `## Checks (pass on the merged result)`, ...checks.map((c) => `- \`${c}\``));
  const feedback = tasks.filter((t) => t.feedback?.length);
  if (feedback.length)
    lines.push(
      ``,
      `## Changes requested in review`,
      ...feedback.flatMap((t) => t.feedback!.map((c) => `- ${t.id}: ${c.text}`)),
    );
  lines.push(
    ``,
    `---`,
    `Built by [OrhoAI](https://github.com/Orhocode/orhoai): planned by a lead agent, done by worker agents in separate worktrees, each change checked and reviewed.${s.totalCostUsd ? ` Reported cost: $${s.totalCostUsd.toFixed(2)}.` : ""}`,
  );
  return lines.join("\n");
}

/**
 * Push the integration branch to `origin` as orhoai/<runId> and open a pull request into
 * the user's current branch with the GitHub CLI. Returns the PR URL.
 */
export function openPullRequest(
  repo: string,
  runId: string,
  integration: string,
  title: string,
  body: string,
  exec: Exec = defaultExec,
): { url: string; branch: string; base: string } {
  const st = applyStatus(repo, integration, exec);
  if (!st.remote) throw new Error("This repository has no 'origin' remote to push to.");
  if (!st.gh) throw new Error("The GitHub CLI (gh) is not installed or not signed in. Run `gh auth login` first.");
  if (!st.branch) throw new Error("The repository is not on a branch (detached HEAD); a PR needs a base branch.");
  const head = prBranch(runId);
  try {
    exec("git", ["push", "--force-with-lease", "origin", `${integration}:refs/heads/${head}`], repo);
  } catch (e) {
    throw new Error(`Could not push ${head}: ${errText(e)}`);
  }
  const dir = mkdtempSync(join(tmpdir(), "orhoai-pr-"));
  const file = join(dir, "body.md");
  writeFileSync(file, body);
  try {
    const out = exec(
      "gh",
      ["pr", "create", "--head", head, "--base", st.branch, "--title", title, "--body-file", file],
      repo,
    );
    const url =
      out
        .split("\n")
        .find((l) => /^https?:\/\//.test(l.trim()))
        ?.trim() ?? out;
    return { url, branch: head, base: st.branch };
  } catch (e) {
    throw new Error(`Pushed ${head}, but opening the pull request failed: ${errText(e)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
