import { memorySection } from "./memory.js";
import type { AccountStore } from "./accounts.js";
import { withAccountFailover } from "./failover.js";
import type { AgentAdapter } from "@orhoai/adapters";
import type { AgentProfile, Plan, RunId } from "@orhoai/shared";
import type { EventStore } from "./event-store.js";
import { draftPlanSchema, normalizePlan, type DraftPlan } from "./plan.js";
import { projectRun } from "./projection.js";

/** What the lead returns on every planning turn. */
export interface LeadTurn {
  /** Message to the user: questions, explanation of the plan, or both. */
  reply: string;
  /** A complete plan once the goal is clear enough; null while still asking. */
  plan: DraftPlan | null;
}

export const leadTurnSchema = {
  type: "object",
  additionalProperties: false,
  required: ["reply", "plan"],
  properties: {
    reply: { type: "string" },
    plan: { anyOf: [{ type: "null" }, draftPlanSchema] },
  },
} as const;

export interface PlanningOptions {
  runId: RunId;
  store: EventStore;
  /** The user's repository; the lead reads it (read-only) to plan. */
  repo: string;
  /** With `accounts`, the lead uses the agent's active account and switches on usage limits. */
  lead: { adapter: AgentAdapter; model?: string; env?: Record<string, string>; accounts?: AccountStore };
  workers: AgentProfile[];
  /** What OrhoAI remembers about this project (Markdown notes). */
  memory?: string;
  /** Folders every task works in directly (git-ignored), e.g. a film workspace. */
  shared?: string[];
  /** The work starts as soon as there is a plan: plan with assumptions instead of asking. */
  autoStart?: boolean;
  maxAttempts?: number;
  timeoutMs?: number;
  now?: () => string;
}

/** Where acceptance commands run, so the lead writes checks that work there. */
export function shellNote(platform = process.platform): string {
  return platform === "win32"
    ? "Windows (cmd.exe: no test, grep, ls, cat or [ ]; use npm scripts, node -e or PowerShell commands)"
    : `${platform === "darwin" ? "macOS" : "Linux"} (sh)`;
}

export function buildLeadPrompt(
  o: { workers: AgentProfile[]; adapters?: string[]; memory?: string; shared?: string[]; autoStart?: boolean },
  messages: { role: string; text: string }[],
  current?: Plan,
  fix?: string[],
): string {
  const workers = o.workers
    .map(
      (w) =>
        `- \`${w.id}\`: ${w.displayName} (agent: ${w.adapter}${w.model ? `, model ${w.model}` : ""}, ${w.permission})`,
    )
    .join("\n");
  const parts = [
    `You are the lead agent of OrhoAI. You plan software work with the user, then worker agents carry it out in separate git worktrees while you supervise.`,
    `## How to plan
- You can read the repository in the current directory (read-only). Look at its structure, package scripts and tests before planning.
- You never do the work yourself and cannot write files: OrhoAI's workers do everything, each in its own git worktree, after the user approves your plan. Do not start sub-agents, skills or workflows, and do not ask the user for write permission.
- This also holds for creative or multi-step work (videos, documents, research, design): turn it into worker tasks. Project instructions and skills (CLAUDE.md, AGENTS.md, skills) describe how the work must be done: write those requirements into the briefs.
- If the goal is unclear or a decision belongs to the user, ask short, concrete questions in "reply" and set "plan" to null. If the user asked you only to explain an approach first, explain it in "reply" (plan null is fine).
- As soon as the user approves or says to start ("onay", "başla", "go ahead", "approved"), set "plan": the work starts only when there is a plan and the user presses Approve.
- When the goal is clear, set "plan" and summarise it in "reply". The user approves or asks for changes.
- Split the work into small tasks a single agent can finish. Prefer independent tasks so workers run in parallel, but a task that tests, imports or builds on another task's code MUST list that task in dependsOn: it starts from that task's result. (Tests written in parallel with the code they test would have nothing to run against.)
- Every task needs a complete "brief" (the worker sees only the brief), a "scope" of files or globs, and "acceptance": non-interactive shell commands that exit 0 when the task is done, run from the repository root (use the project's real test, lint or build commands; never commands that wait for input or start servers).
- Acceptance commands run with the system shell on ${shellNote()}. Write checks that work there; for file checks prefer Node, e.g. \`node -e "process.exit(require('fs').statSync('path').size>0?0:1)"\`.
- If a task produces files the user wants but that must not be committed (videos, renders, exported images or audio, large binaries), put globs for them in "outputs" (e.g. "renders/intro.mp4" or "out/**/*.mp4"). OrhoAI copies them into the user's folder and leaves them out of the commit. Otherwise "outputs" is empty.
- A checking task (a critic that inspects a draft, a QA pass) can loop: set "loop" to {"fixer": <worker who fixes>, "maxRounds": n}. If the check reports problems, OrhoAI adds a fix task for that worker and runs the check again, at most n checks; tasks that depend on the check wait for the last round. The check's brief must say where it writes its findings. Otherwise "loop" is null.
- Assign each task to the worker best suited for it. Task ids are kebab-case.
- Reply in the user's language.`,
    `## Workers\n${workers}`,
  ];
  if (o.shared?.length)
    parts.push(
      `## Shared folders\nEvery task works directly in these folders of the user's checkout (git-ignored, never committed, kept between tasks and runs): ${o.shared.map((s) => `\`${s}\``).join(", ")}. Plan work that belongs there (drafts, media workspaces, notes) in these folders; acceptance commands can check files there. Tasks that only change files there are fine.`,
    );
  if (o.autoStart)
    parts.push(
      `## The work starts automatically\nThe user turned on automatic start: as soon as you return a valid plan, the workers begin, without waiting for approval. So always return a plan in this answer. Do not ask questions; make reasonable assumptions and list them briefly in "reply". Only if the goal truly cannot be planned (it is empty or contradictory), set "plan" to null and say why. If the user explicitly asked you to explain first and not start, explain and set "plan" to null.`,
    );
  const mem = memorySection(o.memory);
  if (mem) parts.push(mem);
  if (current)
    parts.push(
      `## Current plan (revise it if the user asks for changes)\n\`\`\`json\n${JSON.stringify({ goal: current.goal, tasks: current.tasks.map(({ id, title, brief, scope, acceptance, dependsOn, assignee }) => ({ id, title, brief, scope, acceptance, dependsOn, assignee })) }, null, 2)}\n\`\`\``,
    );
  parts.push(
    `## Conversation\n${messages.map((m) => `**${m.role === "user" ? "User" : "Lead"}:** ${m.text}`).join("\n\n")}`,
  );
  if (fix?.length)
    parts.push(
      `## Your last plan was invalid. Fix these problems and answer again:\n${fix.map((e) => `- ${e}`).join("\n")}`,
    );
  return parts.join("\n\n");
}

