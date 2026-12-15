import { execFileSync } from "node:child_process";
import type { AgentAdapter } from "@orhoai/adapters";
import type { AgentProfile, ReviewComment, RunId, Task } from "@orhoai/shared";
import type { AccountStore } from "./accounts.js";
import type { EventStore } from "./event-store.js";
import { createTaskExecutor, reportedIssues, type ExecutorOptions } from "./executor.js";
import { describeGateFailure, runGate } from "./gates.js";
import { projectRun } from "./projection.js";
import { normalizePlan } from "./plan.js";
import type { SteerAction } from "./steer.js";
import { budgetUsed, describeSpend, runSpend, type Budget } from "./budget.js";
import { withAccountFailover } from "./failover.js";
import {
  buildReassignPrompt,
  pickFallback,
  reassignCandidates,
  reassignSchema,
  type ReassignDecision,
} from "./reassign.js";
import type { Reviewer } from "./review.js";
import { revertWorktree } from "./worktree-guard.js";
import { Scheduler, type ExecuteTask, type Limits, type Reassignment, type SchedulerResult } from "./scheduler.js";
import { WorktreeManager, type Worktree } from "./worktrees.js";

/** Worktree id of the branch where all task branches are merged at the end. */
export const INTEGRATION = "_integration";

export interface OrchestratorOptions {
  runId: RunId;
  store: EventStore;
  worktrees: WorktreeManager;
  workers: AgentProfile[];
  adapters: AgentAdapter[];
  accounts?: AccountStore;
  limits: Limits;
  /** The lead reviews every change before it counts as done. */
  review?: Reviewer;
  defaultGates?: string[];
  /** What OrhoAI remembers about this project; shown to every worker. */
  memory?: string;
  /** Stop starting new work once the run has used this much. */
  budget?: Budget;
  /** Risky changes wait for the user's yes before they are committed. */
  approvals?: ExecutorOptions["approvals"];
  /** Where workers' questions to the user wait (ORHOAI-ASK). */
  questions?: ExecutorOptions["questions"];
  /** Hand a task that failed all its attempts to another worker. Default true. */
  reassign?: boolean;
  agentTimeoutMs?: number;
  gateTimeoutMs?: number;
  now?: () => string;
}

export interface RunOutcome extends SchedulerResult {
  /** Branch with every task merged, when all tasks finished. */
  integrationBranch?: string;
  /** Why integration failed (e.g. a merge conflict). */
  integrationError?: string;
}

const MERGER = ["-c", "user.name=OrhoAI", "-c", "user.email=orhoai@localhost"];

/**
 * Turns an approved plan into a finished branch:
 * approve → schedule tasks (each in its own worktree, built on top of the branches of
 * the tasks it depends on) → merge every task branch into `orhoai/<run>/_integration`.
 * The user's own branches are never touched; they merge the integration branch or open
 * a PR from it.
 */
export class Orchestrator {
  private scheduler?: Scheduler;
  /** Tasks handed to another worker: their worktree already exists, keep it. */
  private reassigned = new Set<string>();
  private warned = false;

  /**
   * Check the run's spend. At 80% the lead says so once; at 100% no new attempt starts
   * (running ones finish). Returns the reason when the budget is used up.
   */
  private overBudget(): string | undefined {
    const b = this.o.budget;
    if (!b?.usd && !b?.tokens) return undefined;
    const spend = runSpend(this.o.store.read(this.o.runId));
    const used = budgetUsed(spend, b);
    if (used >= 1) {
      const reason = `Budget reached (${describeSpend(spend, b)}). No new work is started.`;
      if (!this.scheduler?.isDraining()) this.decide(reason);
      this.scheduler?.drain(reason);
      return reason;
    }
    if (used >= 0.8 && !this.warned) {
      this.warned = true;
      this.decide(`80% of the budget is used (${describeSpend(spend, b)}).`);
    }
    return undefined;
  }

