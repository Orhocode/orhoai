import { randomUUID } from "node:crypto";
import type { RunId, TaskId } from "@orhoai/shared";
import type { EventStore } from "./event-store.js";

export interface ApprovalRequest {
  runId: RunId;
  taskId?: TaskId;
  /** One line, e.g. "Adds or changes dependencies". */
  action: string;
  /** What exactly, e.g. the files and the relevant diff. */
  detail: string;
}

export interface ApprovalAnswer {
  approved: boolean;
  /** Optional note from the user, passed to the worker on rejection. */
  note?: string;
}

/**
 * The approval queue: work that needs a person's yes waits here. A request is written to
 * the run's event log (so every front end shows it) and resolves when the user answers.
 */
export class ApprovalBroker {
  private pending = new Map<string, { runId: RunId; resolve: (a: ApprovalAnswer) => void }>();

  constructor(
    private store: EventStore,
    private now: () => string = () => new Date().toISOString(),
  ) {}

  request(req: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalAnswer> {
    const id = randomUUID();
    this.store.append(req.runId, {
      type: "approval.requested",
      id,
      runId: req.runId,
      taskId: req.taskId,
      action: req.action,
      detail: req.detail,
      at: this.now(),
    });
    return new Promise((resolve) => {
      this.pending.set(id, { runId: req.runId, resolve });
      signal?.addEventListener("abort", () => this.resolve(req.runId, id, { approved: false, note: "Cancelled" }), {
        once: true,
      });
    });
  }

  /** The user answered. Returns false if there is no such pending request. */
  resolve(runId: RunId, id: string, answer: ApprovalAnswer): boolean {
    const p = this.pending.get(id);
    if (!p || p.runId !== runId) return false;
    this.pending.delete(id);
    this.store.append(runId, {
      type: "approval.resolved",
      id,
      approved: answer.approved,
      note: answer.note,
      at: this.now(),
    });
    p.resolve(answer);
    return true;
  }

  isPending(id: string): boolean {
    return this.pending.has(id);
  }
}
