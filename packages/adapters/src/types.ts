import type { PermissionLevel } from "@orhoai/shared";

export interface AgentRunRequest {
  /** Instructions for the agent. */
  prompt: string;
  /** Working directory: the task's git worktree. */
  cwd: string;
  model?: string;
  permission: PermissionLevel;
  /** Extra environment for the CLI, e.g. the selected account's config dir. */
  env?: Record<string, string>;
  /**
   * Shell commands the agent may run without asking, so it can check its own work
   * before handing it in: the task's acceptance commands. Agents run in an isolated
   * worktree, and OrhoAI runs the same commands in its gate afterwards anyway.
   */
  allowedCommands?: string[];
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

export interface ModelOption {
  /** Value passed to the CLI's --model flag. */
  id: string;
  label: string;
}

export interface AuthStatus {
  loggedIn: boolean;
  /** Who is signed in, when the CLI reports it (e-mail, plan, method). */
  detail?: string;
}

/** One usage limit of the signed-in account, as the CLI reports it. */
export interface QuotaWindow {
  /** e.g. "5 hours", "Weekly", "Gemini models · weekly". */
  label: string;
  /** 0-100. */
  usedPercent: number;
  /** ISO time the window resets, when known. */
  resetsAt?: string;
}

export interface QuotaReport {
  windows: QuotaWindow[];
  /** Plan name, when the CLI reports it (e.g. "free"). */
  plan?: string;
  /** When the CLI last observed these numbers (Codex only learns them during a run). */
  observedAt?: string;
}

/** A read-only question whose answer must match a JSON schema (used by the lead agent). */
export interface AgentAskRequest {
  prompt: string;
  cwd: string;
  /** JSON Schema the answer must follow. */
  schema: object;
  model?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface AgentAskResult<T = unknown> {
  data: T;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

/**
 * How an agent CLI supports more than one account.
 * - "isolated": each account gets its own config directory through an environment
 *   variable, so several accounts can be signed in and used side by side.
 * - "single": the CLI keeps one sign-in for the whole OS user (e.g. in the system
 *   keychain); switching means signing out and in again.
 */
export type AccountSupport =
  | { mode: "isolated"; envVar: string; loginCommand: string[]; logoutCommand: string[] }
  | { mode: "single"; loginCommand: string[]; logoutCommand: string[] };

/**
 * Every coding agent plugs in through this interface.
 * Adding a new agent = one file implementing AgentAdapter.
 */
export interface AgentAdapter {
  /** Stable key used in config, e.g. "claude-code". */
  readonly key: string;
  readonly displayName: string;
  /** Executable name. */
  readonly command: string;
  readonly accounts: AccountSupport;
  /**
   * The command that opens the CLI's interactive session where the last headless run in
   * `cwd` left off, so a person can take over inside a task's worktree. Undefined if the
   * CLI has no session for that folder.
   */
  resume?(cwd: string, env?: Record<string, string>): Promise<string[] | undefined>;
  /** Is the CLI installed? */
  detect(): Promise<{ installed: boolean; version?: string; detail?: string }>;
  /** Models the signed-in account can use (env selects the account). */
  models(env?: Record<string, string>): Promise<ModelOption[]>;
  /** Is an account signed in for this environment? */
  authStatus(env?: Record<string, string>): Promise<AuthStatus>;
  /** Usage limits of the signed-in account, if the CLI exposes them. */
  quota?(env?: Record<string, string>): Promise<QuotaReport | undefined>;
  /** Run one headless turn. Output chunks are streamed through onOutput. */
  run(req: AgentRunRequest, onOutput: (chunk: string) => void): Promise<AgentRunResult>;
  /**
   * Ask a read-only question and get structured JSON back. Agents that implement this
   * can be the lead (they plan and review; workers only need `run`).
   */
  ask?<T = unknown>(req: AgentAskRequest): Promise<AgentAskResult<T>>;
}
