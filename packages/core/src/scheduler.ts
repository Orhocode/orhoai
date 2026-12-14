import type { Task } from "@orhoai/shared";

/**
 * Tasks whose dependencies are all done and that are waiting to run.
 * The scheduler starts these in parallel, each in its own worktree.
 */
export function readyTasks(tasks: Task[]): Task[] {
  const done = new Set(tasks.filter((t) => t.status === "done").map((t) => t.id));
  return tasks.filter((t) => t.status === "queued" && t.dependsOn.every((d) => done.has(d)));
}
