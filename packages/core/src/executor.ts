import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { AgentAdapter } from "@orhoai/adapters";
import type { AgentProfile, RunId, Task } from "@orhoai/shared";
import type { AccountStore } from "./accounts.js";
import type { EventStore } from "./event-store.js";
import { describeGateFailure, runGate } from "./gates.js";
import {
  buildReviewPrompt,
  describeReview,
  outOfScope,
  reviewSchema,
  type Reviewer,
  type ReviewVerdict,
  formatFeedback,
} from "./review.js";
import type { ExecuteTask } from "./scheduler.js";
import { memorySection } from "./memory.js";
import { deliverOutputs, holdOutputs, snapshot, snapshotChanges } from "./outputs.js";
import { AccountFailover, isLimitError, quotaExhausted, withAccountFailover } from "./failover.js";
import type { ApprovalBroker } from "./approvals.js";
import { assessRisk, type RiskKind } from "./risk.js";
import { changedFiles, deletedFiles, revertWorktree } from "./worktree-guard.js";
import type { WorktreeManager } from "./worktrees.js";

export interface ExecutorOptions {
  runId: RunId;
  store: EventStore;
  worktrees: WorktreeManager;
  /** Worker profiles; a task's `assignee` is a profile id. */
  agents: AgentProfile[];
  adapters: AgentAdapter[];
  /** Supplies each agent's active account (env + default model). */
  accounts?: AccountStore;
  /** Switch to another account of the same agent when one runs out of quota. Default true. */
  failover?: boolean;
  /** The lead reviews each change after its checks pass; without it, passing checks is enough. */
  review?: Reviewer;
  /** What OrhoAI remembers about this project; shown to every worker. */
  memory?: string;
  /** Where a worker's questions to the user wait for an answer (ORHOAI-ASK). Without it they fail the task. */
  questions?: ApprovalBroker;
  /** Risky changes (new dependencies, deletions, CI, secrets) wait for the user's yes before they are committed. */
  approvals?: { broker: ApprovalBroker; kinds?: RiskKind[] };
  /** Run before each task's own acceptance commands, e.g. ["pnpm typecheck"]. */
  defaultGates?: string[];
  agentTimeoutMs?: number;
  gateTimeoutMs?: number;
  now?: () => string;
}

/**
 * Write a small Node script, outside the worktree, that runs the task's checks in the
 * worktree. Workers get permission for exactly `node "<script>"`: one plain command
 * instead of arbitrary acceptance commands whose quotes, pipes and operators permission
 * rules (Bash or PowerShell) cannot match reliably.
 */
export function writeCheckScript(dir: string, name: string, cwd: string, checks: string[]): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.mjs`).replace(/\\/g, "/");
  writeFileSync(
    file,
    `// OrhoAI acceptance checks. Runs each command in the task's worktree; stops at the first failure.
