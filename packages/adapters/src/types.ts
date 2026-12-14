import type { PermissionLevel } from "@orhoai/shared";

export interface AgentRunRequest {
  /** Instructions for the agent. */
  prompt: string;
  /** Working directory: the task's git worktree. */
  cwd: string;
  model?: string;
  permission: PermissionLevel;
  /** Abort the run after this many ms. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface AgentRunResult {
  exitCode: number;
  /** Final message from the agent, if the CLI reports one. */
  summary?: string;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

/**
 * Every coding agent plugs in through this interface.
 * Adding a new agent = one file implementing AgentAdapter.
 */
export interface AgentAdapter {
  /** Stable key used in config, e.g. "claude-code". */
  readonly key: string;
  readonly displayName: string;
  /** Is the CLI installed and signed in? */
  detect(): Promise<{ installed: boolean; version?: string; detail?: string }>;
  /** Run one headless turn. Output chunks are streamed through onOutput. */
  run(req: AgentRunRequest, onOutput: (chunk: string) => void): Promise<AgentRunResult>;
}
