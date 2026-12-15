import type { AgentAdapter, QuotaReport } from "@orhoai/adapters";
import { DEFAULT_ACCOUNT, type AccountStore } from "./accounts.js";

/** Phrases agent CLIs print when an account has used up its quota. */
const LIMIT_PATTERNS = [
  /rate[ _-]?limit/i,
  /usage limit/i,
  /quota (exceeded|exhausted|reached)/i,
  /limit (reached|exceeded)/i,
  /hit your (usage )?limit/i,
  /out of (credits|quota)/i,
  /resource[_ ]exhausted/i,
  /\b429\b/,
  /too many requests/i,
];

/** Does this CLI output say the account ran out of quota? Looks at the tail only. */
export function isLimitError(output: string): boolean {
  const tail = output.slice(-4000);
  return LIMIT_PATTERNS.some((p) => p.test(tail));
}

/** True if any window of the report is used up. */
export function quotaExhausted(q: QuotaReport | undefined, threshold = 100): boolean {
  return !!q?.windows.some((w) => w.usedPercent >= threshold);
}

/**
 * Picks another signed-in account of the same agent when the active one is out of quota.
 * Only agents with isolated accounts can switch on their own; single-account CLIs
 * (one sign-in per computer) need the user to sign in again.
 */
export class AccountFailover {
  constructor(private accounts: AccountStore) {}

  candidates(adapter: AgentAdapter): string[] {
    if (adapter.accounts.mode !== "isolated") return [];
    return [DEFAULT_ACCOUNT, ...this.accounts.list(adapter.key).map((a) => a.id)];
  }

  label(id: string): string {
    return id === DEFAULT_ACCOUNT ? "default" : (this.accounts.get(id)?.label ?? id);
  }

  /**
   * Make the next usable account active and return its id, or undefined if none is left.
   * `tried` holds accounts already known to be out of quota in this run.
   */
  async switchFrom(adapter: AgentAdapter, tried: Set<string>): Promise<string | undefined> {
    tried.add(this.accounts.activeId(adapter.key));
    for (const id of this.candidates(adapter)) {
      if (tried.has(id)) continue;
      let q: QuotaReport | undefined;
      try {
        q = await adapter.quota?.(this.accounts.env(adapter, id));
      } catch {
        q = undefined;
      }
      if (quotaExhausted(q)) {
        tried.add(id);
        continue;
      }
      this.accounts.setActive(adapter.key, id);
      return id;
    }
    return undefined;
  }
}
