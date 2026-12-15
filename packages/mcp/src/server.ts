import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { RunManager, projectRun, type RunState } from "@orhoai/core";
import { z } from "zod";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (t: string) => ({ content: [{ type: "text" as const, text: t }], isError: true });

/** Short, model-friendly view of a run. */
export function describeRun(
  runId: string,
  s: RunState,
  extra: { repo: string; busy: boolean; interrupted?: boolean },
): string {
  const tasks = Object.values(s.tasks);
  const lines = [
    `Run ${runId}: ${s.goal ?? ""}`,
    `Phase: ${s.phase}${extra.busy ? " (working)" : ""} · repo: ${extra.repo} · cost: $${s.totalCostUsd.toFixed(2)}`,
  ];
  if (tasks.length) {
    lines.push("", "Tasks:");
    for (const t of tasks) {
      const after = t.dependsOn.length ? ` (after ${t.dependsOn.join(", ")})` : "";
      lines.push(
        `- ${t.id} [${t.status}] → ${t.assignee}${after}, attempts ${t.attempts}/${t.maxAttempts}: ${t.title}`,
      );
    }
  }
  if (extra.interrupted)
    lines.push("", "Interrupted: OrhoAI was closed while this run worked. resume_run continues it.");
  if (s.approvals.length) {
    lines.push("", "Waiting for the user's approval (resolve_approval):");
    for (const a of s.approvals) lines.push(`- ${a.id}: ${a.action}`, ...a.detail.split("\n").map((l) => `  ${l}`));
  }
  const lead = s.messages.filter((m) => m.role === "lead").at(-1);
  if (s.phase === "planning" && lead) lines.push("", "Lead:", lead.text);
  const decisions = s.decisions.slice(-6);
  if (decisions.length && s.phase !== "planning") {
    lines.push("", "Recent lead decisions:", ...decisions.map((d) => `- ${d.message.split("\n")[0]}`));
  }
  return lines.join("\n");
}

function planText(s: RunState): string {
  if (!s.plan) return "";
  return [
    "",
    `Plan: ${s.plan.goal}`,
    ...s.plan.tasks.map((t) => {
      const after = t.dependsOn.length ? ` (after ${t.dependsOn.join(", ")})` : "";
      return `- ${t.id} → ${t.assignee}${after}: ${t.title}\n  checks: ${t.acceptance.join(" ; ") || "none"}`;
    }),
    "",
    "Call approve_run to start the workers, or send_message to ask for changes.",
  ].join("\n");
}

/**
 * MCP server over a RunManager. Any MCP client (Claude Code, Codex, Antigravity, …) can
 * start runs, talk to the lead, approve plans and follow progress. Runs are shared with the
 * desktop app and `pnpm orho` (same ~/.orhoai).
 */