export interface PlanningResult {
  reply: string;
  plan?: Plan;
  /** Problems with the lead's plan that remained after one repair attempt. */
  errors: string[];
}

/**
 * The planning conversation. Each user message is one lead turn: the lead reads the
 * repo and the whole conversation, then answers with questions or a plan. Everything
 * is written to the event log (chat.message, plan.proposed), so the UI can render the
 * chat and the conversation survives restarts. Nothing runs until the plan is approved.
 */
export class PlanningSession {
  constructor(private o: PlanningOptions) {
    if (!o.lead.adapter.ask)
      throw new Error(`${o.lead.adapter.displayName} cannot be the lead (no structured answers).`);
  }

  private now() {
    return this.o.now?.() ?? new Date().toISOString();
  }

  /** Start a run with the user's goal and get the lead's first answer. */
  async start(goal: string, signal?: AbortSignal): Promise<PlanningResult> {
    this.o.store.append(this.o.runId, { type: "run.created", runId: this.o.runId, goal, at: this.now() });
    return this.send(goal, signal);
  }

  /** Send a user message (an answer, or a change request for the plan). */
  async send(text: string, signal?: AbortSignal): Promise<PlanningResult> {
    const state = projectRun(this.o.runId, this.o.store.read(this.o.runId));
    if (state.phase !== "planning") throw new Error("The plan is already approved.");
    this.o.store.append(this.o.runId, {
      type: "chat.message",
      runId: this.o.runId,
      role: "user",
      text,
      at: this.now(),
    });
    return this.turn(signal);
  }

  private async turn(signal?: AbortSignal): Promise<PlanningResult> {
    let fix: string[] | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      const state = projectRun(this.o.runId, this.o.store.read(this.o.runId));
      const prompt = buildLeadPrompt(
        { workers: this.o.workers, memory: this.o.memory, shared: this.o.shared, autoStart: this.o.autoStart },
        state.messages,
        state.plan,
        fix,
      );
      const lead = this.o.lead;
      const res = await withAccountFailover(
        lead.adapter,
        lead.accounts,
        (env) =>
          lead.adapter.ask!<LeadTurn>({
            prompt,
            cwd: this.o.repo,
            schema: leadTurnSchema,
            model: lead.model,
            env,
            timeoutMs: this.o.timeoutMs ?? 10 * 60_000,
            signal,
          }),
        (message) =>
          this.o.store.append(this.o.runId, { type: "lead.decision", runId: this.o.runId, message, at: this.now() }),
        lead.env,
      );
      this.o.store.append(this.o.runId, {
        type: "agent.usage",
        agentId: "lead",
        inputTokens: res.inputTokens ?? 0,
        outputTokens: res.outputTokens ?? 0,
        costUsd: res.costUsd,
        at: this.now(),
      });
      const { reply, plan: draft } = res.data;
      if (!draft) {
        this.o.store.append(this.o.runId, {
          type: "chat.message",
          runId: this.o.runId,
          role: "lead",
          text: reply,
          at: this.now(),
        });
        return { reply, errors: [] };
      }
      const { plan, errors } = normalizePlan(draft, {
        runId: this.o.runId,
        workers: this.o.workers,
        maxAttempts: this.o.maxAttempts,
      });
      if (plan) {
        this.o.store.append(this.o.runId, {
          type: "chat.message",
          runId: this.o.runId,
          role: "lead",
          text: reply,
          at: this.now(),
        });
        this.o.store.append(this.o.runId, { type: "plan.proposed", runId: this.o.runId, plan, at: this.now() });
        return { reply, plan, errors: [] };
      }
      fix = errors;
    }
    const msg = `I could not produce a valid plan: ${fix!.join(" ")}`;
    this.o.store.append(this.o.runId, {
      type: "chat.message",
      runId: this.o.runId,
      role: "lead",
      text: msg,
      at: this.now(),
    });
    return { reply: msg, errors: fix! };
  }
}
