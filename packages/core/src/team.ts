import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface TeamWorker {
  /** kebab-case name the lead assigns tasks to, e.g. "builder". */
  id: string;
  /** Adapter key, e.g. "codex". */
  adapter: string;
  model?: string;
  /**
   * "all": the worker may run any command without asking (renders, generators, media
   * tools). Default: only edits and the task's own check commands.
   */
  commands?: "checks" | "all";
}

/** Who works on a run and how. Stored per project in `orhoai.config.json`. */
export interface TeamConfig {
  lead: string;
  leadModel?: string;
  /**
   * Model for the lead's routine calls: reviewing changes, deciding hand-overs and updating
   * the project memory. Planning keeps `leadModel`. A cheaper model here cuts most of the
   * lead's cost. Omit to use `leadModel`.
   */
  reviewModel?: string;
  workers: TeamWorker[];
  /** Tasks running at once. */
  concurrency: number;
  /** The lead reviews every change before it counts as done. */
  review: boolean;
  /** Checks every task must pass in addition to its own, e.g. ["npm run lint"]. */
  gates: string[];
  /** Attempts per task before it fails. */
  maxAttempts: number;
  /** Minutes one agent attempt may take before it is stopped (default 20). */
  taskTimeoutMinutes?: number;
  /**
   * Stop starting new work once the run has cost this much (USD, as the agent CLIs report
   * it; on a subscription this is an estimate). Running tasks are allowed to finish.
   */
  budgetUsd?: number;
  /** Same, counted in tokens (input + output), for CLIs that report no cost. */
  budgetTokens?: number;
  /**
   * Commands run in every new task worktree before the agent starts, e.g.
   * ["npm ci --prefer-offline"]. Installed dependencies (node_modules, Python venvs) are
   * linked and Dart/Flutter packages resolved automatically; use this for anything else.
   */
  setup?: string[];
  /**
   * Folders of the user's checkout that every task works in directly (linked into its
   * worktree), e.g. [".tmp/filmler"] for a film workspace kept out of git. Work there is
   * never committed and carries over from task to task and run to run. Must be ignored by git.
   */
  shared?: string[];
  /**
   * Start the work as soon as the lead has a valid plan, without waiting for Approve. The
   * lead then plans with reasonable assumptions instead of asking questions. Budgets and
   * approvals for risky changes still apply.
   */
  autoStart?: boolean;
  /**
   * Ask the user before accepting risky changes: new dependencies, deleted files, CI or
   * Docker config, files that usually hold secrets. Default true.
   */
  approvals?: boolean;
}

export const DEFAULT_TEAM: TeamConfig = {
  lead: "claude-code",
  workers: [
    { id: "builder", adapter: "claude-code" },
    { id: "tester", adapter: "antigravity" },
  ],
  concurrency: 3,
  review: true,
  gates: [],
  maxAttempts: 3,
};

export const PROJECT_CONFIG = "orhoai.config.json";

/**
 * Check a team and fill in defaults. Returns the cleaned team, or every problem at once.
 * `adapters` are the agent keys that exist; `leadCapable` those that can lead.
 */
