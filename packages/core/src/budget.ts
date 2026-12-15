import type { StoredEvent } from "./event-store.js";

export interface Budget {
  usd?: number;
  tokens?: number;
}

export interface Spend {
  usd: number;
  tokens: number;
}

/** What a run has used so far, from its agent.usage events. */
export function runSpend(events: StoredEvent[]): Spend {
  let usd = 0;
  let tokens = 0;
  for (const { event: e } of events) {
    if (e.type !== "agent.usage") continue;
    usd += e.costUsd ?? 0;
    tokens += e.inputTokens + e.outputTokens;
  }
  return { usd, tokens };
}

/** Share of the budget used (0..∞), the larger of the two limits; 0 without a budget. */
export function budgetUsed(spend: Spend, budget?: Budget): number {
  if (!budget) return 0;
  return Math.max(budget.usd ? spend.usd / budget.usd : 0, budget.tokens ? spend.tokens / budget.tokens : 0);
}

export function describeSpend(spend: Spend, budget: Budget): string {
  const parts: string[] = [];
  if (budget.usd) parts.push(`$${spend.usd.toFixed(2)} of $${budget.usd.toFixed(2)}`);
  if (budget.tokens)
    parts.push(`${spend.tokens.toLocaleString("en-US")} of ${budget.tokens.toLocaleString("en-US")} tokens`);
  return parts.join(", ");
}
