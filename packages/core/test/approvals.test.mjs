import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FileEventStore,
  Orchestrator,
  PlanningSession,
  ApprovalBroker,
  WorktreeManager,
  assessRisk,
  projectRun,
} from "../dist/index.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));

const pkgDiff = (lines) =>
  `diff --git a/package.json b/package.json\n--- a/package.json\n+++ b/package.json\n@@ -1,3 +1,4 @@\n${lines.join("\n")}\n`;

test("assessRisk: dependencies, deletions, CI and secrets", () => {
  const dep = assessRisk({
    changed: ["package.json"],
    deleted: [],
    diff: pkgDiff([' "dependencies": {', '+    "left-pad": "^1.3.0",', '   "x": "1"']),
  });
  assert.deepEqual(
    dep.map((r) => r.kind),
    ["dependencies"],
  );
  const scripts = assessRisk({
    changed: ["package.json"],
    deleted: [],
    diff: pkgDiff([' "scripts": {', '+    "lint": "eslint ."', '+  "version": "1.0.1"']),
  });
  assert.deepEqual(scripts, [], "script and version edits are routine");
  const req = assessRisk({
    changed: ["requirements.txt"],
    deleted: [],
    diff: "diff --git a/requirements.txt b/requirements.txt\n+++ b/requirements.txt\n@@ -0,0 +1 @@\n+requests==2.0\n",
  });
  assert.equal(req[0].kind, "dependencies");
  const many = assessRisk({
    changed: [".github/workflows/ci.yml", ".env.local", "src/a.js", "keys/server.pem"],
    deleted: ["src/old.js"],
    diff: "",
  });
  assert.equal(many.find((r) => r.kind === "secrets").diff, undefined, "never show secret file contents");
  assert.deepEqual(
    many.map((r) => [r.kind, r.files]),
    [
      ["deleted-files", ["src/old.js"]],
      ["ci-config", [".github/workflows/ci.yml"]],
      ["secrets", [".env.local", "keys/server.pem"]],
    ],
  );
  assert.deepEqual(assessRisk({ changed: ["src/a.js"], deleted: [], diff: "" }), []);
  assert.deepEqual(assessRisk({ changed: [".env"], deleted: [], diff: "" }, ["dependencies"]), [], "only chosen kinds");
});

async function setup(behave) {
  const repo = tmp("orhoai-apv-");
  const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(repo, "package.json"), '{\n  "name": "x",\n  "dependencies": {\n  }\n}\n');
  writeFileSync(join(repo, "old.txt"), "old\n");
  git("add", ".");
  git("commit", "-qm", "init");
  const store = new FileEventStore(tmp("orhoai-ev-"));
  const workers = [{ id: "w", adapter: "fake", displayName: "W", role: "worker", permission: "auto" }];
  const lead = {
    key: "lead",
    displayName: "Lead",
    accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
    ask: async () => ({
      data: {
        reply: "ok",
        plan: {
          goal: "g",
          tasks: [{ id: "a", title: "a", brief: "b", scope: [], acceptance: [], dependsOn: [], assignee: "w" }],
        },
      },
    }),
  };
  await new PlanningSession({ runId: "r1", store, repo, lead: { adapter: lead }, workers }).start("go");
  const prompts = [];
  const worker = {
    key: "fake",
    displayName: "Fake",
    command: "x",
    accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
    detect: async () => ({ installed: true }),
    authStatus: async () => ({ loggedIn: true }),
    run: async (req) => {
      prompts.push(req.prompt);
      behave(req.cwd, prompts.length);
      return { exitCode: 0 };
    },
  };
  const broker = new ApprovalBroker(store);
  const orch = new Orchestrator({
    runId: "r1",
    store,
    worktrees: new WorktreeManager(repo, tmp("orhoai-home-")),
    workers,
    adapters: [worker],
    limits: { concurrency: 1 },
    approvals: { broker },
  });
  orch.approve();
  return { orch, store, broker, git, prompts };
}

/** Wait until the run has a pending approval, then return it. */
async function pending(store) {
  for (let i = 0; i < 200; i++) {
    const s = projectRun("r1", store.read("r1"));
    if (s.approvals.length) return s;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("no approval requested");
}

test("a new dependency waits for the user's yes, then is committed", async () => {
  const { orch, store, broker, git } = await setup((cwd) =>
    writeFileSync(
      join(cwd, "package.json"),
      '{\n  "name": "x",\n  "dependencies": {\n    "left-pad": "^1.3.0"\n  }\n}\n',
    ),
  );
  const done = orch.execute();
  const s = await pending(store);
  assert.equal(s.tasks.a.status, "needs-human");
  assert.match(s.approvals[0].action, /a: Adds or changes dependencies/);
  assert.equal(s.approvals[0].taskId, "a");
  assert.match(s.approvals[0].detail, /- package\.json[\s\S]*\+\s*"left-pad": "\^1\.3\.0"/);
  assert.ok(broker.resolve("r1", s.approvals[0].id, { approved: true }));
  const out = await done;
  assert.equal(out.status, "done");
  assert.match(git("show", "orhoai/r1/a:package.json"), /left-pad/);
  assert.equal(projectRun("r1", store.read("r1")).approvals.length, 0);
});

test("a rejected deletion goes back to the worker with the note and is not committed", async () => {
  const { orch, store, broker, git, prompts } = await setup((cwd, n) => {
    if (n === 1) rmSync(join(cwd, "old.txt"));
    else writeFileSync(join(cwd, "new.txt"), "new\n");
  });
  const done = orch.execute();
  const s = await pending(store);
  assert.match(s.approvals[0].action, /Deletes 1 file/);
  assert.match(s.approvals[0].detail, /old\.txt/);
  broker.resolve("r1", s.approvals[0].id, { approved: false, note: "Keep old.txt." });
  const out = await done;
  assert.equal(out.status, "done");
  assert.match(prompts[1], /did not approve this part of your change: Deletes 1 file[\s\S]*Keep old\.txt\./);
  assert.equal(git("show", "orhoai/r1/a:old.txt"), "old", "the deletion was not committed");
  assert.equal(git("show", "orhoai/r1/a:new.txt"), "new");
  assert.ok(!broker.resolve("r1", "nope", { approved: true }), "unknown ids are refused");
});
