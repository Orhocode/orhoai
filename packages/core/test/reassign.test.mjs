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
  WorktreeManager,
  pickFallback,
  projectRun,
} from "../dist/index.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const workers = [
  { id: "builder", adapter: "claude-code", displayName: "Builder", role: "worker", permission: "auto" },
  { id: "helper", adapter: "claude-code", displayName: "Helper", role: "worker", permission: "auto" },
  { id: "tester", adapter: "codex", displayName: "Tester", role: "worker", permission: "auto" },
  { id: "reader", adapter: "codex", displayName: "Reader", role: "worker", permission: "read-only" },
];

test("pickFallback prefers a worker on a different agent and skips read-only ones", () => {
  assert.equal(pickFallback(workers, ["builder"]).id, "tester");
  assert.equal(pickFallback(workers, ["builder", "tester"]).id, "helper");
  assert.equal(pickFallback(workers, ["builder", "tester", "helper"]), undefined);
});

/** Run a one-task plan where `builder` always fails. */
async function setup({ lead } = {}) {
  const repo = tmp("orhoai-re-");
  const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(repo, "README.md"), "r\n");
  git("add", ".");
  git("commit", "-qm", "init");
  const store = new FileEventStore(tmp("orhoai-ev-"));
  const planner = {
    key: "lead",
    displayName: "Lead",
    command: "x",
    accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
    ask: async () => ({
      data: {
        reply: "ok",
        plan: {
          goal: "g",
          tasks: [
            {
              id: "a",
              title: "a",
              brief: "write a.txt",
              scope: [],
              acceptance: [`node -e "process.exit(require('fs').existsSync('a.txt')?0:1)"`],
              dependsOn: [],
              assignee: "builder",
            },
          ],
        },
      },
    }),
  };
  await new PlanningSession({ runId: "r1", store, repo, lead: { adapter: planner }, workers }).start("go");
  const ran = [];
  const mk = (key, works) => ({
    key,
    displayName: key,
    command: "x",
    accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
    detect: async () => ({ installed: true }),
    authStatus: async () => ({ loggedIn: true }),
    run: async (req) => {
      ran.push({ key, prompt: req.prompt });
      writeFileSync(join(req.cwd, works ? "a.txt" : "junk.txt"), "x");
      return { exitCode: 0 };
    },
  });
  const orch = new Orchestrator({
    runId: "r1",
    store,
    worktrees: new WorktreeManager(repo, tmp("orhoai-home-")),
    workers: workers.map((w) => ({ ...w })),
    adapters: [mk("claude-code", false), mk("codex", true)],
    limits: { concurrency: 1 },
    review: lead,
  });
  orch.approve();
  const tasks = projectRun("r1", store.read("r1")).tasks;
  return { orch, store, ran, git, tasks };
}

test("without a lead, a task that fails all attempts goes to a worker on another agent", async () => {
  const { orch, store, ran, git } = await setup();
  const out = await orch.execute();
  assert.equal(out.status, "done");
  const s = projectRun("r1", store.read("r1"));
  assert.equal(s.tasks.a.assignee, "tester");
  assert.equal(ran.filter((r) => r.key === "claude-code").length, 3, "builder used its 3 attempts");
  assert.equal(ran.filter((r) => r.key === "codex").length, 1);
  assert.match(ran.at(-1).prompt, /Another agent \(builder\) could not finish this task/);
  assert.ok(s.decisions.some((d) => /handing it to tester/.test(d.message)));
  const files = git("ls-tree", "--name-only", "orhoai/r1/a");
  assert.ok(!files.includes("junk.txt"), "the failed worker's leftovers were reset");
});

test("the lead can pick the worker, or refuse to hand the task over", async () => {
  const asked = [];
  const leadSays = (answer) => ({
    adapter: {
      key: "lead",
      displayName: "Lead",
      accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
      ask: async (req) => {
        if (req.prompt.includes("decide whether another worker")) {
          asked.push(req.prompt);
          return { data: answer };
        }
        return { data: { verdict: "approve", summary: "ok", comments: [] } };
      },
    },
  });

  const refused = await setup({ lead: leadSays({ assignee: "none", note: "The check can never pass." }) });
  const r1 = await refused.orch.execute();
  assert.equal(r1.status, "failed");
  assert.ok(
    projectRun("r1", refused.store.read("r1")).decisions.some((d) => /will not hand it.*never pass/.test(d.message)),
  );

  const picked = await setup({ lead: leadSays({ assignee: "tester", note: "Use codex." }) });
  const r2 = await picked.orch.execute();
  assert.equal(r2.status, "done");
  assert.match(picked.ran.at(-1).prompt, /Note from the lead: Use codex\./);
  assert.match(asked[0], /Workers that could take it over[\s\S]*`helper`[\s\S]*`tester`/);
  assert.doesNotMatch(asked[0], /`reader`/);
});
