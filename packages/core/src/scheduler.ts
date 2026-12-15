import type { AgentId, OrhoEvent, RunId, Task, TaskId, TaskStatus } from "@orhoai/shared";
import type { EventStore } from "./event-store.js";

const FINAL: TaskStatus[] = ["done", "failed", "cancelled"];

/**
 * Tasks whose dependencies are all done and that are waiting to run.
 * The scheduler starts these in parallel, each in its own worktree.
 */
export function readyTasks(tasks: Task[]): Task[] {
  const done = new Set(tasks.filter((t) => t.status === "done").map((t) => t.id));
  return tasks.filter((t) => t.status === "queued" && t.dependsOn.every((d) => done.has(d)));
}

/** Throw if a task depends on an unknown task or the dependencies form a cycle. */
export function validateTaskGraph(tasks: Task[]): void {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  for (const t of tasks) {
    for (const d of t.dependsOn) if (!byId.has(d)) throw new Error(`Task ${t.id} depends on unknown task ${d}`);
  }
  const state = new Map<TaskId, "visiting" | "done">();
  const visit = (id: TaskId, path: TaskId[]) => {
    if (state.get(id) === "done") return;
    if (state.get(id) === "visiting") throw new Error(`Dependency cycle: ${[...path, id].join(" -> ")}`);
    state.set(id, "visiting");
    for (const d of byId.get(id)!.dependsOn) visit(d, [...path, id]);
    state.set(id, "done");
  };
  for (const t of tasks) visit(t.id, []);
}

export interface Limits {
  /** Tasks running at once across all agents. */
  concurrency: number;
  /** Tasks running at once per agent, e.g. { codex: 1 } for a rate-limited plan. */
  perAgent?: Record<AgentId, number>;
}

/**
 * Pure selection: which ready tasks to start now, given what is running and the limits.
 * Order follows the plan order, so the lead's priorities are respected.
 */
export function pickTasks(tasks: Task[], limits: Limits): Task[] {
  const running = tasks.filter((t) => t.status === "running");
  let free = limits.concurrency - running.length;
  const perAgentRunning = new Map<string, number>();
  for (const t of running) perAgentRunning.set(t.assignee ?? "", (perAgentRunning.get(t.assignee ?? "") ?? 0) + 1);

  const picked: Task[] = [];
  for (const t of readyTasks(tasks)) {
    if (free <= 0) break;
    const agent = t.assignee ?? "";
    const cap = limits.perAgent?.[agent];
    const used = perAgentRunning.get(agent) ?? 0;
    if (cap !== undefined && used >= cap) continue;
    picked.push(t);
    perAgentRunning.set(agent, used + 1);
    free--;
  }
  return picked;
}

/** What running one task attempt produced. */
export interface AttemptResult {
  ok: boolean;
  /** Why it failed; fed back to the agent on the next attempt. */
  reason?: string;
  /** The attempt did not run (e.g. the budget ran out): cancel the task, no retry. */
  skipped?: boolean;
  /** Fail now: no retry and no hand-over (e.g. the user said to stop). */
  final?: boolean;
}

/**
 * Runs one attempt of a task: in a real run this creates the worktree, calls the
 * adapter and runs the acceptance gate. `attempt` starts at 1; `previousFailure` is the
 * reason the last attempt failed, so the agent can fix it.
 */
export type ExecuteTask = (
  task: Task,
  ctx: { attempt: number; previousFailure?: string; signal: AbortSignal },
) => Promise<AttemptResult>;

export interface SchedulerOptions {
  runId: RunId;
  tasks: Task[];
  store: EventStore;
  execute: ExecuteTask;
  limits: Limits;
  /**
   * Called when a task has used all its attempts. Return another worker to hand it to
   * (it starts over with fresh attempts), or undefined to let it fail. `tried` lists
   * the workers that already failed this task.
   */
  reassign?: (task: Task, failure: string, tried: AgentId[]) => Promise<Reassignment | undefined>;
  now?: () => string;
}

export interface Reassignment {
  assignee: AgentId;
  /** Shown to the new worker next to the earlier failure. */
  note?: string;
}

export interface SchedulerResult {
  status: "done" | "failed" | "cancelled";
  tasks: Task[];
  /** Why the scheduler stopped starting new work early (see `drain`). */
  stopped?: string;
}

