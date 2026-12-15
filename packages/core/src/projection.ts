import type { AgentId, Plan, Task, TaskId, TaskStatus } from "@orhoai/shared";
import type { StoredEvent } from "./event-store.js";

export type { StoredEvent };

export interface PendingApproval {
  id: string;
  taskId?: string;
  action: string;
  detail: string;
  at: string;
}

export interface AgentUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

/** Everything the UI needs about one run, rebuilt from its events. */
export interface RunState {
  runId: string;
  goal?: string;
  createdAt?: string;
  phase: "planning" | "approved" | "running" | "finished";
  plan?: Plan;
  tasks: Record<TaskId, Task>;
  /** Output per task, concatenated in order. */
  output: Record<TaskId, string>;
  decisions: { message: string; at: string }[];
  /** Planning conversation, in order. */
  messages: { role: "user" | "lead"; text: string; at: string }[];
  approvals: PendingApproval[];
  usage: Record<AgentId, AgentUsage>;
  /** Commit the run started from. */
  base?: string;
  /** Output files delivered to the user's checkout, per task. */
  outputs: Record<string, { path: string; dest: string; bytes: number }[]>;
  /** How the user took the result, newest last. */
  applied: { kind: "merge" | "pr"; ref: string; branch: string; at: string }[];
  totalCostUsd: number;
  lastSeq: number;
}

const FINAL: TaskStatus[] = ["done", "failed", "cancelled"];

export function emptyRun(runId: string): RunState {
  return {
    runId,
    phase: "planning",
    tasks: {},
    output: {},
    decisions: [],
    messages: [],
    approvals: [],
    usage: {},
    applied: [],
    outputs: {},
    totalCostUsd: 0,
    lastSeq: 0,
  };
}

/** Apply one event. Pure apart from mutating `s`, so the UI can fold events as they stream in. */
export function applyEvent(s: RunState, { seq, event: e }: StoredEvent): RunState {
  if (seq <= s.lastSeq) return s; // already applied
  s.lastSeq = seq;
  switch (e.type) {
    case "run.created":
      s.goal = e.goal;
      s.createdAt = e.at;
      break;
    case "plan.proposed":
      s.plan = e.plan;
      s.tasks = Object.fromEntries(e.plan.tasks.map((t) => [t.id, { ...t }]));
      break;
    case "plan.approved":
      s.phase = "approved";
      if (s.plan) s.plan.approvedAt = e.at;
      for (const t of Object.values(s.tasks)) if (t.status === "draft") t.status = "queued";
      break;
    case "run.applied":
      s.applied.push({ kind: e.kind, ref: e.ref, branch: e.branch, at: e.at });
      break;
    case "run.started":
      s.base = e.base;
      break;
    case "task.outputs":
      s.outputs[e.taskId] = e.files;
      break;
    case "task.added":
      s.tasks[e.task.id] = { ...e.task };
      s.plan?.tasks.push({ ...e.task });
      if (s.phase === "finished") s.phase = "running";
      break;
    case "task.updated": {
      const t = s.tasks[e.taskId];
      if (t && e.brief !== undefined) t.brief = e.brief;
      if (t && e.dependsOn) t.dependsOn = [...e.dependsOn];
      break;
    }
    case "task.reassigned": {
      const t = s.tasks[e.taskId];
      if (t) {
        t.previousAssignees = [...(t.previousAssignees ?? []), e.from];
        t.assignee = e.to;
        t.attempts = 0;
      }
      break;
    }
    case "task.feedback": {
      const t = s.tasks[e.taskId];
      if (t) {
        t.feedback = e.comments;
        // A revision starts with fresh attempts.
        t.attempts = 0;
      }
      break;
    }
    case "task.status": {
      const t = s.tasks[e.taskId];
      if (t) {
        // Going on after a question to the user is the same attempt.
        if (e.status === "running" && t.status !== "running" && t.status !== "needs-human") t.attempts += 1;
        t.status = e.status;
      }
      if ((s.phase === "approved" || s.phase === "finished") && e.status === "running") s.phase = "running";
      const all = Object.values(s.tasks);
      if (all.length && all.every((x) => FINAL.includes(x.status))) s.phase = "finished";
      break;
    }
    case "agent.output":
      s.output[e.taskId] = (s.output[e.taskId] ?? "") + e.chunk;
      break;
    case "agent.usage": {
      const u = (s.usage[e.agentId] ??= { inputTokens: 0, outputTokens: 0, costUsd: 0 });
      u.inputTokens += e.inputTokens;
      u.outputTokens += e.outputTokens;
      u.costUsd += e.costUsd ?? 0;
      s.totalCostUsd += e.costUsd ?? 0;
      break;
    }
    case "lead.decision":
      s.decisions.push({ message: e.message, at: e.at });
      break;
    case "chat.message":
      s.messages.push({ role: e.role, text: e.text, at: e.at });
      break;
    case "approval.requested":
      s.approvals.push({ id: e.id, taskId: e.taskId, action: e.action, detail: e.detail, at: e.at });
      break;
    case "approval.resolved":
      s.approvals = s.approvals.filter((a) => a.id !== e.id);
      break;
  }
  return s;
}

/** Rebuild a run's state from its full event history. */
export function projectRun(runId: string, events: StoredEvent[]): RunState {
  return events.reduce(applyEvent, emptyRun(runId));
}