import { spawnSync } from "node:child_process";
const cwd = ${JSON.stringify(cwd)};
const checks = ${JSON.stringify(checks, null, 2)};
for (const command of checks) {
  console.log("$ " + command);
  const r = spawnSync(command, { cwd, shell: true, stdio: "inherit" });
  if (r.status !== 0) {
    console.log("\\nFAILED (exit " + r.status + "): " + command);
    process.exit(r.status || 1);
  }
}
console.log("\\nAll " + checks.length + " check(s) passed.");
`,
  );
  return `node "${file}"`;
}

/** The instructions a worker receives for one attempt. */
export function buildWorkerPrompt(
  task: Task,
  previousFailure?: string,
  checkCommand?: string,
  memory?: string,
  shared: string[] = [],
  answers: { question: string; answer: string }[] = [],
): string {
  const parts = [
    `You are a worker agent in OrhoAI. Complete this task in the current directory (a git worktree).`,
    `## Task: ${task.title}`,
    task.brief,
  ];
  const mem = memorySection(memory);
  if (mem) parts.push(mem);
  if (task.scope.length)
    parts.push(`## Scope\nOnly change these files or globs:\n${task.scope.map((s) => `- ${s}`).join("\n")}`);
  if (task.acceptance.length) {
    const run = checkCommand
      ? `Run them all with this one command (you are allowed to run it), before you finish, and fix anything that fails:\n\n    ${checkCommand}`
      : `You are allowed to run them: run them before you finish and fix anything that fails.`;
    parts.push(
      `## Acceptance\nThese commands must pass afterwards:\n${task.acceptance.map((c) => `- \`${c}\``).join("\n")}\n\n${run}`,
    );
  }
  parts.push(
    `## If you need the user\nIf you cannot go on without the user (a quota or credit ran out, a decision only they can make, a file only they have), stop and make the last line of your answer the word ORHOAI-ASK, a colon, a space and your question.\nOrhoAI asks the user and runs you again with the answer; your work so far stays. Do not use it for anything you can decide yourself.`,
  );
  if (answers.length)
    parts.push(
      `## The user answered your questions\n${answers.map((a) => `- Q: ${a.question}\n  A: ${a.answer || "(no comment: go on)"}`).join("\n")}`,
    );
  if (task.loop) {
    parts.push(
      `## Report what you found\nThis is a checking task${task.round && task.round > 1 ? ` (round ${task.round}, after fixes)` : ""}. Write your findings where the brief says, then make the last line of your answer the word ORHOAI-ISSUES, a colon, a space and the number of problems that must still be fixed (0 if none).`,
    );
  }
  if (shared.length) {
    parts.push(
      `## Shared folders\nThese folders are the user's own working folders, linked into this worktree: ${shared.map((s) => `\`${s}\``).join(", ")}. Work there directly when the task is about their contents; what you write there stays (it is not committed and carries over to later tasks). Do not delete anything there you did not create in this task.`,
    );
  }
  if (task.outputs?.length) {
    parts.push(
      `## Output files\nSave the files this task produces at paths matching:\n${task.outputs.map((o) => `- \`${o}\``).join("\n")}\nOrhoAI delivers them to the user's folder and leaves them out of the commit: do not add them to git or .gitignore.`,
    );
  }
  if (task.feedback?.length) {
    parts.push(
      `## The user reviewed your change\nYour previous work on this task is already in this worktree. Change it to address these review comments from the user. They take precedence over the brief above, also where they go beyond it:\n${formatFeedback(task.feedback)}`,
    );
  }
  if (previousFailure) parts.push(`## Your previous attempt failed\nFix this:\n\n${previousFailure}`);
  parts.push(`Do not commit; OrhoAI commits your changes after the checks pass. Do not push.`);
  return parts.join("\n\n");
}

/**
 * Builds the `execute` function the Scheduler calls for every task attempt:
 *
 * 1. create (or reuse) the task's worktree
 * 2. run the assigned agent headless in it, streaming output to the event log
 * 3. read-only agents: make sure nothing changed (revert if it did)
 * 4. run the acceptance gate (default gates + the task's own commands)
 * 5. the lead reviews the diff against the brief and scope (approve / request changes)
 * 6. commit the work on the task branch
 *
 * Any failure returns a reason the agent sees in its next attempt.
 */