/**
 * Dependency-aware scheduler with parallel lanes, per-agent limits, retries and
 * cancellation. Every state change is written to the event store, so the UI can
 * follow along and a run can be resumed.
 *
 * - A task starts once all its dependencies are done.
 * - A failed attempt is retried (with the failure reason) up to `maxAttempts`.
 * - A task that runs out of attempts fails, and every task that depends on it,
 *   directly or not, is cancelled.
 */
export class Scheduler {
  private tasks: Map<TaskId, Task>;
  private failures = new Map<TaskId, string>();
  private tried = new Map<TaskId, AgentId[]>();
  private controllers = new Map<TaskId, AbortController>();
  private cancelled = false;
  private draining?: string;
  private running = false;
  private wake?: () => void;

  constructor(private opts: SchedulerOptions) {
    validateTaskGraph(opts.tasks);
    if (opts.limits.concurrency < 1) throw new Error("concurrency must be at least 1");
    this.tasks = new Map(opts.tasks.map((t) => [t.id, { ...t, dependsOn: [...t.dependsOn] }]));
  }

  /** Current task snapshot. */
  snapshot(): Task[] {
    return [...this.tasks.values()].map((t) => ({ ...t }));
  }

  /** Stop the run: abort running attempts and cancel everything not finished. */
  cancel(reason = "Run cancelled"): void {
    if (this.cancelled) return;
    this.cancelled = true;
    for (const c of this.controllers.values()) c.abort();
    for (const t of this.tasks.values()) if (!FINAL.includes(t.status)) this.setStatus(t, "cancelled", reason);
    this.wake?.();
  }

  /**
   * Stop starting new work, e.g. because the budget ran out. Running attempts finish;
   * tasks that would retry or are still waiting are cancelled with `reason`.
   */
  /** Still starting or running work (tasks can be added or changed). */
  isRunning(): boolean {
    return this.running && !this.cancelled && !this.draining;
  }

  /** Add a task while the run works. Its dependencies must exist; it starts when they are done. */
  addTask(task: Task): void {
    if (!this.isRunning()) throw new Error("The run is no longer starting new work.");
    if (this.tasks.has(task.id)) throw new Error(`There is already a task ${task.id}.`);
    validateTaskGraph([...this.tasks.values(), task]);
    const failed = task.dependsOn.filter((d) => ["failed", "cancelled"].includes(this.tasks.get(d)!.status));
    if (failed.length) throw new Error(`${task.id} depends on ${failed.join(", ")}, which did not finish.`);
    this.tasks.set(task.id, { ...task, dependsOn: [...task.dependsOn], status: "queued", attempts: 0 });
    this.wake?.();
  }

  /** Waiting tasks that depend on `from` depend on `to` instead. Returns the tasks changed. */
  redirectDependents(from: TaskId, to: TaskId, except: TaskId[] = []): Task[] {
    const changed: Task[] = [];
    for (const t of this.tasks.values()) {
      if (t.id === to || except.includes(t.id) || t.status !== "queued" || !t.dependsOn.includes(from)) continue;
      t.dependsOn = t.dependsOn.map((d) => (d === from ? to : d));
      changed.push({ ...t });
    }
    return changed;
  }

  /** Change the instructions of a task that has not started yet. */
  updateTask(id: TaskId, brief: string): void {
    const t = this.tasks.get(id);
    if (!t) throw new Error(`No task ${id}.`);
    if (t.status !== "queued" || t.attempts > 0)
      throw new Error(`${id} has already started; only waiting tasks can be changed.`);
    t.brief = brief;
  }

  /** Stop one task (aborting it if it runs) and everything that depends on it. */
  cancelTask(id: TaskId, reason: string): void {
    const t = this.tasks.get(id);
    if (!t) throw new Error(`No task ${id}.`);
    if (FINAL.includes(t.status)) throw new Error(`${id} is already ${t.status}.`);
    this.controllers.get(id)?.abort();
    this.setStatus(t, "cancelled", reason);
    this.cancelDependents(id);
    this.wake?.();
  }

  isDraining(): boolean {
    return !!this.draining;
  }