export function createServer(runs: RunManager): McpServer {
  const server = new McpServer({ name: "orhoai", version: "0.1.0" });
  const settle = async (runId: string) => {
    await new Promise((r) => setTimeout(r, 50));
    await runs.idle(runId);
  };
  const state = (runId: string) => projectRun(runId, runs.events(runId));
  const missing = (runId: string) => (runs.exists(runId) ? undefined : fail(`No run ${runId}. Use list_runs.`));
  const lastLead = (s: RunState) => s.messages.filter((m) => m.role === "lead").at(-1)?.text ?? "";

  server.registerTool("list_runs", { description: "List OrhoAI runs, newest first.", inputSchema: {} }, async () => {
    const list = runs.list();
    if (!list.length) return text("No runs yet. Use start_run.");
    return text(
      list
        .map(
          (r) =>
            `- ${r.runId} [${r.phase}] ${r.tasksDone}/${r.tasksTotal} tasks · $${r.costUsd.toFixed(2)} · ${r.sandbox ? "sandbox" : r.repo}: ${r.goal}`,
        )
        .join("\n"),
    );
  });

  server.registerTool(
    "start_run",
    {
      description:
        "Start a run: the lead agent studies the repository and answers with questions or a plan. Nothing executes until approve_run. Waits for the lead's first answer.",
      inputSchema: {
        goal: z.string().min(1).describe("What to build or change"),
        repo: z.string().optional().describe("Absolute path of a git repository; omit for a throwaway sandbox repo"),
      },
    },
    async ({ goal, repo }) => {
      try {
        const runId = runs.create({ goal, repo });
        await settle(runId);
        const s = state(runId);
        return text(`Run ${runId}\n\nLead: ${lastLead(s)}${planText(s)}`);
      } catch (e) {
        return fail((e as Error).message);
      }
    },
  );

  server.registerTool(
    "send_message",
    {
      description:
        "Write to the lead. While planning: answer its questions or ask for plan changes (waits for the answer). While the workers run: the lead can add a task, change one that has not started, or stop one; follow up with get_run.",
      inputSchema: { runId: z.string(), text: z.string().min(1) },
    },
    async ({ runId, text: message }) => {
      const err = missing(runId);
      if (err) return err;
      const planning = state(runId).phase === "planning";
      const before = state(runId).messages.length;
      try {
        runs.send(runId, message);
      } catch (e) {
        return fail((e as Error).message);
      }
      if (planning) {
        await settle(runId);
        const s = state(runId);
        return text(`Lead: ${lastLead(s)}${planText(s)}`);
      }
      // While workers run, wait only for the lead's reply (the run itself keeps going).
      for (let i = 0; i < 600; i++) {
        const s = state(runId);
        if (s.messages.length > before + 1 && s.messages.at(-1)?.role === "lead") return text(`Lead: ${lastLead(s)}`);
        await new Promise((r) => setTimeout(r, 500));
      }
      return text("The lead has not answered yet; check get_run later.");
    },
  );

  server.registerTool(
    "approve_run",
    {
      description:
        "Approve the plan and start the workers. By default returns right away; follow progress with get_run. With wait=true it returns when the run has finished (can take many minutes).",
      inputSchema: { runId: z.string(), wait: z.boolean().optional() },
    },
    async ({ runId, wait }) => {
      const err = missing(runId);
      if (err) return err;
      if (!state(runId).plan) return fail("There is no plan to approve yet.");
      try {
        runs.approve(runId);
      } catch (e) {
        return fail((e as Error).message);
      }
      if (!wait) return text(`Approved. Workers are starting. Follow progress with get_run("${runId}").`);
      await settle(runId);
      return text(describeRun(runId, state(runId), { repo: runs.config(runId).repo, busy: false }));
    },
  );

  server.registerTool(
    "get_run",
    { description: "Status of a run: phase, tasks, recent lead decisions, cost.", inputSchema: { runId: z.string() } },
    async ({ runId }) => {
      const err = missing(runId);
      if (err) return err;
      return text(
        describeRun(runId, state(runId), {
          repo: runs.config(runId).repo,
          busy: runs.isBusy(runId),
          interrupted: runs.isInterrupted(runId),
        }),
      );
    },
  );

  server.registerTool(
    "get_task_output",
    {
      description: "The output of one task's agent and checks (the end of it).",
      inputSchema: {
        runId: z.string(),
        taskId: z.string(),
        maxChars: z.number().int().positive().max(100_000).optional(),
      },
    },
    async ({ runId, taskId, maxChars }) => {
      const err = missing(runId);
      if (err) return err;
      const out = state(runId).output[taskId];
      if (out === undefined) return fail(`No output for task ${taskId} yet.`);
      const max = maxChars ?? 8000;
      return text(out.length > max ? `[${out.length - max} earlier characters omitted]\n${out.slice(-max)}` : out);
    },
  );

  server.registerTool(
    "get_diff",
    {
      description:
        'The committed changes of a task\'s branch against the branch it was built on (or of the whole run with taskId "_integration").',
      inputSchema: { runId: z.string(), taskId: z.string() },
    },
    async ({ runId, taskId }) => {
      const err = missing(runId);
      if (err) return err;
      if (!/^[\w-]+$/.test(taskId)) return fail("Invalid task id.");
      const diff = runs.diff(runId, taskId);
      if (!diff) return text("(no committed changes yet)");
      return text(diff.length > 60_000 ? `${diff.slice(0, 60_000)}\n[diff truncated]` : diff);
    },
  );

  server.registerTool(
    "resume_run",
    {
      description:
        "Continue a run that stopped mid-way because OrhoAI was closed (get_run says it is interrupted). Finished tasks stay done; tasks that were in progress restart from their last commit.",
      inputSchema: { runId: z.string() },
    },
    async ({ runId }) => {
      const err = missing(runId);
      if (err) return err;
      try {
        runs.resume(runId);
      } catch (e) {
        return fail((e as Error).message);
      }
      return text(`Resumed. Follow progress with get_run("${runId}").`);
    },
  );

  server.registerTool(
    "apply_result",
    {
      description:
        'After a run finished and its merged result passed the checks: merge it into the repository\'s checked-out branch (mode "merge", one merge commit), or push it as orhoai/<runId> and open a pull request with the GitHub CLI (mode "pr"). Both change things outside OrhoAI: only do this when the user asked for it.',
      inputSchema: { runId: z.string(), mode: z.enum(["merge", "pr"]) },
    },
    async ({ runId, mode }) => {
      const err = missing(runId);
      if (err) return err;
      try {
        if (mode === "merge") {
          const r = runs.applyMerge(runId);
          return text(`Merged into ${r.branch} (${r.commit.slice(0, 8)}).`);
        }
        const r = runs.applyPullRequest(runId);
        return text(`Opened a pull request into ${r.base}: ${r.url}`);
      } catch (e) {
        return fail((e as Error).message);
      }
    },
  );

  server.registerTool(
    "resolve_approval",
    {
      description:
        "Approve or reject a risky change that waits for the user (new dependencies, deleted files, CI config, secret files). get_run lists pending approvals with their ids. Only answer on the user's behalf if they told you to. A rejection sends the task back to its worker, with the optional note.",
      inputSchema: { runId: z.string(), approvalId: z.string(), approve: z.boolean(), note: z.string().optional() },
    },
    async ({ runId, approvalId, approve, note }) => {
      const err = missing(runId);
      if (err) return err;
      try {
        runs.resolveApproval(runId, approvalId, approve, note);
      } catch (e) {
        return fail((e as Error).message);
      }
      return text(approve ? "Approved. The task continues." : "Rejected. The task goes back to its worker.");
    },
  );

  server.registerTool(
    "revise_task",
    {
      description:
        "After a run has finished: send one task back to its worker with review comments (optionally tied to a file and line of its diff). The worker changes its earlier work, the checks and lead review run again, and the integration branch is rebuilt. Returns right away unless wait=true.",
      inputSchema: {
        runId: z.string(),
        taskId: z.string(),
        comments: z
          .array(z.object({ file: z.string().optional(), line: z.number().int().optional(), text: z.string() }))
          .min(1),
        wait: z.boolean().optional(),
      },
    },
    async ({ runId, taskId, comments, wait }) => {
      const err = missing(runId);
      if (err) return err;
      try {
        runs.revise(runId, taskId, comments);
      } catch (e) {
        return fail((e as Error).message);
      }
      if (!wait) return text(`Sent ${taskId} back to its worker. Follow progress with get_run("${runId}").`);
      await settle(runId);
      return text(describeRun(runId, state(runId), { repo: runs.config(runId).repo, busy: false }));
    },
  );

  server.registerTool(
    "cancel_run",
    {
      description: "Stop a running run: running agents are aborted, remaining tasks cancelled.",
      inputSchema: { runId: z.string() },
    },
    async ({ runId }) => {
      const err = missing(runId);
      if (err) return err;
      runs.cancel(runId);
      return text(`Cancelling ${runId}.`);
    },
  );

  return server;
}
