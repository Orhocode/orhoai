// OrhoAI in the terminal: plan with the lead agent, approve, watch the workers.
// Usage: pnpm -r build && node scripts/orho.mjs [path/to/git/repo]
// Without a path it uses a throwaway sandbox repo, so nothing of yours is touched.
// The team comes from the repo's orhoai.config.json, else the last used team. Override with
// ORHOAI_LEAD=claude-code, ORHOAI_WORKERS=builder=claude-code,tester=antigravity, ORHOAI_REVIEW=off,
// ORHOAI_REVIEW_MODEL=haiku (cheaper model for reviews).
// Runs are shared with the desktop app (same ~/.orhoai).
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { RunManager, projectRun } from "../packages/core/dist/index.js";

const c = {
  dim: "\x1b[2m",
  bold: "\x1b[1m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
  magenta: "\x1b[35m",
  blue: "\x1b[34m",
  reset: "\x1b[0m",
};
const palette = [c.cyan, c.magenta, c.blue, c.yellow];
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

const runs = new RunManager();
const repo = process.argv[2] ? resolve(process.argv[2]) : undefined;
if (repo) {
  const err = runs.validateRepo(repo);
  if (err) fail(err);
}

const { team: base, source } = runs.teamFor(repo);
const wanted = { ...base };
if (process.env.ORHOAI_LEAD) {
  wanted.lead = process.env.ORHOAI_LEAD;
  wanted.leadModel = undefined;
  wanted.reviewModel = undefined;
}
if (process.env.ORHOAI_REVIEW_MODEL) wanted.reviewModel = process.env.ORHOAI_REVIEW_MODEL;
if (process.env.ORHOAI_WORKERS) {
  wanted.workers = process.env.ORHOAI_WORKERS.split(",").map((pair) => {
    const [id, adapter] = pair.split("=");
    return { id, adapter };
  });
}
if (process.env.ORHOAI_REVIEW === "off") wanted.review = false;
const { team, errors } = runs.checkTeam(wanted);
if (!team) fail(errors.join("\n"));

const color = Object.fromEntries(team.workers.map((w, i) => [w.id, palette[i % palette.length]]));
color.gate = c.yellow;
const describeWorker = (w) => `${w.id}=${w.adapter}${w.model ? `:${w.model}` : ""}`;
console.log(`${c.bold}OrhoAI${c.reset}`);
console.log(`${c.dim}repo:  ${repo ?? "(sandbox)"}${c.reset}`);
console.log(
  `${c.dim}team:  ${source === "project" ? "orhoai.config.json" : "last used"} · lead ${team.lead}${team.leadModel ? ` (${team.leadModel})` : ""}${team.reviewModel ? `, reviews ${team.reviewModel}` : ""} · ${team.workers.map(describeWorker).join(", ")}${c.reset}\n`,
);

const rl = createInterface({ input: process.stdin, output: process.stdout });
const thinking = () => {
  const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  let i = 0;
  const t0 = Date.now();
  const h = setInterval(
    () =>
      process.stdout.write(
        `\r${c.dim}${frames[i++ % frames.length]} lead is thinking… ${Math.round((Date.now() - t0) / 1000)}s${c.reset}`,
      ),
    120,
  );
  return () => {
    clearInterval(h);
    process.stdout.write("\r\x1b[K");
  };
};
const showPlan = (plan) => {
  console.log(`\n${c.bold}Plan: ${plan.goal}${c.reset}`);
  for (const t of plan.tasks) {
    console.log(
      `  ${color[t.assignee] ?? ""}■ ${t.id}${c.reset}  → ${t.assignee}${t.dependsOn.length ? `  ${c.dim}after ${t.dependsOn.join(", ")}${c.reset}` : ""}`,
    );
    console.log(`    ${c.dim}${t.title}${c.reset}`);
    for (const a of t.acceptance) console.log(`    ${c.dim}✓ ${a}${c.reset}`);
  }
};
const settle = async (runId) => {
  await new Promise((r) => setTimeout(r, 300));
  await runs.idle(runId);
};

let text = (await rl.question(`${c.bold}What should we build?${c.reset}\n> `)).trim();
if (!text) process.exit(0);
const runId = runs.create({ goal: text, repo, team });
console.log(`${c.dim}run ${runId}${c.reset}`);

