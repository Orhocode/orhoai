/**
 * Shared domain types for OrhoAI.
 * Every package (core, adapters, desktop) speaks in these types.
 */

export type AgentId = string;
export type TaskId = string;
export type RunId = string;

/** What an agent is allowed to do inside its worktree. */
/**
 * What a worker may do without asking:
 * - read-only: read and answer, change nothing
 * - supervised: edit files; commands need permission (only usable interactively)
 * - auto: edit files and run the task's own check commands
 * - full: edit files and run any command (renders, generators, installs)
 */
export type PermissionLevel = "read-only" | "supervised" | "auto" | "full";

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
  /**
   * Files the task produces that must not be committed (videos, renders, exports): globs
   * relative to the repo. When the task passes they are copied into the user's own checkout
   * and left out of the commit.
   */
  outputs?: string[];
  /**
   * A checking task (e.g. a critic): when it reports problems ("ORHOAI-ISSUES: n"), a fix
   * task for `fixer` and a new round of this check are added, up to `maxRounds` checks.
   */
  loop?: { fixer: AgentId; maxRounds: number };
  /** Which round of a looping check this is (1 = the planned task). */
  round?: number;
  dependsOn: TaskId[];
  assignee?: AgentId;
  status: TaskStatus;
  attempts: number;
  maxAttempts: number;
  worktreePath?: string;
  branch?: string;
  /** Workers that failed this task before it was handed to the current assignee. */
  previousAssignees?: AgentId[];
  /** The user's latest review comments; the worker addresses them on its next run. */
  feedback?: ReviewComment[];
}

/** A comment the user leaves on a task's diff. `line` is in the new version of `file`. */
export interface ReviewComment {
  file?: string;
  line?: number;
  text: string;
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
  /** The user took the run's result: merged it into their branch, or opened a pull request. */
  | { type: "run.applied"; runId: RunId; kind: "merge" | "pr"; ref: string; branch: string; at: string }
  /** Work started from this commit of the user's repository. */
  | { type: "run.started"; runId: RunId; base: string; at: string }
  /** The lead added a task while the run was working (the user asked for it). */
  | { type: "task.added"; runId: RunId; task: Task; at: string }
  /** The lead changed a task that has not started yet. */
  | { type: "task.updated"; runId: RunId; taskId: TaskId; brief?: string; dependsOn?: TaskId[]; at: string }
  /** Output files of a task were delivered to the user's checkout (not committed). */
  | {
      type: "task.outputs";
      runId: RunId;
      taskId: TaskId;
      files: { path: string; dest: string; bytes: number }[];
      at: string;
    }
  /** A task that failed all its attempts is handed to another worker. */
  | {
      type: "task.reassigned";
      taskId: TaskId;
      from: AgentId;
      to: AgentId;
      reason: string;
      note?: string;
      at: string;
    }
  /** The user reviewed a finished task and asked for changes. */
  | { type: "task.feedback"; runId: RunId; taskId: TaskId; comments: ReviewComment[]; at: string }
  | { type: "task.status"; taskId: TaskId; status: TaskStatus; reason?: string; at: string }
  | { type: "agent.output"; taskId: TaskId; agentId: AgentId; chunk: string; at: string }
  | { type: "agent.usage"; agentId: AgentId; inputTokens: number; outputTokens: number; costUsd?: number; at: string }
  | { type: "lead.decision"; runId: RunId; message: string; at: string }
  /** Planning conversation between the user and the lead agent. */
  | { type: "chat.message"; runId: RunId; role: "user" | "lead"; text: string; at: string }
  | {
      type: "approval.requested";
      id: string;
      runId: RunId;
      taskId?: TaskId;
      action: string;
      detail: string;
      at: string;
    }
  | { type: "approval.resolved"; id: string; approved: boolean; note?: string; at: string };