  /**
   * Looping checks: when a task with `loop` passes but reports problems (ORHOAI-ISSUES: n),
   * add a fix task for its fixer and the next round of the check, and make everything that
   * waited for this check wait for the new round instead.
   */
  private looped(inner: ExecuteTask): ExecuteTask {
    return async (task, ctx) => {
      const r = await inner(task, ctx);
      if (!r.ok || !task.loop || !this.scheduler?.isRunning()) return r;
      const output = projectRun(this.o.runId, this.o.store.read(this.o.runId)).output[task.id] ?? "";
      const issues = reportedIssues(output);
      const round = task.round ?? 1;
      if (issues === undefined) {
        this.decide(`${task.id} did not report how many problems it found (ORHOAI-ISSUES); taking it as none.`);
        return r;
      }
      if (issues === 0) {
        if (round > 1) this.decide(`${task.id}: no problems left after ${round} round(s).`);
        return r;
      }
      if (round >= task.loop.maxRounds) {
        this.decide(`${task.id} still finds ${issues} problem(s) after ${round} round(s); the loop stops here.`);
        return r;
      }
      const base = task.id.replace(/-r\d+$/, "");
      const fixId = `${base}-fix${round}`;
      const nextId = `${base}-r${round + 1}`;
      const fix: Task = {
        id: fixId,
        runId: this.o.runId,
        title: `Fix: ${task.title} (round ${round})`,
        brief: `The check "${task.title}" found ${issues} problem(s). Fix them all.\n\nWhat the check was asked to do:\n${task.brief}\n\nThe end of its report:\n${output.slice(-4000)}`,
        scope: [],
        acceptance: [],
        dependsOn: [task.id],
        assignee: task.loop.fixer,
        status: "queued",
        attempts: 0,
        maxAttempts: task.maxAttempts,
      };
      const next: Task = {
        ...task,
        id: nextId,
        dependsOn: [fixId],
        status: "queued",
        attempts: 0,
        round: round + 1,
        feedback: undefined,
        previousAssignees: undefined,
      };
      try {
        for (const t of [fix, next]) {
          this.scheduler.addTask(t);
          this.o.store.append(this.o.runId, { type: "task.added", runId: this.o.runId, task: t, at: this.now() });
        }
        for (const t of this.scheduler.redirectDependents(task.id, nextId, [fixId]))
          this.o.store.append(this.o.runId, {
            type: "task.updated",
            runId: this.o.runId,
            taskId: t.id,
            dependsOn: t.dependsOn,
            at: this.now(),
          });
        this.decide(
          `${task.id} found ${issues} problem(s): ${task.loop.fixer} fixes them (${fixId}), then ${nextId} checks again (round ${round + 1} of ${task.loop.maxRounds}).`,
        );
      } catch (err) {
        this.decide(`Could not start another round after ${task.id}: ${(err as Error).message}`);
      }
      return r;
    };
  }

  /** Wrap the executor with budget checks before and after every attempt. */
  private budgeted(inner: ExecuteTask): ExecuteTask {
    return async (task, ctx) => {
      const before = this.overBudget();
      if (before) return { ok: false, skipped: true, reason: before };
      const result = await inner(task, ctx);
      this.overBudget();
      return result;
    };
  }

  constructor(private o: OrchestratorOptions) {}

  private now() {
    return this.o.now?.() ?? new Date().toISOString();
  }

  private decide(message: string) {
    this.o.store.append(this.o.runId, { type: "lead.decision", runId: this.o.runId, message, at: this.now() });
  }

  /** The user approves the proposed plan. */
  approve(): void {
    const s = projectRun(this.o.runId, this.o.store.read(this.o.runId));
    if (!s.plan) throw new Error("There is no plan to approve yet.");
    if (s.phase !== "planning") throw new Error("The plan is already approved.");
    this.o.store.append(this.o.runId, { type: "plan.approved", runId: this.o.runId, at: this.now() });
  }

