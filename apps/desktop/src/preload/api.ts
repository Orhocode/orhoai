/** The typed bridge between the Electron main process and the UI. */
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
