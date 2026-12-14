import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { AgentAdapter } from "@orhoai/adapters";

/** The CLI's own sign-in, the one you get when you run it in a terminal. */
export const DEFAULT_ACCOUNT = "default";

export interface AccountProfile {
  id: string;
  adapter: string;
  /** User-chosen name, e.g. "personal", "work", "free plan". */
  label: string;
  /** Default model for this account (plans differ in which models they allow). */
  model?: string;
  createdAt: string;
}

interface AccountsFile {
  accounts: AccountProfile[];
  /** Active account per adapter key; missing = DEFAULT_ACCOUNT. */
  active: Record<string, string>;
}

/**
 * Stores account profiles under ~/.orhoai (or $ORHOAI_HOME).
 * OrhoAI never sees passwords or tokens: each profile is just a config directory
 * that the agent CLI itself signs in to.
 */
export class AccountStore {
  readonly root: string;
  private file: string;

  constructor(root = process.env.ORHOAI_HOME ?? join(homedir(), ".orhoai")) {
    this.root = root;
    this.file = join(root, "accounts.json");
  }

  private read(): AccountsFile {
    if (!existsSync(this.file)) return { accounts: [], active: {} };
    return JSON.parse(readFileSync(this.file, "utf8")) as AccountsFile;
  }

  private write(data: AccountsFile) {
    mkdirSync(this.root, { recursive: true });
    writeFileSync(this.file, JSON.stringify(data, null, 2));
  }

  /** Config directory of a profile. */
  dir(profile: Pick<AccountProfile, "adapter" | "id">): string {
    return join(this.root, "accounts", profile.adapter, profile.id);
  }

  list(adapter?: string): AccountProfile[] {
    const all = this.read().accounts;
    return adapter ? all.filter((a) => a.adapter === adapter) : all;
  }

  get(id: string): AccountProfile | undefined {
    return this.read().accounts.find((a) => a.id === id);
  }

  add(adapter: AgentAdapter, label: string, model?: string): AccountProfile {
    if (adapter.accounts.mode !== "isolated") {
      throw new Error(
        `${adapter.displayName} keeps one sign-in per computer; switch accounts by signing out and in again.`,
      );
    }
    const data = this.read();
    const profile: AccountProfile = {
      id: randomUUID().slice(0, 8),
      adapter: adapter.key,
      label: label.trim() || "account",
      model: model?.trim() || undefined,
      createdAt: new Date().toISOString(),
    };
    mkdirSync(this.dir(profile), { recursive: true });
    data.accounts.push(profile);
    this.write(data);
    return profile;
  }

  update(id: string, patch: Partial<Pick<AccountProfile, "label" | "model">>): AccountProfile {
    const data = this.read();
    const p = data.accounts.find((a) => a.id === id);
    if (!p) throw new Error(`No account ${id}`);
    if (patch.label !== undefined) p.label = patch.label.trim() || p.label;
    if (patch.model !== undefined) p.model = patch.model.trim() || undefined;
    this.write(data);
    return p;
  }

  /** Remove a profile and its config directory (its saved sign-in goes with it). */
  remove(id: string): void {
    const data = this.read();
    const p = data.accounts.find((a) => a.id === id);
    if (!p) return;
    data.accounts = data.accounts.filter((a) => a.id !== id);
    if (data.active[p.adapter] === id) delete data.active[p.adapter];
    this.write(data);
    rmSync(this.dir(p), { recursive: true, force: true });
  }

  activeId(adapter: string): string {
    return this.read().active[adapter] ?? DEFAULT_ACCOUNT;
  }

  setActive(adapter: string, id: string): void {
    const data = this.read();
    if (id !== DEFAULT_ACCOUNT && !data.accounts.some((a) => a.id === id && a.adapter === adapter)) {
      throw new Error(`No ${adapter} account ${id}`);
    }
    if (id === DEFAULT_ACCOUNT) delete data.active[adapter];
    else data.active[adapter] = id;
    this.write(data);
  }

  /** Environment that makes the CLI use this account. Empty for the default account. */
  env(adapter: AgentAdapter, id = this.activeId(adapter.key)): Record<string, string> {
    if (id === DEFAULT_ACCOUNT || adapter.accounts.mode !== "isolated") return {};
    const p = this.get(id);
    if (!p) return {};
    return { [adapter.accounts.envVar]: this.dir(p) };
  }

  /** Model to use for this account when a task does not set one. */
  model(adapter: AgentAdapter, id = this.activeId(adapter.key)): string | undefined {
    return id === DEFAULT_ACCOUNT ? undefined : this.get(id)?.model;
  }
}
