import type { AccountStore } from "./accounts.js";
import type { AgentAdapter } from "@orhoai/adapters";
import type { Task } from "@orhoai/shared";

export interface ReviewVerdict {
  verdict: "approve" | "request_changes";
  /** One or two sentences for the user. */
  summary: string;
  /** Concrete changes the worker must make (empty when approving). */
  comments: string[];
}

export const reviewSchema = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "summary", "comments"],
  properties: {
    verdict: { type: "string", enum: ["approve", "request_changes"] },
    summary: { type: "string" },
    comments: { type: "array", items: { type: "string" } },
  },
} as const;

/** Convert a scope glob (`src/**`, `*.ts`, `docs/`) to a matcher for repo-relative paths. */
export function scopeMatcher(globs: string[]): (path: string) => boolean {
  const res = globs.map((g) => {
    let glob = g.trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (glob.endsWith("/")) glob += "**";
    const re = glob
      .replace(/\*\*\//g, "\uE000") // "**/" = any number of folders, including none
      .replace(/\*\*/g, "\uE001") // "**" = anything
      .replace(/[.+^${}()|[\]]/g, "\\$&")
      .replace(/\*/g, "[^/]*")
      .replace(/\?/g, "[^/]")
      .replace(/\uE000/g, "(?:.*/)?")
      .replace(/\uE001/g, ".*");
    return new RegExp(`^${re}$`);
  });
  return (path) => res.some((r) => r.test(path.replace(/\\/g, "/")));
}

/** Files the worker changed outside the task's scope (none if the task has no scope). */
export function outOfScope(task: Task, changed: string[]): string[] {
  if (!task.scope.length) return [];
  const inScope = scopeMatcher(task.scope);
  return changed.filter((f) => !inScope(f));
}

export function buildReviewPrompt(
  task: Task,
  diff: string,
  extra: {
    outOfScope: string[];
    checks: string[];
    maxDiffChars?: number;
    outputs?: string[];
    shared?: string[];
  },
): string {
  const max = extra.maxDiffChars ?? 60_000;
  const shown =
    diff.length > max ? `${diff.slice(0, max)}\n\n[diff truncated: ${diff.length - max} more characters]` : diff;
  const parts = [
    `You are the lead agent of OrhoAI, reviewing a worker's change before it is accepted. You may read the repository in the current directory (the task's worktree, read-only).`,
    `## Task: ${task.title}\n\n${task.brief}`,
    task.feedback?.length
      ? `## The user's review comments\nThe user reviewed the earlier version of this task and asked for these changes. They come from the user and take precedence over the brief: approve a change that carries them out, even where it goes beyond the brief, and request changes if it ignores them.\n${formatFeedback(task.feedback)}`
      : "",
    task.scope.length ? `## Scope\n${task.scope.map((s) => `- ${s}`).join("\n")}` : "",
    extra.checks.length ? `## Checks (already passed)\n${extra.checks.map((c) => `- \`${c}\``).join("\n")}` : "",
    extra.outOfScope.length
      ? `## Files changed outside the scope\n${extra.outOfScope.map((f) => `- ${f}`).join("\n")}\nRequest changes unless these edits are clearly needed for the task.`
      : "",
    extra.outputs?.length
      ? `## Output files (delivered to the user separately, not in the diff, not committed)\n${extra.outputs.map((f) => `- ${f}`).join("\n")}`
      : "",
    extra.shared?.length
      ? `## Files changed in the user's shared folders (not in git, not in the diff; you can read them)\n${extra.shared.slice(0, 60).join("\n")}`
      : "",
    `## Diff\n\`\`\`diff\n${shown || "(no changes)"}\n\`\`\``,
    `## How to review
- Approve when the change does what the brief asks, stays in scope, and has no obvious bugs, security problems or leftover debug code. The checks already passed; don't re-litigate style.
- Otherwise request changes with concrete, actionable comments the worker can fix without asking you.
- An empty diff should be rejected unless the brief truly needed no change, or the task's job was to produce the output files or the shared-folder files listed above (then judge those files instead).
- Write "summary" for the user in the same language as the brief.`,
  ];
  return parts.filter(Boolean).join("\n\n");
}

/** Text the worker sees on its next attempt after a review asks for changes. */
export function describeReview(v: ReviewVerdict): string {
  return `The lead reviewed your change and requested changes: ${v.summary}\n${v.comments.map((c) => `- ${c}`).join("\n")}`;
}

export interface Reviewer {
  adapter: AgentAdapter;
  model?: string;
  env?: Record<string, string>;
  /** When set, the lead uses the agent's active account and switches accounts on usage limits. */
  accounts?: AccountStore;
  timeoutMs?: number;
}

/** Review comments as Markdown bullets: "- `file:line`: text". */
export function formatFeedback(comments: { file?: string; line?: number; text: string }[]): string {
  return comments.map((c) => `- ${c.file ? `\`${c.file}${c.line ? `:${c.line}` : ""}\`: ` : ""}${c.text}`).join("\n");
}
