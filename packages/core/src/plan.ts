import type { AgentProfile, Plan, RunId, Task } from "@orhoai/shared";
import { validateTaskGraph } from "./scheduler.js";

/** A task as the lead agent writes it. */
export interface DraftTask {
  id: string;
  title: string;
  brief: string;
  scope: string[];
  acceptance: string[];
  dependsOn: string[];
  assignee: string;
  /** Files to deliver to the user instead of committing (videos, renders); globs. */
  outputs?: string[];
  /** A checking task that loops: problems found → a fix task for `fixer`, then check again. */
  loop?: { fixer: string; maxRounds: number } | null;
}

export interface DraftPlan {
  goal: string;
  tasks: DraftTask[];
}

const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;

/** JSON Schema of a draft plan (shared by the lead's structured output). */
export const draftPlanSchema = {
  type: "object",
  additionalProperties: false,
  required: ["goal", "tasks"],
  properties: {
    goal: { type: "string" },
    tasks: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "title", "brief", "scope", "acceptance", "dependsOn", "assignee", "outputs", "loop"],
        properties: {
          id: { type: "string", description: "kebab-case, unique, e.g. add-login-form" },
          title: { type: "string" },
          brief: { type: "string", description: "Complete instructions for the worker" },
          scope: { type: "array", items: { type: "string" }, description: "Files or globs the worker may change" },
          acceptance: {
            type: "array",
            items: { type: "string" },
            description: "Non-interactive shell commands that must exit 0 in the repo root",
          },
          dependsOn: { type: "array", items: { type: "string" } },
          assignee: { type: "string", description: "Worker id" },
          loop: {
            description:
              "Only for checking tasks (e.g. a critic): if it finds problems, OrhoAI adds a fix task for 'fixer' and checks again, up to maxRounds checks. Otherwise null.",
            anyOf: [
              { type: "null" },
              {
                type: "object",
                additionalProperties: false,
                required: ["fixer", "maxRounds"],
                properties: { fixer: { type: "string" }, maxRounds: { type: "integer", minimum: 1, maximum: 5 } },
              },
            ],
          },
          outputs: {
            type: "array",
            items: { type: "string" },
            description:
              "Globs of files this task produces that must NOT be committed (videos, renders, exports, large binaries); usually empty",
          },
        },
      },
    },
  },
} as const;

/**
 * Check a lead-written plan and turn it into runnable tasks (status "draft").
 * Returns every problem at once so the lead can fix them in one go.
 */
export function normalizePlan(
  draft: DraftPlan,
  opts: { runId: RunId; workers: AgentProfile[]; maxAttempts?: number },
): { plan?: Plan; errors: string[] } {
  const errors: string[] = [];
  const workerIds = new Set(opts.workers.map((w) => w.id));
  const seen = new Set<string>();
  if (!draft.tasks?.length) errors.push("The plan has no tasks.");
  for (const t of draft.tasks ?? []) {
    if (!ID.test(t.id)) errors.push(`Task id "${t.id}" must be kebab-case (a-z, 0-9, -), at most 48 characters.`);
    if (seen.has(t.id)) errors.push(`Task id "${t.id}" is used twice.`);
    seen.add(t.id);
    if (!workerIds.has(t.assignee)) {
      errors.push(
        `Task "${t.id}" is assigned to "${t.assignee}", which is not a worker. Workers: ${[...workerIds].join(", ")}.`,
      );
    }
    if (!t.brief?.trim()) errors.push(`Task "${t.id}" has an empty brief.`);
    if (t.loop && !workerIds.has(t.loop.fixer))
      errors.push(`Task "${t.id}" loops to fixer "${t.loop.fixer}", which is not a worker.`);
    if (t.loop && !(Number.isInteger(t.loop.maxRounds) && t.loop.maxRounds >= 1 && t.loop.maxRounds <= 5))
      errors.push(`Task "${t.id}" loop maxRounds must be 1-5.`);
    for (const o of t.outputs ?? [])
      if (!o.trim() || /^([a-zA-Z]:|[\\/])/.test(o.trim()) || o.split(/[\\/]/).includes(".."))
        errors.push(`Task "${t.id}" output "${o}" must be a path or glob inside the repository.`);
  }
  const tasks: Task[] = (draft.tasks ?? []).map((t) => ({
    id: t.id,
    runId: opts.runId,
    title: t.title.trim() || t.id,
    brief: t.brief.trim(),
    scope: t.scope ?? [],
    acceptance: (t.acceptance ?? []).map((c) => c.trim()).filter(Boolean),
    ...(t.outputs?.length ? { outputs: t.outputs.map((o) => o.trim()).filter(Boolean) } : {}),
    ...(t.loop ? { loop: { fixer: t.loop.fixer, maxRounds: t.loop.maxRounds } } : {}),
    dependsOn: t.dependsOn ?? [],
    assignee: t.assignee,
    status: "draft",
    attempts: 0,
    maxAttempts: opts.maxAttempts ?? 3,
  }));
  if (!errors.length) {
    try {
      validateTaskGraph(tasks);
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  return errors.length ? { errors } : { plan: { runId: opts.runId, goal: draft.goal.trim(), tasks }, errors };
}
