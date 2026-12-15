import type { AgentProfile } from "@orhoai/shared";
import type { RunState } from "./projection.js";
import { draftPlanSchema } from "./plan.js";
import { memorySection } from "./memory.js";

/** What the lead may do to a running run when the user writes to it. */
export type SteerAction =
  | { type: "cancel_task"; taskId: string; reason: string }
  | { type: "update_task"; taskId: string; brief: string }
  | {
      type: "add_task";
      task: {
        id: string;
        title: string;
        brief: string;
        scope: string[];
        acceptance: string[];
        dependsOn: string[];
        assignee: string;
      };
    };

export interface SteerTurn {
  reply: string;
  actions: SteerAction[];
}

const taskSchema = (draftPlanSchema.properties.tasks as { items: object }).items;

export const steerSchema = {
  type: "object",
  additionalProperties: false,
  required: ["reply", "actions"],
  properties: {
    reply: { type: "string" },
    actions: {
      type: "array",
      items: {
        anyOf: [
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "taskId", "reason"],
            properties: {
              type: { const: "cancel_task" },
              taskId: { type: "string" },
              reason: { type: "string" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "taskId", "brief"],
            properties: {
              type: { const: "update_task" },
              taskId: { type: "string" },
              brief: { type: "string" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "task"],
            properties: { type: { const: "add_task" }, task: taskSchema },
          },
        ],
      },
    },
  },
} as const;

/** The lead's prompt when the user writes while the workers are running. */
export function buildSteerPrompt(s: RunState, workers: AgentProfile[], message: string, memory?: string): string {
  const tasks = Object.values(s.tasks)
    .map(
      (t) =>
        `- \`${t.id}\` [${t.status}] → ${t.assignee ?? "?"}${t.dependsOn.length ? ` (after ${t.dependsOn.join(", ")})` : ""}: ${t.title}\n  ${t.brief.split("\n")[0]!.slice(0, 200)}`,
    )
    .join("\n");
  const parts = [
    `You are the lead agent of OrhoAI. The user approved a plan and the workers are carrying it out right now. The user just wrote to you. Answer, and change the running work only if the user asks for it.`,
    `## Goal\n${s.goal ?? ""}`,
    `## Tasks (live)\n${tasks}`,
    `## Workers\n${workers.map((w) => `- \`${w.id}\`: ${w.displayName} (agent: ${w.adapter})`).join("\n")}`,
    `## Recent progress\n${s.decisions
      .slice(-12)
      .map((d) => `- ${d.message.split("\n")[0]}`)
      .join("\n")}`,
  ];
  const mem = memorySection(memory);
  if (mem) parts.push(mem);
  parts.push(
    `## Conversation so far\n${s.messages
      .slice(-10)
      .map((m) => `**${m.role === "user" ? "User" : "Lead"}:** ${m.text}`)
      .join("\n\n")}`,
    `## The user now says\n${message}`,
    `## What you can do (in "actions")
- \`cancel_task\`: stop a task that is waiting or running (tasks that depend on it stop too).
- \`update_task\`: replace the instructions ("brief") of a task that has NOT started yet ([queued], no attempts). Give the complete new brief.
- \`add_task\`: add a new task, same fields as in a plan. It may depend on existing tasks that are not failed or cancelled; it starts when they are done.
- Done or running tasks cannot be changed; to change finished work, add a task that builds on it.
- Leave "actions" empty when the user only asks a question. Reply in the user's language and say what you changed.`,
  );
  return parts.join("\n\n");
}
