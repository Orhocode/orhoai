/**
 * Shared domain types for OrhoAI.
 * Every package (core, adapters, desktop) speaks in these types.
 */

export type AgentId = string;
export type TaskId = string;
export type RunId = string;

/** What an agent is allowed to do inside its worktree. */
export type PermissionLevel = "read-only" | "supervised" | "auto";

/** Role an agent plays in a run. */
export type AgentRole = "lead" | "worker" | "reviewer";

export interface AgentProfile {
  id: AgentId;
  /** Adapter key, e.g. "claude-code", "codex", "gemini". */
  adapter: string;
  displayName: string;
  role: AgentRole;
  model?: string;
  permission: PermissionLevel;
  /** Optional spending cap for this agent, in USD. */
  budgetUsd?: number;
}

export type TaskStatus =
  | "draft" // written during planning, not approved yet
  | "queued"
  | "running"
  | "verifying" // tests / lint gate
  | "reviewing" // lead agent reviews the diff
  | "needs-human"
  | "done"
  | "failed"
  | "cancelled";

export interface Task {
  id: TaskId;
  runId: RunId;
  parentId?: TaskId;
  title: string;
  /** Full instructions handed to the worker. */
  brief: string;
  /** Files or globs the worker is expected to touch. */
  scope: string[];
  /** Commands that must pass, e.g. ["pnpm test"]. */
  acceptance: string[];
  dependsOn: TaskId[];
  assignee?: AgentId;
  status: TaskStatus;
  attempts: number;
  maxAttempts: number;
  worktreePath?: string;
  branch?: string;
}

/** A plan the lead agent drafts with the user. Nothing executes until approved. */
export interface Plan {
  runId: RunId;
  goal: string;
  tasks: Task[];
  approvedAt?: string;
}

/** Append-only event log: the single source of truth the UI renders from. */
export type OrhoEvent =
  | { type: "run.created"; runId: RunId; goal: string; at: string }
  | { type: "plan.proposed"; runId: RunId; plan: Plan; at: string }
  | { type: "plan.approved"; runId: RunId; at: string }
  | { type: "task.status"; taskId: TaskId; status: TaskStatus; reason?: string; at: string }
  | { type: "agent.output"; taskId: TaskId; agentId: AgentId; chunk: string; at: string }
  | { type: "agent.usage"; agentId: AgentId; inputTokens: number; outputTokens: number; costUsd?: number; at: string }
  | { type: "lead.decision"; runId: RunId; message: string; at: string }
  /** Planning conversation between the user and the lead agent. */
  | { type: "chat.message"; runId: RunId; role: "user" | "lead"; text: string; at: string }
  | { type: "approval.requested"; id: string; runId: RunId; action: string; detail: string; at: string }
  | { type: "approval.resolved"; id: string; approved: boolean; at: string };