let seen = 0;
for (;;) {
  const stop = thinking();
  await settle(runId);
  stop();
  const s = projectRun(runId, runs.events(runId));
  for (const m of s.messages.slice(seen))
    if (m.role === "lead") console.log(`\n${c.cyan}${c.bold}Lead:${c.reset} ${m.text}`);
  seen = s.messages.length;
  if (s.plan) showPlan(s.plan);
  const prompt = s.plan
    ? `\n${c.bold}Approve? ${c.reset}${c.dim}(y = start, or type changes, q = quit)${c.reset}\n> `
    : `\n> `;
  text = (await rl.question(prompt)).trim();
  if (text === "q" || text === "") process.exit(0);
  if (s.plan && /^(y|yes|e|evet|ok|onay)$/i.test(text)) break;
  runs.send(runId, text);
}
rl.close();

process.on("SIGINT", () => {
  console.log(`\n${c.red}Cancelling…${c.reset}`);
  runs.cancel(runId);
});
runs.store.subscribe(({ runId: r, event: e }) => {
  if (r !== runId) return;
  const time = `${c.dim}${new Date().toLocaleTimeString()}${c.reset}`;
  if (e.type === "task.status") {
    const col = e.status === "done" ? c.green : e.status === "failed" || e.status === "cancelled" ? c.red : c.bold;
    console.log(
      `\n${time} ${col}■ ${e.taskId}: ${e.status}${c.reset}${e.reason ? ` ${c.dim}(${e.reason.split("\n")[0]})${c.reset}` : ""}`,
    );
  } else if (e.type === "lead.decision") console.log(`${time} ${c.dim}→ ${e.message.split("\n")[0]}${c.reset}`);
  else if (e.type === "agent.output") process.stdout.write(`${color[e.agentId] ?? ""}${e.chunk}${c.reset}`);
  else if (e.type === "approval.requested") askApproval(e);
});

/** Risky changes wait for a yes in the terminal, one at a time. */
let approvalQueue = Promise.resolve();
function askApproval(e) {
  approvalQueue = approvalQueue.then(async () => {
    const q = createInterface({ input: process.stdin, output: process.stdout });
    console.log(`\n${c.yellow}${c.bold}Needs your approval: ${e.action}${c.reset}\n${c.dim}${e.detail}${c.reset}`);
    const a = (await q.question(`${c.bold}Approve? [y/N, or a note to reject with]${c.reset} `)).trim();
    q.close();
    const yes = /^(y|yes|e|evet)$/i.test(a);
    try {
      runs.resolveApproval(runId, e.id, yes, yes || /^(n|no|h|hayır)?$/i.test(a) ? undefined : a);
    } catch (err) {
      console.log(`${c.red}${err.message}${c.reset}`);
    }
  });
}

runs.approve(runId);
console.log(`\n${c.green}${c.bold}Approved. Workers are starting.${c.reset} ${c.dim}(Ctrl+C cancels)${c.reset}`);
await settle(runId);

const st = projectRun(runId, runs.events(runId));
const tasks = Object.values(st.tasks);
const integration = st.decisions
  .map((d) => d.message.match(/^All tasks merged into (\S+?_integration)/)?.[1])
  .find(Boolean);
const integrationError = st.decisions.find((d) =>
  /^(The merged result fails|Merging .* conflicts)/.test(d.message),
)?.message;
const ok = tasks.every((t) => t.status === "done") && !integrationError;
console.log(
  `\n${c.bold}Result: ${ok ? `${c.green}done` : `${c.red}failed`}${c.reset}  ${c.dim}cost $${st.totalCostUsd.toFixed(2)}${c.reset}`,
);
for (const t of tasks) console.log(`  ${t.id.padEnd(28)} ${t.status.padEnd(9)} attempts ${t.attempts}`);
const where = runs.config(runId).repo;
if (integration) {
  console.log(`\n${c.green}Everything is merged into ${c.bold}${integration}${c.reset}`);
  console.log(`${c.dim}Files:  git -C "${where}" diff --stat HEAD ${integration}${c.reset}`);
}
if (integrationError) console.log(`${c.red}${integrationError.split("\n")[0]}${c.reset}`);
process.exit(ok ? 0 : 1);
