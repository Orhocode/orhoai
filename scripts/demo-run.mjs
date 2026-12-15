// Live end-to-end demo: real agents complete two dependent tasks in a throwaway repo.
// Usage: pnpm -r build && node scripts/demo-run.mjs
// Pick agents with ORHOAI_DEMO_AGENTS=claude-code,antigravity (first builds, second tests).
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinAdapters } from "../packages/adapters/dist/index.js";
import {
  AccountStore,
  FileEventStore,
  Scheduler,
  WorktreeManager,
  createTaskExecutor,
  projectRun,
} from "../packages/core/dist/index.js";

const c = {
  dim: "\x1b[2m",
  bold: "\x1b[1m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
  magenta: "\x1b[35m",
  reset: "\x1b[0m",
};
const [builder, tester] = (process.env.ORHOAI_DEMO_AGENTS ?? "claude-code,antigravity").split(",");

const repo = mkdtempSync(join(tmpdir(), "orhoai-demo-"));
const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
git("init", "-q", "-b", "main");
git("config", "user.email", "demo@example.com");
git("config", "user.name", "demo");
writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "demo", type: "commonjs" }, null, 2));
git("add", ".");
git("commit", "-qm", "init");

const runId = `demo-${Date.now()}`;
const store = new FileEventStore(mkdtempSync(join(tmpdir(), "orhoai-demo-events-")));
const agents = [
  { id: "builder", adapter: builder, displayName: "Builder", role: "worker", permission: "auto" },
  { id: "tester", adapter: tester, displayName: "Tester", role: "worker", permission: "auto" },
];
const base = { runId, scope: [], dependsOn: [], status: "queued", attempts: 0, maxAttempts: 2 };
const tasks = [
  {
    ...base,
    id: "math",
    title: "Create math.js",
    assignee: "builder",
    brief: "Create math.js (CommonJS) exporting add(a, b) and multiply(a, b). Nothing else.",
    scope: ["math.js"],
    acceptance: [`node -e "const m=require('./math.js');process.exit(m.add(2,3)===5&&m.multiply(4,5)===20?0:1)"`],
  },
  {
    ...base,
    id: "tests",
    title: "Test math.js",
    assignee: "tester",
    dependsOn: ["math"],
    brief:
      "math.js exports add and multiply. Write math.test.js using node:test and node:assert that tests both. Do not change math.js.",
    scope: ["math.test.js"],
    acceptance: ["node --test math.test.js"],
  },
];

// The `tests` task needs math.js, which lives on the math task's branch: base its worktree there.
const worktrees = new WorktreeManager(repo);
const create = worktrees.create.bind(worktrees);
worktrees.create = (run, id) => create(run, id, id === "tests" ? WorktreeManager.branchName(run, "math") : "HEAD");

console.log(`${c.bold}OrhoAI live demo${c.reset}  run ${runId}`);
console.log(`${c.dim}repo: ${repo}${c.reset}`);
console.log(`Builder: ${c.cyan}${builder}${c.reset}   Tester: ${c.magenta}${tester}${c.reset}\n`);

const color = { builder: c.cyan, tester: c.magenta, gate: c.yellow };
store.subscribe(({ event: e }) => {
  const t = new Date().toLocaleTimeString();
  if (e.type === "task.status") {
    const col = e.status === "done" ? c.green : e.status === "failed" ? c.red : c.bold;
    console.log(
      `\n${c.dim}${t}${c.reset} ${col}■ ${e.taskId}: ${e.status}${c.reset}${e.reason ? ` ${c.dim}(${e.reason.split("\n")[0]})${c.reset}` : ""}`,
    );
  } else if (e.type === "lead.decision") {
    console.log(`${c.dim}${t} → ${e.message}${c.reset}`);
  } else if (e.type === "agent.output") {
    process.stdout.write(`${color[e.agentId] ?? ""}${e.chunk}${c.reset}`);
  }
});

const s = new Scheduler({
  runId,
  store,
  tasks,
  limits: { concurrency: 2 },
  execute: createTaskExecutor({
    runId,
    store,
    worktrees,
    agents,
    adapters: builtinAdapters,
    accounts: new AccountStore(),
    agentTimeoutMs: 5 * 60_000,
  }),
});
const r = await s.run();
const state = projectRun(runId, store.read(runId));

console.log(`\n${c.bold}Result: ${r.status === "done" ? c.green : c.red}${r.status}${c.reset}`);
for (const t of r.tasks)
  console.log(`  ${t.id.padEnd(6)} ${t.status.padEnd(9)} attempts ${t.attempts}   branch orhoai/${runId}/${t.id}`);
console.log(`  events logged: ${state.lastSeq}`);
if (r.status === "done") {
  console.log(`\n${c.bold}math.test.js written by ${tester}:${c.reset}`);
  console.log(git("show", `orhoai/${runId}/tests:math.test.js`));
}

// Clean up: the demo repo is throwaway, so drop its worktrees under ~/.orhoai/worktrees.
for (const w of worktrees.list()) worktrees.remove(w.runId, w.taskId);
