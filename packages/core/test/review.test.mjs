import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FileEventStore,
  Scheduler,
  WorktreeManager,
  buildReviewPrompt,
  createTaskExecutor,
  outOfScope,
  projectRun,
  scopeMatcher,
} from "../dist/index.js";

const task = (extra = {}) => ({
  id: "a",
  runId: "r1",
  title: "Add hello",
  brief: "Create src/hello.js",
  scope: ["src/**"],
  acceptance: [],
  dependsOn: [],
  assignee: "worker",
  status: "queued",
  attempts: 0,
  maxAttempts: 3,
  ...extra,
});

test("scope globs: ** spans folders (including none), * stays in one, trailing / is a folder", () => {
  const m = scopeMatcher(["src/**/*.ts", "docs/", "README.md", "./lib/*.js"]);
  for (const ok of ["src/a.ts", "src/x/y/z.ts", "docs/a/b.md", "README.md", "lib/a.js"]) assert.ok(m(ok), ok);
  for (const no of ["src/a.js", "README.mdx", "lib/x/a.js", "other/docs/a.md"]) assert.ok(!m(no), no);
  assert.ok(scopeMatcher(["src\\**"])("src\\win\\path.js"));
});

test("outOfScope lists stray files; no scope means anything goes", () => {
  assert.deepEqual(outOfScope(task(), ["src/hello.js", "package.json"]), ["package.json"]);
  assert.deepEqual(outOfScope(task({ scope: [] }), ["anything"]), []);
});

test("review prompt carries brief, scope warnings, checks and a truncated diff", () => {
  const p = buildReviewPrompt(task(), "x".repeat(100), {
    outOfScope: ["package.json"],
    checks: ["npm test"],
    maxDiffChars: 10,
  });
  assert.match(p, /Create src\/hello\.js/);
  assert.match(p, /outside the scope[\s\S]*package\.json/);
  assert.match(p, /`npm test`/);
  assert.match(p, /diff truncated: 90 more/);
});

test("lead review: changes requested, worker fixes, then approved and committed", async () => {
  const repo = mkdtempSync(join(tmpdir(), "orhoai-rev-"));
  const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(repo, "package.json"), "{}\n");
  git("add", ".");
  git("commit", "-qm", "init");

  const workerPrompts = [];
  const worker = {
    key: "fake",
    displayName: "Fake",
    command: "x",
    accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
    detect: async () => ({ installed: true }),
    authStatus: async () => ({ loggedIn: true }),
    run: async (req) => {
      workerPrompts.push(req.prompt);
      mkdirSync(join(req.cwd, "src"), { recursive: true });
      writeFileSync(join(req.cwd, "src", "hello.js"), "module.exports = () => 'hi';\n");
      // First attempt also touches a file outside the scope; the fix reverts it.
      writeFileSync(
        join(req.cwd, "package.json"),
        req.prompt.includes("requested changes") ? "{}\n" : '{"debug":true}\n',
      );
      return { exitCode: 0 };
    },
  };
  const reviewPrompts = [];
  const lead = {
    key: "fake-lead",
    displayName: "Lead",
    command: "x",
    accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
    detect: async () => ({ installed: true }),
    authStatus: async () => ({ loggedIn: true }),
    run: async () => ({ exitCode: 0 }),
    ask: async (req) => {
      reviewPrompts.push(req.prompt);
      const stray = /outside the scope/.test(req.prompt);
      return {
        data: stray
          ? {
              verdict: "request_changes",
              summary: "package.json changed for no reason.",
              comments: ["Revert package.json."],
            }
          : { verdict: "approve", summary: "Looks good.", comments: [] },
        costUsd: 0.02,
      };
    },
  };
  const store = new FileEventStore(mkdtempSync(join(tmpdir(), "orhoai-ev-")));
  const execute = createTaskExecutor({
    runId: "r1",
    store,
    worktrees: new WorktreeManager(repo, mkdtempSync(join(tmpdir(), "orhoai-home-"))),
    agents: [{ id: "worker", adapter: "fake", displayName: "Worker", role: "worker", permission: "auto" }],
    adapters: [worker],
    review: { adapter: lead },
  });
  const r = await new Scheduler({ runId: "r1", store, execute, limits: { concurrency: 1 }, tasks: [task()] }).run();

  const reasons = store
    .read("r1")
    .map((e) => e.event.reason)
    .filter(Boolean);
  assert.equal(r.status, "done", reasons.join("\n---\n"));
  assert.equal(r.tasks[0].attempts, 2);
  assert.match(reviewPrompts[0], /\+\{"debug":true\}/); // the lead saw the diff
  assert.match(workerPrompts[1], /Revert package\.json/); // the worker saw the comments
  assert.equal(git("show", "orhoai/r1/a:package.json"), "{}");
  const s = projectRun("r1", store.read("r1"));
  const statuses = store
    .read("r1")
    .filter((e) => e.event.type === "task.status")
    .map((e) => e.event.status);
  assert.deepEqual(statuses, ["running", "reviewing", "queued", "running", "reviewing", "done"]);
  assert.match(s.decisions.map((d) => d.message).join("\n"), /changes requested[\s\S]*approved/);
  assert.equal(Math.round(s.totalCostUsd * 100), 4);
});