export function createTaskExecutor(o: ExecutorOptions): ExecuteTask {
  const now = o.now ?? (() => new Date().toISOString());
  const emit = (event: Parameters<EventStore["append"]>[1]) => o.store.append(o.runId, event);
  const failover = o.accounts && o.failover !== false ? new AccountFailover(o.accounts) : undefined;
  /** Accounts found out of quota during this run, per adapter. */
  const exhausted = new Map<string, Set<string>>();
  const switchAccount = async (adapter: AgentAdapter, why: string) => {
    if (!failover || !o.accounts) return false;
    const tried = exhausted.get(adapter.key) ?? new Set<string>();
    exhausted.set(adapter.key, tried);
    const from = failover.label(o.accounts.activeId(adapter.key));
    const to = await failover.switchFrom(adapter, tried);
    emit({
      type: "lead.decision",
      runId: o.runId,
      message: to
        ? `${adapter.displayName} account "${from}" ${why}; switched to account "${failover.label(to)}".`
        : `${adapter.displayName} account "${from}" ${why}, and no other ${adapter.displayName} account has quota left.`,
      at: now(),
    });
    return !!to;
  };

  return async (task, { attempt, previousFailure, signal }) => {
    const profile = o.agents.find((a) => a.id === task.assignee);
    if (!profile) return { ok: false, reason: `No agent profile "${task.assignee}" for task ${task.id}` };
    const adapter = o.adapters.find((a) => a.key === profile.adapter);
    if (!adapter) return { ok: false, reason: `No adapter "${profile.adapter}" installed` };

    const wt = o.worktrees.create(o.runId, task.id);
    emit({
      type: "lead.decision",
      runId: o.runId,
      message: `Task ${task.id} attempt ${attempt} → ${profile.displayName} (${adapter.displayName}) in ${wt.branch}`,
      at: now(),
    });

    const checks = [...(o.defaultGates ?? []), ...task.acceptance];
    const checkCommand = checks.length
      ? writeCheckScript(join(o.worktrees.root, "_checks"), `${o.runId}-${task.id}`, wt.path, checks)
      : undefined;

    // Before starting, skip an account the CLI already reports as used up.
    if (failover && adapter.quota && o.accounts) {
      try {
        if (quotaExhausted(await adapter.quota(o.accounts.env(adapter))))
          await switchAccount(adapter, "is out of quota");
      } catch {
        // Could not read the quota; just try the run.
      }
    }

    // Work in shared folders is not in git: remember their state to see what the task changed.
    const sharedBefore = o.worktrees.shared.length ? snapshot(o.worktrees.repo, o.worktrees.shared) : undefined;
    let res: Awaited<ReturnType<AgentAdapter["run"]>>;
    let limited = false;
    const answers: { question: string; answer: string }[] = [];
    for (;;) {
      const env = o.accounts?.env(adapter) ?? {};
      const model = profile.model ?? o.accounts?.model(adapter);
      let output = "";
      res = await adapter.run(
        {
          prompt: buildWorkerPrompt(task, previousFailure, checkCommand, o.memory, o.worktrees.shared, answers),
          allowedCommands: checkCommand ? [checkCommand, ...checks] : [],
          cwd: wt.path,
          model,
          permission: profile.permission,
          env,
          signal,
          timeoutMs: o.agentTimeoutMs,
        },
        (chunk) => {
          output += chunk;
          emit({ type: "agent.output", taskId: task.id, agentId: profile.id, chunk, at: now() });
        },
      );
      // The worker stopped to ask the user something: wait for the answer, then run it again.
      const question = askedQuestion(output + "\n" + (res.summary ?? ""));
      if (question && !signal.aborted) {
        if (!o.questions) return { ok: false, final: true, reason: `${task.id} needs the user: ${question}` };
        emit({ type: "task.status", taskId: task.id, status: "needs-human", reason: question, at: now() });
        const answer = await o.questions.request(
          {
            runId: o.runId,
            taskId: task.id,
            action: `${task.id} asks: ${question}`,
            detail: "Write your answer in the note and approve to let it go on; reject to stop this task.",
          },
          signal,
        );
        if (signal.aborted) return { ok: false, reason: "Cancelled" };
        if (!answer.approved)
          return {
            ok: false,
            final: true,
            reason: `Stopped: you declined ${task.id}'s question (${question})${answer.note ? `: ${answer.note}` : ""}`,
          };
        answers.push({ question, answer: answer.note ?? "" });
        emit({
          type: "task.status",
          taskId: task.id,
          status: "running",
          reason: "Continuing with your answer",
          at: now(),
        });
        continue;
      }
      limited = res.exitCode !== 0 && isLimitError(output + (res.summary ?? ""));
      if (signal.aborted || !limited) break;
      // Out of quota mid-task: switch accounts and run the same attempt again.
      if (!(await switchAccount(adapter, "hit its usage limit"))) break;
      revertWorktree(wt.path);
    }
    if (signal.aborted) return { ok: false, reason: "Cancelled" };
    if (res.inputTokens || res.outputTokens || res.costUsd) {
      emit({
        type: "agent.usage",
        agentId: profile.id,
        inputTokens: res.inputTokens ?? 0,
        outputTokens: res.outputTokens ?? 0,
        costUsd: res.costUsd,
        at: now(),
      });
    }
    if (res.exitCode !== 0)
      return {
        ok: false,
        reason: limited
          ? `${adapter.displayName} is out of quota on every available account`
          : `${adapter.displayName} exited with code ${res.exitCode}`,
      };

    if (profile.permission === "read-only") {
      const changed = changedFiles(wt.path);
      if (changed.length) {
        revertWorktree(wt.path);
        return { ok: false, reason: `Read-only agent changed files (reverted): ${changed.join(", ")}` };
      }
      return { ok: true };
    }

    // A revision must change something: an untouched worktree means the comments were not addressed.
    if (task.feedback?.length && !changedFiles(wt.path).length)
      return { ok: false, reason: "No changes were made for the user's review comments. Carry them out." };

    const gates = checks;
    if (gates.length) {
      emit({ type: "task.status", taskId: task.id, status: "verifying", at: now() });
      const gate = await runGate(gates, wt.path, { timeoutMs: o.gateTimeoutMs, signal });
      for (const r of gate.results) {
        emit({
          type: "agent.output",
          taskId: task.id,
          agentId: "gate",
          chunk: `\n$ ${r.command}  (exit ${r.exitCode}, ${Math.round(r.durationMs / 100) / 10}s)\n${r.output}\n`,
          at: now(),
        });
      }
      if (!gate.ok) return { ok: false, reason: describeGateFailure(gate) };
    }

    const sharedChanges = sharedBefore
      ? snapshotChanges(sharedBefore, snapshot(o.worktrees.repo, o.worktrees.shared))
      : [];
    if (sharedChanges.length)
      emit({
        type: "lead.decision",
        runId: o.runId,
        message: `${task.id} changed ${sharedChanges.length} file(s) in shared folders:\n${sharedChanges.slice(0, 30).join("\n")}${sharedChanges.length > 30 ? "\n…" : ""}`,
        at: now(),
      });

    // Output files (videos, renders) go to a holding folder: not reviewed as code, never committed.
    const holding = join(o.worktrees.root, "_outputs", o.runId, task.id);
    let held: string[] = [];
    if (task.outputs?.length) {
      held = holdOutputs(wt.path, task.outputs, holding);
      if (!held.length)
        return {
          ok: false,
          reason: `The task did not produce its output files (${task.outputs.join(", ")}). Save them at those paths.`,
        };
    }

    if (o.review) {
      const changed = changedFiles(wt.path);
      const diff = o.worktrees.diff(wt, "HEAD");
      emit({ type: "task.status", taskId: task.id, status: "reviewing", at: now() });
      let verdict: ReviewVerdict;
      try {
        const review = o.review;
        const r = await withAccountFailover(
          review.adapter,
          o.failover === false ? undefined : review.accounts,
          (env) =>
            review.adapter.ask!<ReviewVerdict>({
              prompt: buildReviewPrompt(task, diff, {
                outOfScope: outOfScope(task, changed),
                checks: gates,
                outputs: held,
                shared: sharedChanges,
              }),
              cwd: wt.path,
              schema: reviewSchema,
              model: review.model,
              env,
              timeoutMs: review.timeoutMs ?? 10 * 60_000,
              signal,
            }),
          (message) => emit({ type: "lead.decision", runId: o.runId, message, at: now() }),
          review.env,
        );
        emit({
          type: "agent.usage",
          agentId: "lead",
          inputTokens: r.inputTokens ?? 0,
          outputTokens: r.outputTokens ?? 0,
          costUsd: r.costUsd,
          at: now(),
        });
        verdict = r.data;
      } catch (err) {
        if (signal.aborted) return { ok: false, reason: "Cancelled" };
        return { ok: false, reason: `The lead could not review this change: ${(err as Error).message}` };
      }
      const approved = verdict.verdict === "approve";
      emit({
        type: "lead.decision",
        runId: o.runId,
        message: `Review of ${task.id}: ${approved ? "approved" : "changes requested"}. ${verdict.summary}${approved ? "" : `\n${verdict.comments.map((c) => `- ${c}`).join("\n")}`}`,
        at: now(),
      });
      if (!approved) return { ok: false, reason: describeReview(verdict) };
    }

    if (o.approvals) {
      const changed = changedFiles(wt.path);
      const risks = assessRisk(
        { changed, deleted: deletedFiles(wt.path), diff: o.worktrees.diff(wt, "HEAD") },
        o.approvals.kinds,
      );
      for (const risk of risks) {
        emit({ type: "task.status", taskId: task.id, status: "needs-human", reason: risk.action, at: now() });
        const answer = await o.approvals.broker.request(
          {
            runId: o.runId,
            taskId: task.id,
            action: `${task.id}: ${risk.action}`,
            detail: [risk.files.map((f) => `- ${f}`).join("\n"), risk.diff].filter(Boolean).join("\n\n"),
          },
          signal,
        );
        if (signal.aborted) return { ok: false, reason: "Cancelled" };
        if (!answer.approved) {
          emit({
            type: "lead.decision",
            runId: o.runId,
            message: `You did not approve ${task.id} (${risk.action.toLowerCase()}). Sending it back to its worker.`,
            at: now(),
          });
          revertWorktree(wt.path);
          return {
            ok: false,
            reason: `The user did not approve this part of your change: ${risk.action} (${risk.files.join(", ")}).${answer.note ? ` The user said: ${answer.note}` : ""} Do the task without it.`,
          };
        }
      }
    }

    o.worktrees.commitAll(
      wt,
      `${task.title}\n\nOrhoAI run ${o.runId}, task ${task.id}, attempt ${attempt}`,
      `OrhoAI ${profile.displayName} <orhoai@localhost>`,
    );
    if (held.length) {
      const files = deliverOutputs(holding, held, o.worktrees.repo, o.runId.slice(-4));
      emit({ type: "task.outputs", runId: o.runId, taskId: task.id, files, at: now() });
      const mb = (files.reduce((n, f) => n + f.bytes, 0) / 1e6).toFixed(1);
      emit({
        type: "lead.decision",
        runId: o.runId,
        message: `Delivered ${files.length} output file(s) of ${task.id} (${mb} MB) to ${o.worktrees.repo}, not committed: ${files.map((f) => relative(o.worktrees.repo, f.dest).replace(/\\/g, "/")).join(", ")}`,
        at: now(),
      });
    }
    return { ok: true };
  };
}

/**
 * The last "ORHOAI-ASK: …" line a worker printed, if any. Placeholders such as
 * "<your question>" are never questions (some agents echo their instructions).
 */
export function askedQuestion(output: string): string | undefined {
  const all = [...output.matchAll(/^\s*ORHOAI-ASK:\s*(.+?)\s*$/gim)]
    .map((m) => m[1]!)
    .filter((q) => !/^<[^>]*>\.?$/.test(q));
  return all.at(-1);
}

/** The last "ORHOAI-ISSUES: n" a checking task printed; undefined if it printed none. */
export function reportedIssues(output: string): number | undefined {
  const all = [...output.matchAll(/^\s*ORHOAI-ISSUES:\s*(\d+)\s*$/gim)];
  const n = all.at(-1)?.[1];
  return n === undefined ? undefined : Number(n);
}
