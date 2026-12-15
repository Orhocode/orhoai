import type { AgentProfile, Task } from "@orhoai/shared";

/** The lead's answer when a task failed all its attempts. */
export interface ReassignDecision {
  /** A worker id from the candidates, or "none" to let the task fail. */
  assignee: string;
  /** Why, and anything the new worker should do differently. */
  note: string;
}

export const reassignSchema = {
  type: "object",
  additionalProperties: false,
  required: ["assignee", "note"],
  properties: {
    assignee: { type: "string" },
    note: { type: "string" },
  },
} as const;

/** Workers that may take over: can edit files and have not failed this task yet. */
export function reassignCandidates(workers: AgentProfile[], tried: string[]): AgentProfile[] {
  return workers.filter((w) => w.permission !== "read-only" && !tried.includes(w.id));
}

/**
 * Without a lead to ask: prefer a worker on a different agent CLI than the ones that
 * failed (a different model is the most likely to get past the same wall).
 */
export function pickFallback(workers: AgentProfile[], tried: string[]): AgentProfile | undefined {
  const candidates = reassignCandidates(workers, tried);
  const failedAdapters = new Set(workers.filter((w) => tried.includes(w.id)).map((w) => w.adapter));
  return candidates.find((w) => !failedAdapters.has(w.adapter)) ?? candidates[0];
}

export function buildReassignPrompt(task: Task, failure: string, tried: string[], candidates: AgentProfile[]): string {
  return [
    `You are the lead agent of OrhoAI. A task failed all its attempts and you decide whether another worker should take it over.`,
    `## Task: ${task.title} (${task.id})`,
    task.brief,
    `## Workers that already failed it\n${tried.map((t) => `- ${t}`).join("\n")}`,
    `## Last failure\n${failure.slice(-6000)}`,
    `## Workers that could take it over\n${candidates
      .map((w) => `- \`${w.id}\`: ${w.displayName} (agent: ${w.adapter}${w.model ? `, model ${w.model}` : ""})`)
      .join("\n")}`,
    `## Decide
- If another worker is likely to succeed (e.g. the failure looks like the agent's own limits, not an impossible or wrong task), set "assignee" to its id and put in "note" what it should do differently.
- If the task itself is the problem (contradictory brief, a check that can never pass, missing access), set "assignee" to "none" and explain in "note".`,
  ].join("\n\n");
}