  drain(reason: string): void {
    if (this.draining || this.cancelled) return;
    this.draining = reason;
    this.wake?.();
  }

  async run(): Promise<SchedulerResult> {
    this.running = true;
    const inFlight = new Set<Promise<void>>();
    for (;;) {
      if (!this.cancelled && !this.draining) {
        for (const t of pickTasks([...this.tasks.values()], this.opts.limits)) {
          const p = this.attempt(t).finally(() => inFlight.delete(p));
          inFlight.add(p);
        }
      }
      if (inFlight.size === 0) break;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
        Promise.race(inFlight).then(resolve);
      });
    }
    this.running = false;
    // Anything still queued could not start (a dependency failed or was cancelled).
    for (const t of this.tasks.values())
      if (t.status === "queued") this.setStatus(t, "cancelled", this.draining ?? "Blocked by a failed dependency");

    const all = this.snapshot();
    const status =
      this.cancelled || (this.draining && !all.every((t) => t.status === "done"))
        ? "cancelled"
        : all.every((t) => t.status === "done")
          ? "done"
          : "failed";
    return { status, tasks: all, ...(this.draining ? { stopped: this.draining } : {}) };
  }

  private async attempt(t: Task): Promise<void> {
    const controller = new AbortController();
    this.controllers.set(t.id, controller);
    t.attempts += 1;
    this.setStatus(t, "running", t.attempts > 1 ? `Attempt ${t.attempts} of ${t.maxAttempts}` : undefined);

    let result: AttemptResult;
    try {
      result = await this.opts.execute(
        { ...t },
        {
          attempt: t.attempts,
          previousFailure: this.failures.get(t.id),
          signal: controller.signal,
        },
      );
    } catch (err) {
      result = { ok: false, reason: err instanceof Error ? err.message : String(err) };
    } finally {
      this.controllers.delete(t.id);
    }

    if (this.cancelled || t.status === "cancelled") return;
    if (result.ok) {
      this.setStatus(t, "done");
      return;
    }
    const reason = result.reason ?? "Attempt failed";
    if (result.skipped) {
      this.setStatus(t, "cancelled", reason);
      this.cancelDependents(t.id);
      return;
    }
    this.failures.set(t.id, reason);
    if (this.draining || result.final) {
      this.setStatus(t, "failed", reason);
      this.cancelDependents(t.id);
      return;
    }
    if (t.attempts < t.maxAttempts) {
      this.setStatus(t, "queued", `Retrying: ${reason}`);
      return;
    }
    const tried = [...(this.tried.get(t.id) ?? []), t.assignee ?? ""];
    this.tried.set(t.id, tried);
    let next: Reassignment | undefined;
    try {
      next = await this.opts.reassign?.({ ...t }, reason, tried);
    } catch {
      next = undefined;
    }
    if (this.cancelled) return;
    if (next && !tried.includes(next.assignee)) {
      const from = t.assignee ?? "";
      t.assignee = next.assignee;
      t.attempts = 0;
      this.failures.set(
        t.id,
        `Another agent (${from}) could not finish this task. Its last failure:\n${reason}` +
          (next.note ? `\n\nNote from the lead: ${next.note}` : ""),
      );
      this.opts.store.append(this.opts.runId, {
        type: "task.reassigned",
        taskId: t.id,
        from,
        to: next.assignee,
        reason,
        note: next.note,
        at: this.opts.now?.() ?? new Date().toISOString(),
      });
      this.setStatus(t, "queued", `Reassigned to ${next.assignee}`);
    } else {
      this.setStatus(t, "failed", reason);
      this.cancelDependents(t.id);
    }
  }

  private cancelDependents(failed: TaskId): void {
    for (const t of this.tasks.values()) {
      if (t.status === "queued" && t.dependsOn.includes(failed)) {
        this.setStatus(t, "cancelled", `Dependency ${failed} failed`);
        this.cancelDependents(t.id);
      }
    }
  }

  private setStatus(t: Task, status: TaskStatus, reason?: string): void {
    t.status = status;
    const event: OrhoEvent = {
      type: "task.status",
      taskId: t.id,
      status,
      reason,
      at: this.opts.now?.() ?? new Date().toISOString(),
    };
    this.opts.store.append(this.opts.runId, event);
  }
}
