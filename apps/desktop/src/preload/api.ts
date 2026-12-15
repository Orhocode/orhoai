/** The typed bridge between the Electron main process and the UI. */
import type { StoredEvent } from "@orhoai/core/projection";

export type { StoredEvent };

export interface RunSummary {
  runId: string;
  goal: string;
  phase: "planning" | "approved" | "running" | "finished";
  createdAt: string;
  repo: string;
  sandbox: boolean;
  tasksDone: number;
  tasksTotal: number;
  failed: boolean;
  costUsd: number;
}

export interface WorkerInput {
  id: string;
  adapter: string;
  model?: string;
}

export interface ModelOption {
  id: string;
  label: string;
}

export interface NewRunInput {
  goal: string;
  /** Git repository to work in; omitted = a fresh sandbox repo. */
  repo?: string;
  lead: string;
  leadModel?: string;
  workers: WorkerInput[];
  review: boolean;
  concurrency: number;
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
  runConfig(runId: string): Promise<{ repo: string; sandbox: boolean; lead: string; workers: { id: string; adapter: string }[]; review: boolean }>;
  isBusy(runId: string): Promise<boolean>;
  createRun(input: NewRunInput): Promise<string>;
  sendMessage(runId: string, text: string): Promise<void>;
  approveRun(runId: string): Promise<void>;
  cancelRun(runId: string): Promise<void>;
  pickRepo(): Promise<{ path?: string; error?: string }>;
  openPath(path: string): Promise<void>;
  copyText(text: string): Promise<void>;
  /** Live events for every run. Returns an unsubscribe function. */
  onEvent(listener: (e: StoredEvent) => void): () => void;
  onBusy(listener: (runId: string, busy: boolean) => void): () => void;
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
