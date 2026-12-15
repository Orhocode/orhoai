/** The typed bridge between the Electron main process and the UI. */
import type { StoredEvent } from "@orhoai/core/projection";
import type { ReviewComment } from "@orhoai/shared";

export type { StoredEvent };

import type { AgentLimits, NewRunInput, RunConfig, RunSummary, TeamConfig, TeamWorker } from "@orhoai/core";

export type { AgentLimits, NewRunInput, RunConfig, RunSummary, TeamConfig, TeamWorker };

export interface TeamForRepo {
  team: TeamConfig;
  /** "project" = loaded from the repo's orhoai.config.json, "last" = the last used team. */
  source: "project" | "last";
  leadCapable: string[];
  error?: string;
}

export interface ModelOption {
  id: string;
  label: string;
}

export interface AccountView {
  id: string;
  label: string;
  model?: string;
  /** True for the CLI's own sign-in (no OrhoAI profile). */
  isDefault: boolean;
}

export interface AgentView {
  key: string;
  displayName: string;
  installed: boolean;
  version?: string;
  /** "isolated": many accounts side by side. "single": one sign-in per computer. */
  accountMode: "isolated" | "single";
  activeAccountId: string;
  accounts: AccountView[];
}

export interface AuthStatusView {
  loggedIn: boolean;
  detail?: string;
}

export interface OrhoApi {
  /** Models the agent's active account can use. */
  listModels(agent: string): Promise<ModelOption[]>;
  // Runs
  listRuns(): Promise<RunSummary[]>;
  runEvents(runId: string): Promise<StoredEvent[]>;
  runConfig(runId: string): Promise<RunConfig>;
  /** The team a new run in this repo starts with (sandbox when repo is omitted). */
  teamFor(repo?: string): Promise<TeamForRepo>;
  /** Write orhoai.config.json to the repo after the user confirms. */
  saveProjectTeam(
    repo: string,
    team: Partial<TeamConfig>,
  ): Promise<{ file?: string; error?: string; cancelled?: boolean }>;
  isBusy(runId: string): Promise<boolean>;
  createRun(input: NewRunInput): Promise<string>;
  sendMessage(runId: string, text: string): Promise<void>;
  approveRun(runId: string): Promise<void>;
  /** Project memory: private notes (editable) and notes committed in the repo's .orhoai/memory.md. */
  getMemory(repo: string): Promise<{ notes: string; shared: string }>;
  setMemory(repo: string, text: string): Promise<void>;
  /** Approve or reject a risky change that waits for the user. */
  resolveApproval(runId: string, id: string, approved: boolean, note?: string): Promise<{ error?: string }>;
  /** The main process asks to show a run (e.g. after a notification click). */
  onOpenRun(listener: (runId: string) => void): () => void;
  /** A shell in a task's worktree (or the repo); `resume` starts the task agent's session there. */
  openTerminal(o: {
    runId: string;
    taskId?: string;
    resume?: boolean;
    cols?: number;
    rows?: number;
  }): Promise<{ id?: string; cwd?: string; worktree?: boolean; error?: string }>;
  writeTerminal(id: string, data: string): void;
  resizeTerminal(id: string, cols: number, rows: number): void;
  killTerminal(id: string): void;
  onTerminalData(listener: (id: string, data: string) => void): () => void;
  onTerminalExit(listener: (id: string, code: number) => void): () => void;
  /** Where the result would go: the repo's branch, uncommitted edits, remote, gh. */
  applyStatus(runId: string): Promise<
    | {
        branch?: string;
        dirty: string[];
        ahead: number;
        remote?: string;
        gh: boolean;
        integration: string;
        /** Commits the run added; 0 = no code changes, nothing to merge. */
        changes: number;
        error?: undefined;
      }
    | { error: string }
  >;
  /** Merge the result into the checked-out branch, or push it and open a PR (asks first). */
  applyResult(
    runId: string,
    kind: "merge" | "pr",
  ): Promise<{ commit?: string; url?: string; branch?: string; cancelled?: boolean; error?: string }>;
  /** Approved but nothing is working on it: the app quit mid-run. */
  isInterrupted(runId: string): Promise<boolean>;
  /** Continue an interrupted run where it stopped. */
  resumeRun(runId: string): Promise<{ error?: string }>;
  /** Replace the proposed plan with the user's edit; returns validation problems (nothing saved then). */
  editPlan(
    runId: string,
    draft: {
      goal: string;
      tasks: {
        id: string;
        title: string;
        brief: string;
        scope: string[];
        acceptance: string[];
        dependsOn: string[];
        assignee: string;
        outputs?: string[];
        loop?: { fixer: string; maxRounds: number } | null;
      }[];
    },
  ): Promise<{ errors: string[] }>;
  /** A task's committed changes as a unified diff ("" if none). */
  taskDiff(runId: string, taskId: string): Promise<string>;
  /** Send a finished task back to its worker with review comments. */
  reviseTask(runId: string, taskId: string, comments: ReviewComment[]): Promise<{ error?: string }>;
  cancelRun(runId: string): Promise<void>;
  pickRepo(): Promise<{ path?: string; error?: string }>;
  openPath(path: string): Promise<void>;
  copyText(text: string): Promise<void>;
  /** Live events for every run. Returns an unsubscribe function. */
  onEvent(listener: (e: StoredEvent) => void): () => void;
  onBusy(listener: (runId: string, busy: boolean) => void): () => void;
  /** OrhoAI's own usage per agent CLI, plus each CLI's limits for its active account. */
  limits(): Promise<AgentLimits[]>;
  // Agents and accounts
  listAgents(): Promise<AgentView[]>;
  authStatus(agent: string, accountId: string): Promise<AuthStatusView>;
  addAccount(agent: string, label: string, model?: string): Promise<AccountView>;
  updateAccount(accountId: string, patch: { label?: string; model?: string }): Promise<void>;
  /** Asks the user to confirm in a native dialog; resolves false if they cancel. */
  removeAccount(accountId: string): Promise<boolean>;
  setActiveAccount(agent: string, accountId: string): Promise<void>;
  /** Opens a terminal running the CLI's own sign-in for that account. */
  signIn(agent: string, accountId: string): Promise<void>;
  /** Single-account CLIs: opens a terminal that signs out, then signs in again. */
  switchSignIn(agent: string): Promise<void>;
}
