import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { QuotaReport, QuotaWindow } from "./types.js";

/** "300" minutes -> "5 hours", 10080 -> "Weekly", 43200 -> "Monthly". */
export function windowLabel(minutes: number): string {
  if (minutes === 10080) return "Weekly";
  if (minutes >= 40000 && minutes <= 45000) return "Monthly";
  if (minutes % 1440 === 0) return `${minutes / 1440} days`;
  if (minutes % 60 === 0) return `${minutes / 60} hours`;
  return `${minutes} min`;
}

/**
 * Parses `agy usage`, a tab-separated table:
 * "<model group>\t<Five Hour|Weekly> Limit Remaining\t93%\t<reset ISO time>".
 */
export function parseAgyUsage(out: string): QuotaReport | undefined {
  const windows: QuotaWindow[] = [];
  for (const line of out.split(/\r?\n/)) {
    const cols = line.split("\t").map((c) => c.trim());
    if (cols.length < 3) continue;
    const m = /^(\d+(?:\.\d+)?)%$/.exec(cols[2]!);
    if (!m || !/Remaining/i.test(cols[1]!)) continue;
    const period = cols[1]!.replace(/\s*Limit Remaining/i, "").replace(/Five Hour/i, "5 hours");
    windows.push({
      label: `${cols[0]} · ${period}`,
      usedPercent: Math.max(0, Math.min(100, 100 - Number(m[1]))),
      resetsAt: cols[3] || undefined,
    });
  }
  return windows.length ? { windows } : undefined;
}

interface CodexWindow {
  used_percent?: number;
  window_minutes?: number;
  resets_at?: number;
}

/** Turns one Codex `rate_limits` object into a report. */
export function parseCodexRateLimits(rl: Record<string, unknown>, observedAt?: string): QuotaReport | undefined {
  const windows: QuotaWindow[] = [];
  for (const key of ["primary", "secondary"]) {
    const w = rl[key] as CodexWindow | null | undefined;
    if (!w || typeof w.used_percent !== "number") continue;
    windows.push({
      label: w.window_minutes ? windowLabel(w.window_minutes) : key,
      usedPercent: w.used_percent,
      resetsAt: w.resets_at ? new Date(w.resets_at * 1000).toISOString() : undefined,
    });
  }
  if (!windows.length) return undefined;
  return { windows, plan: typeof rl.plan_type === "string" ? rl.plan_type : undefined, observedAt };
}

function findRateLimits(v: unknown): Record<string, unknown> | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (o.rate_limits && typeof o.rate_limits === "object") return o.rate_limits as Record<string, unknown>;
  for (const child of Object.values(o)) {
    const found = findRateLimits(child);
    if (found) return found;
  }
  return undefined;
}

/** Newest file under dir (session logs live in sessions/YYYY/MM/DD/*.jsonl). */
function newestJsonl(dir: string, depth = 4): string | undefined {
  if (!existsSync(dir)) return undefined;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => b.name.localeCompare(a.name));
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory() && depth > 0) {
      const f = newestJsonl(p, depth - 1);
      if (f) return f;
    } else if (e.isFile() && e.name.endsWith(".jsonl")) {
      // Names start with the timestamp, so the first one in reverse order is the newest.
      return p;
    }
  }
  return undefined;
}

/**
 * Codex has no quota command, but every session log records the account's
 * rate limits as the server reported them. Read the newest one.
 */
export function readCodexQuota(home: string): QuotaReport | undefined {
  const file = newestJsonl(join(home, "sessions"));
  if (!file) return undefined;
  const lines = readFileSync(file, "utf8").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]!.includes('"rate_limits"')) continue;
    try {
      const rl = findRateLimits(JSON.parse(lines[i]!));
      if (rl) return parseCodexRateLimits(rl, statSync(file).mtime.toISOString());
    } catch {
      // A partly written last line; try the one before.
    }
  }
  return undefined;
}

/** "five_hour" -> "5 hours", "seven_day" -> "Weekly", "seven_day_opus" -> "Weekly · opus". */
export function claudeWindowLabel(key: string): string {
  const m = /^(five_hour|seven_day)(?:_(.+))?$/.exec(key);
  if (!m) return key.replace(/_/g, " ");
  const base = m[1] === "five_hour" ? "5 hours" : "Weekly";
  return m[2] ? `${base} · ${m[2].replace(/_/g, " ")}` : base;
}

/**
 * Claude Code prints a `rate_limit_event` while it works, with the account's usage of each
 * limit window (0..1). Turns its `rate_limit_info` into a report.
 */
export function parseClaudeRateLimit(info: unknown, observedAt?: string): QuotaReport | undefined {
  const i = (info ?? {}) as {
    unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number }>;
    rateLimitType?: string;
    resetsAt?: number;
    status?: string;
  };
  const windows: QuotaWindow[] = [];
  for (const [key, w] of Object.entries(i.unifiedWindows ?? {})) {
    if (typeof w?.utilization !== "number") continue;
    windows.push({
      label: claudeWindowLabel(key),
      usedPercent: Math.round(w.utilization * 1000) / 10,
      resetsAt: w.resetsAt ? new Date(w.resetsAt * 1000).toISOString() : undefined,
    });
  }
  // Older CLIs send only the window that applies, and whether it is used up.
  if (!windows.length && i.rateLimitType) {
    windows.push({
      label: claudeWindowLabel(i.rateLimitType),
      usedPercent: i.status === "rejected" ? 100 : 0,
      resetsAt: i.resetsAt ? new Date(i.resetsAt * 1000).toISOString() : undefined,
    });
  }
  return windows.length ? { windows, observedAt } : undefined;
}

/**
 * Where OrhoAI keeps the last Claude quota it saw for one Claude config directory
 * (one account). Kept in OrhoAI's own folder, never in the Claude config.
 */
export function claudeQuotaFile(
  configDir: string | undefined,
  home = process.env.ORHOAI_HOME ?? join(homedir(), ".orhoai"),
): string {
  const dir = configDir ?? join(homedir(), ".claude");
  const id = createHash("sha1").update(dir.toLowerCase()).digest("hex").slice(0, 12);
  return join(home, "quota", `claude-${id}.json`);
}

export function saveClaudeQuota(configDir: string | undefined, report: QuotaReport): void {
  try {
    const f = claudeQuotaFile(configDir);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, JSON.stringify(report));
  } catch {
    // Quota display is best effort.
  }
}

export function readClaudeQuota(configDir: string | undefined): QuotaReport | undefined {
  try {
    const f = claudeQuotaFile(configDir);
    return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as QuotaReport) : undefined;
  } catch {
    return undefined;
  }
}
