import type { StoredEvent } from "./event-store.js";

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  /** Agent turns that reported usage. */
  calls: number;
}

export interface AdapterUsage {
  adapter: string;
  last5h: UsageTotals;
  last24h: UsageTotals;
  last7d: UsageTotals;
  total: UsageTotals;
  /** Tokens per day for the last `days` days, oldest first (local dates, YYYY-MM-DD). */
  daily: { day: string; tokens: number; costUsd: number }[];
}

export interface RunUsageInput {
  /** Adapter key of the lead. */
  lead: string;
  /** Worker id -> adapter key. */
  workers: Record<string, string>;
  events: StoredEvent[];
}

const zero = (): UsageTotals => ({ inputTokens: 0, outputTokens: 0, costUsd: 0, calls: 0 });

function add(t: UsageTotals, inp: number, out: number, cost: number) {
  t.inputTokens += inp;
  t.outputTokens += out;
  t.costUsd += cost;
  t.calls += 1;
}

const dayKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Usage with nothing spent yet. */
export function emptyAdapterUsage(adapter: string, now = new Date(), days = 14): AdapterUsage {
  const daily: AdapterUsage["daily"] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    daily.push({ day: dayKey(d), tokens: 0, costUsd: 0 });
  }
  return { adapter, last5h: zero(), last24h: zero(), last7d: zero(), total: zero(), daily };
}

/**
 * What OrhoAI itself has spent through each agent CLI, from the runs' event logs.
 * This is OrhoAI's own share only: the same account may also be used outside OrhoAI.
 */
export function summarizeUsage(runs: RunUsageInput[], now = new Date(), days = 14): AdapterUsage[] {
  const by = new Map<string, AdapterUsage>();
  const get = (adapter: string) => {
    let u = by.get(adapter);
    if (!u) by.set(adapter, (u = emptyAdapterUsage(adapter, now, days)));
    return u;
  };
  const t = now.getTime();
  for (const run of runs) {
    for (const { event: e } of run.events) {
      if (e.type !== "agent.usage") continue;
      const adapter = e.agentId === "lead" ? run.lead : run.workers[e.agentId];
      if (!adapter) continue;
      const u = get(adapter);
      const cost = e.costUsd ?? 0;
      const at = new Date(e.at);
      const age = t - at.getTime();
      add(u.total, e.inputTokens, e.outputTokens, cost);
      if (age <= 7 * 864e5) add(u.last7d, e.inputTokens, e.outputTokens, cost);
      if (age <= 864e5) add(u.last24h, e.inputTokens, e.outputTokens, cost);
      if (age <= 5 * 36e5) add(u.last5h, e.inputTokens, e.outputTokens, cost);
      const d = u.daily.find((x) => x.day === dayKey(at));
      if (d) {
        d.tokens += e.inputTokens + e.outputTokens;
        d.costUsd += cost;
      }
    }
  }
  return [...by.values()];
}
