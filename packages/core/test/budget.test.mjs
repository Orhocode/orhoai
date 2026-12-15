import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FileEventStore,
  Orchestrator,
  PlanningSession,
  Scheduler,
  WorktreeManager,
  budgetUsed,
  normalizeTeam,
  projectRun,
  runSpend,
} from "../dist/index.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const ev = (event) => ({ runId: "r", seq: 1, event });

test("runSpend and budgetUsed take the larger of the two limits", () => {
  const spend = runSpend([
    ev({ type: "agent.usage", agentId: "lead", inputTokens: 100, outputTokens: 50, costUsd: 0.5, at: "" }),
    ev({ type: "agent.usage", agentId: "w", inputTokens: 1000, outputTokens: 0, at: "" }),
    ev({ type: "lead.decision", runId: "r", message: "x", at: "" }),
  ]);
  assert.deepEqual(spend, { usd: 0.5, tokens: 1150 });
  assert.equal(budgetUsed(spend, { usd: 1 }), 0.5);
  assert.equal(budgetUsed(spend, { usd: 1, tokens: 1000 }), 1.15);
  assert.equal(budgetUsed(spend, undefined), 0);
});

test("normalizeTeam checks budgets", () => {
  const opts = { adapters: ["claude-code"], leadCapable: ["claude-code"] };
  const w = [{ id: "a", adapter: "claude-code" }];
  assert.equal(normalizeTeam({ workers: w, budgetUsd: 2, budgetTokens: 50000 }, opts).team.budgetUsd, 2);
  assert.equal(normalizeTeam({ workers: w, budgetUsd: 0 }, opts).team.budgetUsd, undefined, "0 = no budget");
  assert.match(normalizeTeam({ workers: w, budgetUsd: -1 }, opts).errors.join(), /budgetUsd/);
  assert.match(normalizeTeam({ workers: w, budgetTokens: 1.5 }, opts).errors.join(), /budgetTokens/);
});

test("scheduler drain: running work finishes, nothing new starts", async () => {
  const store = new FileEventStore(tmp("orhoai-ev-"));
  const task = (id) => ({
    id,
    runId: "r",
    title: id,
    brief: "",
    scope: [],
    acceptance: [],
    dependsOn: [],
    status: "queued",
    attempts: 0,
    maxAttempts: 2,
  });
  const ran = [];
  let s;
  s = new Scheduler({
    runId: "r",
    store,
    limits: { concurrency: 1 },
    tasks: [task("a"), task("b"), task("c")],
    execute: async (t) => {
      ran.push(t.id);
      if (t.id === "a") s.drain("Budget reached");
      return { ok: true };
    },
  });
  const r = await s.run();
  assert.deepEqual(ran, ["a"]);
  assert.equal(r.status, "cancelled");
  assert.equal(r.stopped, "Budget reached");
  assert.deepEqual(
    r.tasks.map((t) => t.status),
    ["done", "cancelled", "cancelled"],
  );
});

test("a run stops starting tasks once its budget is used, with a warning at 80%", async () => {
  const repo = tmp("orhoai-bud-");
  const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(repo, "README.md"), "r\n");
  git("add", ".");
  git("commit", "-qm", "init");
  const store = new FileEventStore(tmp("orhoai-ev-"));
  const workers = [{ id: "w", adapter: "fake", displayName: "W", role: "worker", permission: "auto" }];
  const t = (id) => ({ id, title: id, brief: "b", scope: [], acceptance: [], dependsOn: [], assignee: "w" });
  const lead = {
    key: "lead",
    displayName: "Lead",
    accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
    ask: async () => ({ data: { reply: "ok", plan: { goal: "g", tasks: [t("a"), t("b"), t("c"), t("d")] } } }),
  };
  await new PlanningSession({ runId: "r1", store, repo, lead: { adapter: lead }, workers }).start("go");
  const ran = [];
  const worker = {
    key: "fake",
    displayName: "Fake",
    command: "x",
    accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
    detect: async () => ({ installed: true }),
    authStatus: async () => ({ loggedIn: true }),
    run: async (req) => {
      ran.push(req.prompt.match(/## Task: (\w+)/)[1]);
      writeFileSync(join(req.cwd, "x.txt"), "x");
      return { exitCode: 0, costUsd: 0.4, inputTokens: 10, outputTokens: 10 };
    },
  };
  const orch = new Orchestrator({
    runId: "r1",
    store,
    worktrees: new WorktreeManager(repo, tmp("orhoai-home-")),
    workers,
    adapters: [worker],
    limits: { concurrency: 1 },
    budget: { usd: 1 },
  });
  orch.approve();
  const out = await orch.execute();
  assert.deepEqual(ran, ["a", "b", "c"], "c starts at $0.80, d never starts");
  assert.equal(out.status, "cancelled");
  assert.equal(out.integrationBranch, undefined);
  const s = projectRun("r1", store.read("r1"));
  assert.equal(s.tasks.d.status, "cancelled");
  const msgs = s.decisions.map((d) => d.message).join("\n");
  assert.match(msgs, /80% of the budget is used \(\$0\.80 of \$1\.00\)/);
  assert.match(msgs, /Budget reached \(\$1\.20 of \$1\.00\)/);
  assert.equal((msgs.match(/Budget reached/g) ?? []).length, 1, "said once");
});