  /** Run the approved plan to the end. */
  async execute(): Promise<RunOutcome> {
    const s = projectRun(this.o.runId, this.o.store.read(this.o.runId));
    if (s.phase === "planning") throw new Error("Approve the plan first.");
    const tasks = Object.values(s.tasks).map((t) => ({
      ...t,
      status: t.status === "draft" ? "queued" : t.status,
    })) as Task[];
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: this.o.worktrees.repo, encoding: "utf8" }).trim();
    this.o.store.append(this.o.runId, { type: "run.started", runId: this.o.runId, base, at: this.now() });
    this.decide(
      `Starting ${tasks.length} task(s) from ${base.slice(0, 8)} with up to ${this.o.limits.concurrency} in parallel.`,
    );

    const inner = this.looped(this.budgeted(this.executor()));
    this.scheduler = new Scheduler({
      runId: this.o.runId,
      store: this.o.store,
      tasks,
      limits: this.o.limits,
      now: this.o.now,
      reassign: (task, failure, tried) => this.reassign(task, failure, tried),
      execute: async (task, ctx) => {
        if (ctx.attempt === 1 && !this.reassigned.has(task.id)) {
          const err = this.prepareWorktree(task, base);
          if (err) return { ok: false, reason: err };
        }
        return inner(task, ctx);
      },
    });
    const result = await this.scheduler.run();
    if (result.status !== "done") {
      if (!result.stopped) this.decide(`Run ${result.status}. Task branches are kept for inspection.`);
      return result;
    }
    return { ...result, ...(await this.integrate(result.tasks, base)) };
  }

  /**
   * The user reviewed a finished task and left comments. Its worker runs again on the
   * task's own branch (on top of its earlier work) with the comments, through the same
   * checks and lead review, and then every task is merged into a fresh integration branch.
   */
  async revise(taskId: string, comments: ReviewComment[]): Promise<RunOutcome> {
    const s = projectRun(this.o.runId, this.o.store.read(this.o.runId));
    const task = s.tasks[taskId];
    if (!task) throw new Error(`No task ${taskId} in this run.`);
    if (s.phase !== "finished") throw new Error("Wait until the run has finished before reviewing a task.");
    if (!isRevisable(task)) throw new Error(`Task ${taskId} did not finish, so there is nothing to revise.`);
    const clean = comments.map((c) => ({ ...c, text: c.text.trim() })).filter((c) => c.text);
    if (!clean.length) throw new Error("Write at least one comment.");
    const base = s.base ?? this.guessBase(Object.values(s.tasks));
    this.o.store.append(this.o.runId, {
      type: "task.feedback",
      runId: this.o.runId,
      taskId,
      comments: clean,
      at: this.now(),
    });
    this.decide(`You asked for changes to ${taskId} (${clean.length} comment(s)). Sending it back to its worker.`);

    const revised = projectRun(this.o.runId, this.o.store.read(this.o.runId)).tasks[taskId]!;
    this.scheduler = new Scheduler({
      runId: this.o.runId,
      store: this.o.store,
      tasks: [{ ...revised, status: "queued", attempts: 0, dependsOn: [] }],
      limits: this.o.limits,
      now: this.o.now,
      execute: this.budgeted(this.executor()),
    });
    const result = await this.scheduler.run();
    if (result.status !== "done") {
      this.decide(`The revision of ${taskId} did not pass. The earlier version stays on its branch.`);
      return result;
    }
    const all = Object.values(projectRun(this.o.runId, this.o.store.read(this.o.runId)).tasks);
    // Rebuild the integration branch from scratch so it holds the revised task.
    this.o.worktrees.remove(this.o.runId, INTEGRATION, { deleteBranch: true });
    return { ...result, tasks: all, ...(await this.integrate(all, base)) };
  }

  /**
   * A task failed all its attempts. Ask the lead (or, without one, pick a worker on a
   * different agent) whether someone else should take it over. The worktree is reset to
   * the task's starting point so the new worker starts clean.
   */
  private async reassign(task: Task, failure: string, tried: string[]): Promise<Reassignment | undefined> {
    if (this.o.reassign === false || this.overBudget()) return undefined;
    const candidates = reassignCandidates(this.o.workers, tried);
    if (!candidates.length) return undefined;
    let pick: Reassignment | undefined;
    const lead = this.o.review;
    if (lead?.adapter.ask) {
      try {
        const res = await withAccountFailover(
          lead.adapter,
          lead.accounts,
          (env) =>
            lead.adapter.ask!<ReassignDecision>({
              prompt: buildReassignPrompt(task, failure, tried, candidates),
              cwd: this.o.worktrees.repo,
              schema: reassignSchema,
              model: lead.model,
              env,
              timeoutMs: lead.timeoutMs ?? 10 * 60_000,
            }),
          (message) => this.decide(message),
          lead.env,
        );
        this.o.store.append(this.o.runId, {
          type: "agent.usage",
          agentId: "lead",
          inputTokens: res.inputTokens ?? 0,
          outputTokens: res.outputTokens ?? 0,
          costUsd: res.costUsd,
          at: this.now(),
        });
        const d = res.data;
        if (d.assignee === "none" || !candidates.some((c) => c.id === d.assignee)) {
          this.decide(`${task.id} failed all its attempts; the lead will not hand it to another worker. ${d.note}`);
          return undefined;
        }
        pick = { assignee: d.assignee, note: d.note };
      } catch (err) {
        this.decide(`The lead could not decide about ${task.id} (${(err as Error).message}); trying another worker.`);
      }
    }
    if (!pick) {
      const w = pickFallback(this.o.workers, tried);
      if (!w) return undefined;
      pick = { assignee: w.id };
    }
    const wt = this.o.worktrees.list().find((w) => w.runId === this.o.runId && w.taskId === task.id);
    if (wt) revertWorktree(wt.path);
    this.reassigned.add(task.id);
    this.decide(
      `${task.id} failed all its attempts with ${tried.at(-1)}; handing it to ${pick.assignee}.${pick.note ? ` ${pick.note}` : ""}`,
    );
    return pick;
  }

  /** For runs logged before `run.started` existed: the commit all task branches grew from. */
  private guessBase(tasks: Task[]): string {
    const branches = tasks.map((t) => WorktreeManager.branchName(this.o.runId, t.id));
    return execFileSync("git", ["merge-base", "--octopus", ...branches], {
      cwd: this.o.worktrees.repo,
      encoding: "utf8",
    }).trim();
  }

  private executor() {
    return createTaskExecutor({
      runId: this.o.runId,
      store: this.o.store,
      worktrees: this.o.worktrees,
      agents: this.o.workers,
      adapters: this.o.adapters,
      accounts: this.o.accounts,
      review: this.o.review,
      defaultGates: this.o.defaultGates,
      memory: this.o.memory,
      approvals: this.o.approvals,
      questions: this.o.questions,
      agentTimeoutMs: this.o.agentTimeoutMs,
      gateTimeoutMs: this.o.gateTimeoutMs,
      now: this.o.now,
    });
  }

  /**
   * Continue a run that stopped mid-way (the app quit or crashed). Finished tasks stay as
   * they are; tasks that were running go back to the queue with their unfinished edits
   * reverted to the last commit; approvals that can no longer be answered are closed.
   * Then the run carries on and integrates as usual.
   */
  async resume(): Promise<RunOutcome> {
    const s = projectRun(this.o.runId, this.o.store.read(this.o.runId));
    if (s.phase !== "running" && s.phase !== "approved") throw new Error("This run is not interrupted.");
    const base = s.base ?? this.guessBase(Object.values(s.tasks));
    for (const a of s.approvals)
      this.o.store.append(this.o.runId, {
        type: "approval.resolved",
        id: a.id,
        approved: false,
        note: "The run was interrupted before you answered.",
        at: this.now(),
      });
    const ACTIVE = ["running", "verifying", "reviewing", "needs-human"];
    const restarted: string[] = [];
    const tasks = Object.values(s.tasks).map((t) => {
      if (!ACTIVE.includes(t.status)) return { ...t, status: t.status === "draft" ? "queued" : t.status } as Task;
      restarted.push(t.id);
      const wt = this.o.worktrees.list().find((w) => w.runId === this.o.runId && w.taskId === t.id);
      if (wt) revertWorktree(wt.path);
      this.o.store.append(this.o.runId, {
        type: "task.status",
        taskId: t.id,
        status: "queued",
        reason: "Restarted after the run was interrupted",
        at: this.now(),
      });
      // The interrupted attempt does not count against the task.
      return { ...t, status: "queued", maxAttempts: Math.max(t.maxAttempts, t.attempts + 1) } as Task;
    });
    // Tasks cancelled only because a dependency was interrupted get another chance too.
    const live = new Set(tasks.filter((t) => t.status !== "failed").map((t) => t.id));
    for (const t of tasks)
      if (t.status === "cancelled" && t.dependsOn.every((d) => live.has(d))) {
        t.status = "queued";
        restarted.push(t.id);
      }
    this.decide(
      `Resuming the interrupted run: ${restarted.length ? `restarting ${restarted.join(", ")}` : "no task was in progress"}; ${tasks.filter((t) => t.status === "done").length} task(s) already done.`,
    );
    const inner = this.looped(this.budgeted(this.executor()));
    const started = new Set(tasks.filter((t) => t.attempts > 0 || t.status === "done").map((t) => t.id));
    this.scheduler = new Scheduler({
      runId: this.o.runId,
      store: this.o.store,
      tasks,
      limits: this.o.limits,
      now: this.o.now,
      reassign: (task, failure, tried) => this.reassign(task, failure, tried),
      execute: async (task, ctx) => {
        // Tasks that never started still need their worktree built on their dependencies.
        if (!started.has(task.id) && !this.reassigned.has(task.id)) {
          started.add(task.id);
          const err = this.prepareWorktree(task, base);
          if (err) return { ok: false, reason: err };
        }
        return inner(task, ctx);
      },
    });
    const result = await this.scheduler.run();
    if (result.status !== "done") {
      if (!result.stopped) this.decide(`Run ${result.status}. Task branches are kept for inspection.`);
      return result;
    }
    this.o.worktrees.remove(this.o.runId, INTEGRATION, { deleteBranch: true });
    return { ...result, ...(await this.integrate(result.tasks, base)) };
  }

  /** Can the running work still be changed (tasks added, changed or stopped)? */
  isSteerable(): boolean {
    return !!this.scheduler?.isRunning();
  }

  /**
   * Apply the lead's changes to the running work, one by one. Returns a line per action
   * saying what happened (a refused action does not stop the others).
   */
  steer(actions: SteerAction[]): string[] {
    const out: string[] = [];
    for (const a of actions) {
      try {
        if (!this.scheduler?.isRunning()) throw new Error("the run is no longer starting new work");
        if (a.type === "cancel_task") {
          this.scheduler.cancelTask(a.taskId, `Stopped at your request: ${a.reason}`);
          out.push(`Stopped ${a.taskId}.`);
        } else if (a.type === "update_task") {
          this.scheduler.updateTask(a.taskId, a.brief);
          this.o.store.append(this.o.runId, {
            type: "task.updated",
            runId: this.o.runId,
            taskId: a.taskId,
            brief: a.brief,
            at: this.now(),
          });
          out.push(`Changed the instructions of ${a.taskId}.`);
        } else {
          const s = projectRun(this.o.runId, this.o.store.read(this.o.runId));
          const existing = Object.values(s.tasks).map(
            ({ id, title, brief, scope, acceptance, dependsOn, assignee }) => ({
              id,
              title,
              brief,
              scope,
              acceptance,
              dependsOn,
              assignee: assignee ?? "",
            }),
          );
          const { plan, errors } = normalizePlan(
            { goal: s.goal ?? "", tasks: [...existing, a.task] },
            { runId: this.o.runId, workers: this.o.workers, maxAttempts: Object.values(s.tasks)[0]?.maxAttempts },
          );
          if (!plan) throw new Error(errors.join(" "));
          const task = plan.tasks.find((t) => t.id === a.task.id)!;
          this.scheduler.addTask({ ...task, status: "queued" });
          this.o.store.append(this.o.runId, {
            type: "task.added",
            runId: this.o.runId,
            task: { ...task, status: "queued" },
            at: this.now(),
          });
          out.push(`Added ${task.id}${task.dependsOn.length ? ` (after ${task.dependsOn.join(", ")})` : ""}.`);
        }
      } catch (err) {
        out.push(
          `Could not ${a.type.replace("_", " ")} ${"taskId" in a ? a.taskId : a.task.id}: ${(err as Error).message}`,
        );
      }
    }
    if (out.length) this.decide(out.join(" "));
    return out;
  }

  cancel(): void {
    this.scheduler?.cancel();
  }

  /** Say what was done to a new worktree's dependencies; return the setup failure, if any. */
  private reportPrepared(what: string, wt: Worktree): string | undefined {
    const p = wt.prepared;
    if (!p) return undefined;
    const done = [
      p.linked.length ? `linked ${p.linked.join(", ")}` : "",
      p.pub.length ? `resolved Dart packages in ${p.pub.join(", ")}` : "",
    ].filter(Boolean);
    if (done.length || p.warnings.length)
      this.decide(
        `Prepared ${what}'s worktree: ${done.join("; ") || "nothing to link"}.${p.warnings.length ? ` ${p.warnings.join(" ")}` : ""}`,
      );
    return p.setupError ? `${what}: ${p.setupError}` : undefined;
  }

  /** Build the task's worktree on top of its dependencies' branches. */
  private prepareWorktree(task: Task, base: string): string | undefined {
    const deps = task.dependsOn.map((d) => WorktreeManager.branchName(this.o.runId, d));
    const wt = this.o.worktrees.create(this.o.runId, task.id, deps[0] ?? base);
    const prepError = this.reportPrepared(task.id, wt);
    if (prepError) return prepError;
    for (const branch of deps.slice(1)) {
      try {
        execFileSync("git", [...MERGER, "merge", "--no-edit", "-q", branch], { cwd: wt.path, stdio: "pipe" });
      } catch {
        execFileSync("git", ["merge", "--abort"], { cwd: wt.path, stdio: "ignore" });
        return `Could not combine the results of ${task.dependsOn.join(", ")}: their changes conflict.`;
      }
    }
    return undefined;
  }

  /**
   * Merge all task branches (dependency order) into the integration branch, then run
   * every task's acceptance commands there once more. Each task was checked on its own
   * branch; only the merged result shows whether they work together (and catches checks
   * that passed vacuously, e.g. tests that skipped because the code they test was not
   * there yet).
   */
  private async integrate(
    tasks: Task[],
    base: string,
  ): Promise<Pick<RunOutcome, "integrationBranch" | "integrationError">> {
    const wt = this.o.worktrees.create(this.o.runId, INTEGRATION, base);
    const prepError = this.reportPrepared("the merged result", wt);
    if (prepError) {
      this.decide(prepError);
      return { integrationError: prepError };
    }
    for (const t of topoOrder(tasks)) {
      const branch = WorktreeManager.branchName(this.o.runId, t.id);
      try {
        execFileSync("git", [...MERGER, "merge", "--no-edit", "-q", branch], { cwd: wt.path, stdio: "pipe" });
      } catch {
        execFileSync("git", ["merge", "--abort"], { cwd: wt.path, stdio: "ignore" });
        const error = `Merging ${t.id} into the integration branch conflicts with earlier tasks.`;
        this.decide(error);
        return { integrationError: error };
      }
    }

    const checks = [...new Set([...(this.o.defaultGates ?? []), ...topoOrder(tasks).flatMap((t) => t.acceptance)])];
    if (checks.length) {
      this.decide(`Running all ${checks.length} acceptance check(s) on the merged result…`);
      const gate = await runGate(checks, wt.path, { timeoutMs: this.o.gateTimeoutMs });
      for (const r of gate.results) {
        this.o.store.append(this.o.runId, {
          type: "agent.output",
          taskId: INTEGRATION,
          agentId: "gate",
          chunk: `\n$ ${r.command}  (exit ${r.exitCode}, ${Math.round(r.durationMs / 100) / 10}s)\n${r.output}\n`,
          at: this.now(),
        });
      }
      if (!gate.ok) {
        const error = `The merged result fails its checks. ${describeGateFailure(gate)}`;
        this.decide(error);
        return { integrationBranch: wt.branch, integrationError: error };
      }
    }
    this.decide(
      `All tasks merged into ${wt.branch} and all checks pass on the merged result. Review it and merge it into your branch, or open a pull request.`,
    );
    return { integrationBranch: wt.branch };
  }
}

function topoOrder(tasks: Task[]): Task[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const out: Task[] = [];
  const seen = new Set<string>();
  const visit = (t: Task) => {
    if (seen.has(t.id)) return;
    seen.add(t.id);
    for (const d of t.dependsOn) visit(byId.get(d)!);
    out.push(t);
  };
  tasks.forEach(visit);
  return out;
}

/** A finished task, or one whose last revision failed (its earlier version is still on its branch). */
export function isRevisable(task: Pick<Task, "status" | "feedback">): boolean {
  return task.status === "done" || (task.status === "failed" && !!task.feedback?.length);
}
