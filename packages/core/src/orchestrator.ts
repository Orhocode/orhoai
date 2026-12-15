import { execFileSync } from "node:child_process";
import type { AgentAdapter } from "@orhoai/adapters";
import type { AgentProfile, ReviewComment, RunId, Task } from "@orhoai/shared";
import type { AccountStore } from "./accounts.js";
import type { EventStore } from "./event-store.js";
import { createTaskExecutor } from "./executor.js";
import { describeGateFailure, runGate } from "./gates.js";
import { projectRun } from "./projection.js";
import type { Reviewer } from "./review.js";
import { Scheduler, type Limits, type SchedulerResult } from "./scheduler.js";
import { WorktreeManager } from "./worktrees.js";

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

    const inner = this.executor();
    this.scheduler = new Scheduler({
      runId: this.o.runId,
      store: this.o.store,
      tasks,
      limits: this.o.limits,
      now: this.o.now,
      execute: async (task, ctx) => {
        if (ctx.attempt === 1) {
          const err = this.prepareWorktree(task, base);
          if (err) return { ok: false, reason: err };
        }
        return inner(task, ctx);
      },
    });
    const result = await this.scheduler.run();
    if (result.status !== "done") {
      this.decide(`Run ${result.status}. Task branches are kept for inspection.`);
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
    if (task.status !== "done") throw new Error(`Task ${taskId} did not finish, so there is nothing to revise.`);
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
      execute: this.executor(),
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
      agentTimeoutMs: this.o.agentTimeoutMs,
      gateTimeoutMs: this.o.gateTimeoutMs,
      now: this.o.now,
    });
  }

  cancel(): void {
    this.scheduler?.cancel();
  }

  /** Build the task's worktree on top of its dependencies' branches. */
  private prepareWorktree(task: Task, base: string): string | undefined {
    const deps = task.dependsOn.map((d) => WorktreeManager.branchName(this.o.runId, d));
    const wt = this.o.worktrees.create(this.o.runId, task.id, deps[0] ?? base);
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
