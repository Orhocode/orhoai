// OrhoAI in the terminal: plan with the lead agent, approve, watch the workers.
// Usage: pnpm -r build && node scripts/orho.mjs [path/to/git/repo]
// Without a path it creates a throwaway sandbox repo, so nothing of yours is touched.
// Agents: ORHOAI_LEAD (default claude-code), ORHOAI_WORKERS (default builder=claude-code,tester=antigravity)
// The lead reviews every change; ORHOAI_REVIEW=off skips that (checks only).
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { builtinAdapters } from "../packages/adapters/dist/index.js";
import { AccountStore, FileEventStore, Orchestrator, PlanningSession, WorktreeManager } from "../packages/core/dist/index.js";

const c = { dim: "\x1b[2m", bold: "\x1b[1m", green: "\x1b[32m", red: "\x1b[31m", yellow: "\x1b[33m", cyan: "\x1b[36m", magenta: "\x1b[35m", blue: "\x1b[34m", reset: "\x1b[0m" };
const palette = [c.cyan, c.magenta, c.blue, c.yellow];

let repo = process.argv[2] ? resolve(process.argv[2]) : undefined;
if (!repo) {
  repo = mkdtempSync(join(tmpdir(), "orhoai-sandbox-"));
  const git = (...a) => execFileSync("git", a, { cwd: repo });
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "sandbox", private: true, scripts: { test: "node --test" } }, null, 2) + "\n");
  git("add", ".");
  git("-c", "user.name=OrhoAI", "-c", "user.email=orhoai@localhost", "commit", "-qm", "init");
}

const accounts = new AccountStore();
const adapterByKey = (k) => builtinAdapters.find((a) => a.key === k) ?? (console.error(`Unknown agent ${k}`), process.exit(1));
const lead = adapterByKey(process.env.ORHOAI_LEAD ?? "claude-code");
const workers = (process.env.ORHOAI_WORKERS ?? "builder=claude-code,tester=antigravity").split(",").map((pair) => {
  const [id, adapter] = pair.split("=");
  adapterByKey(adapter);
  return { id, adapter, displayName: id[0].toUpperCase() + id.slice(1), role: "worker", permission: "auto" };
});
const color = Object.fromEntries(workers.map((w, i) => [w.id, palette[i % palette.length]]));
color.gate = c.yellow;

const runId = `run-${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}`;
const store = new FileEventStore(join(homedir(), ".orhoai", "runs"));
const session = new PlanningSession({ runId, store, repo, lead: { adapter: lead, model: accounts.model(lead), env: accounts.env(lead) }, workers });

console.log(`${c.bold}OrhoAI${c.reset}  ${c.dim}run ${runId}${c.reset}`);
console.log(`${c.dim}repo:    ${repo}${process.argv[2] ? "" : "  (sandbox)"}${c.reset}`);
console.log(`${c.dim}lead:    ${lead.displayName}${c.reset}`);
console.log(`${c.dim}workers: ${workers.map((w) => `${w.id} (${w.adapter})`).join(", ")}${c.reset}\n`);

const rl = createInterface({ input: process.stdin, output: process.stdout });
const thinking = () => {
  const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  let i = 0;
  const t0 = Date.now();
  const h = setInterval(() => process.stdout.write(`\r${c.dim}${frames[i++ % frames.length]} lead is thinking… ${Math.round((Date.now() - t0) / 1000)}s${c.reset}`), 120);
  return () => { clearInterval(h); process.stdout.write("\r\x1b[K"); };
};
const showPlan = (plan) => {
  console.log(`\n${c.bold}Plan: ${plan.goal}${c.reset}`);
  for (const t of plan.tasks) {
    console.log(`  ${color[t.assignee] ?? ""}■ ${t.id}${c.reset}  → ${t.assignee}${t.dependsOn.length ? `  ${c.dim}after ${t.dependsOn.join(", ")}${c.reset}` : ""}`);
    console.log(`    ${c.dim}${t.title}${c.reset}`);
    for (const a of t.acceptance) console.log(`    ${c.dim}✓ ${a}${c.reset}`);
  }
};

let result;
let text = (await rl.question(`${c.bold}What should we build?${c.reset}\n> `)).trim();
if (!text) process.exit(0);
for (let first = true; ; first = false) {
  const stop = thinking();
  try {
    result = first ? await session.start(text) : await session.send(text);
  } finally {
    stop();
  }
  console.log(`\n${c.cyan}${c.bold}Lead:${c.reset} ${result.reply}`);
  if (result.plan) showPlan(result.plan);
  const prompt = result.plan ? `\n${c.bold}Approve? ${c.reset}${c.dim}(y = start, or type changes, q = quit)${c.reset}\n> ` : `\n> `;
  text = (await rl.question(prompt)).trim();
  if (text === "q" || text === "") process.exit(0);
  if (result.plan && /^(y|yes|e|evet|ok|onay)$/i.test(text)) break;
}
rl.close();

const orch = new Orchestrator({
  runId, store, worktrees: new WorktreeManager(repo), workers, adapters: builtinAdapters, accounts,
  limits: { concurrency: 3 }, agentTimeoutMs: 15 * 60_000,
  review: process.env.ORHOAI_REVIEW === "off" ? undefined : { adapter: lead, model: accounts.model(lead), env: accounts.env(lead) },
});
process.on("SIGINT", () => { console.log(`\n${c.red}Cancelling…${c.reset}`); orch.cancel(); });
orch.approve();
console.log(`\n${c.green}${c.bold}Approved. Workers are starting.${c.reset} ${c.dim}(Ctrl+C cancels)${c.reset}`);

store.subscribe(({ runId: r, event: e }) => {
  if (r !== runId) return;
  const time = `${c.dim}${new Date().toLocaleTimeString()}${c.reset}`;
  if (e.type === "task.status") {
    const col = e.status === "done" ? c.green : e.status === "failed" || e.status === "cancelled" ? c.red : c.bold;
    console.log(`\n${time} ${col}■ ${e.taskId}: ${e.status}${c.reset}${e.reason ? ` ${c.dim}(${e.reason.split("\n")[0]})${c.reset}` : ""}`);
  } else if (e.type === "lead.decision") console.log(`${time} ${c.dim}→ ${e.message}${c.reset}`);
  else if (e.type === "agent.output") process.stdout.write(`${color[e.agentId] ?? ""}${e.chunk}${c.reset}`);
});

const out = await orch.execute();
console.log(`\n${c.bold}Result: ${out.status === "done" ? c.green : c.red}${out.status}${c.reset}`);
for (const t of out.tasks) console.log(`  ${t.id.padEnd(28)} ${t.status.padEnd(9)} attempts ${t.attempts}`);
if (out.integrationBranch) {
  console.log(`\n${c.green}Everything is merged into ${c.bold}${out.integrationBranch}${c.reset}`);
  console.log(`${c.dim}See it:   git -C "${repo}" log --oneline main..${out.integrationBranch}${c.reset}`);
  console.log(`${c.dim}Files:    git -C "${repo}" diff --stat main ${out.integrationBranch}${c.reset}`);
}
if (out.integrationError) console.log(`${c.red}${out.integrationError}${c.reset}`);
process.exit(0);