export function normalizeTeam(
  input: Partial<TeamConfig>,
  opts: { adapters: string[]; leadCapable: string[] },
): { team?: TeamConfig; errors: string[] } {
  const errors: string[] = [];
  const t: TeamConfig = {
    lead: input.lead ?? DEFAULT_TEAM.lead,
    leadModel: input.leadModel?.trim() || undefined,
    reviewModel: input.reviewModel?.trim() || undefined,
    workers: (input.workers ?? DEFAULT_TEAM.workers).map((w) => ({
      id: String(w.id ?? "")
        .trim()
        .toLowerCase(),
      adapter: String(w.adapter ?? ""),
      model: w.model?.trim() || undefined,
      ...(w.commands === "all" ? { commands: "all" as const } : {}),
    })),
    concurrency: input.concurrency ?? DEFAULT_TEAM.concurrency,
    review: input.review ?? DEFAULT_TEAM.review,
    gates: (input.gates ?? []).map((g) => String(g).trim()).filter(Boolean),
    maxAttempts: input.maxAttempts ?? DEFAULT_TEAM.maxAttempts,
    taskTimeoutMinutes: input.taskTimeoutMinutes || undefined,
    budgetUsd: input.budgetUsd || undefined,
    budgetTokens: input.budgetTokens || undefined,
    approvals: input.approvals ?? true,
    autoStart: input.autoStart || undefined,
    setup: (input.setup ?? []).map((c) => String(c).trim()).filter(Boolean),
    shared: (input.shared ?? []).map((c) => String(c).trim().replace(/\\/g, "/").replace(/\/+$/, "")).filter(Boolean),
  };
  if (!opts.leadCapable.includes(t.lead))
    errors.push(`"${t.lead}" cannot be the lead. Use one of: ${opts.leadCapable.join(", ")}.`);
  if (!t.workers.length) errors.push("The team needs at least one worker.");
  const seen = new Set<string>();
  for (const w of t.workers) {
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(w.id)) errors.push(`Worker name "${w.id}" must be kebab-case (a-z, 0-9, -).`);
    if (seen.has(w.id)) errors.push(`Worker name "${w.id}" is used twice.`);
    seen.add(w.id);
    if (!opts.adapters.includes(w.adapter)) errors.push(`Worker "${w.id}" uses unknown agent "${w.adapter}".`);
  }
  for (const s of t.shared ?? [])
    if (/^([a-zA-Z]:|\/)/.test(s) || s.split("/").includes(".."))
      errors.push(`Shared folder "${s}" must be a path inside the repository.`);
  if (!Number.isInteger(t.concurrency) || t.concurrency < 1 || t.concurrency > 16)
    errors.push("concurrency must be between 1 and 16.");
  if (!Number.isInteger(t.maxAttempts) || t.maxAttempts < 1 || t.maxAttempts > 10)
    errors.push("maxAttempts must be between 1 and 10.");
  if (
    t.taskTimeoutMinutes !== undefined &&
    !(Number.isInteger(t.taskTimeoutMinutes) && t.taskTimeoutMinutes >= 1 && t.taskTimeoutMinutes <= 600)
  )
    errors.push("taskTimeoutMinutes must be a whole number between 1 and 600.");
  if (t.budgetUsd !== undefined && !(typeof t.budgetUsd === "number" && t.budgetUsd > 0))
    errors.push("budgetUsd must be a positive number.");
  if (t.budgetTokens !== undefined && !(Number.isInteger(t.budgetTokens) && t.budgetTokens > 0))
    errors.push("budgetTokens must be a positive whole number.");
  return errors.length ? { errors } : { team: t, errors };
}

/**
 * Read `orhoai.config.json` from a repository. JSON on purpose: reading a config must never
 * execute code from the repository.
 */
export function readProjectConfig(repo: string): Partial<TeamConfig> | undefined {
  const file = join(repo, PROJECT_CONFIG);
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Partial<TeamConfig>;
  } catch (e) {
    throw new Error(`${PROJECT_CONFIG} is not valid JSON: ${(e as Error).message}`);
  }
}

export function writeProjectConfig(repo: string, team: TeamConfig): string {
  const file = join(repo, PROJECT_CONFIG);
  const { leadModel, reviewModel, budgetUsd, budgetTokens, ...rest } = team;
  const out = {
    $schema: "https://raw.githubusercontent.com/Orhocode/orhoai/main/docs/orhoai.config.schema.json",
    ...rest,
    ...(budgetUsd ? { budgetUsd } : {}),
    ...(budgetTokens ? { budgetTokens } : {}),
    ...(leadModel ? { leadModel } : {}),
    ...(reviewModel ? { reviewModel } : {}),
  };
  writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
  return file;
}
