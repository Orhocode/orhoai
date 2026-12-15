import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FileEventStore,
  Scheduler,
  WorktreeManager,
  buildWorkerPrompt,
  createTaskExecutor,
  projectRun,
} from "../dist/index.js";

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "orhoai-exec-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "README.md"), "demo\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return { dir, git };
}

/** A fake agent: `behave(prompt, cwd)` decides what it writes. */
const fakeAdapter = (behave) => ({
  key: "fake",
  displayName: "Fake",
  command: "fake",
  accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
  detect: async () => ({ installed: true }),
  authStatus: async () => ({ loggedIn: true }),
  run: async (req, onOutput) => {
    onOutput(`working in ${req.cwd}\n`);
    behave(req.prompt, req.cwd);
    return { exitCode: 0 };
  },
});

const task = (id, extra = {}) => ({
  id,
  runId: "r1",
  title: `Task ${id}`,
  brief: "Create the file.",
  scope: [],
  acceptance: [],
  dependsOn: [],
  assignee: "worker",
  status: "queued",
  attempts: 0,
  maxAttempts: 3,
  ...extra,
});
const profile = (permission = "auto") => [
  { id: "worker", adapter: "fake", displayName: "Worker", role: "worker", permission },
];
const checkFile = (name, content) =>
  `node -e "const f=require('fs');process.exit(f.existsSync('${name}')&&f.readFileSync('${name}','utf8').trim()==='${content}'?0:1)"`;

test("worker prompt carries scope, acceptance and the previous failure", () => {
  const p = buildWorkerPrompt(task("a", { scope: ["src/**"], acceptance: ["pnpm test"] }), "tests failed");
  assert.match(p, /src\/\*\*/);
  assert.match(p, /pnpm test/);
  assert.match(p, /previous attempt failed[\s\S]*tests failed/);
});

test("end to end: worktree, agent, gate, commit on the task branch", async () => {
  const { dir, git } = repo();
  const store = new FileEventStore(mkdtempSync(join(tmpdir(), "orhoai-ev-")));
  const worktrees = new WorktreeManager(dir, mkdtempSync(join(tmpdir(), "orhoai-home-")));
  const execute = createTaskExecutor({
    runId: "r1",
    store,
    worktrees,
    agents: profile(),
    adapters: [fakeAdapter((_p, cwd) => writeFileSync(join(cwd, "hello.txt"), "hello\n"))],
  });
  const s = new Scheduler({
    runId: "r1",
    store,
    execute,
    limits: { concurrency: 2 },
    tasks: [task("a", { acceptance: [checkFile("hello.txt", "hello")] })],
  });
  const r = await s.run();
  assert.equal(r.status, "done");
  assert.match(git("log", "-1", "--format=%an %s", "orhoai/r1/a"), /^OrhoAI Worker Task a/);
  assert.equal(git("show", "orhoai/r1/a:hello.txt").trim(), "hello");
  assert.equal(git("status", "--porcelain"), "", "user checkout untouched");
  const state = projectRun("r1", store.read("r1"));
  assert.match(state.output.a, /\$ node -e/);
  assert.ok(state.decisions.length >= 1);
});

test("a failing gate is retried with its output, and the agent fixes it", async () => {
  const { dir, git } = repo();
  const store = new FileEventStore(mkdtempSync(join(tmpdir(), "orhoai-ev-")));
  const worktrees = new WorktreeManager(dir, mkdtempSync(join(tmpdir(), "orhoai-home-")));
  const prompts = [];
  const execute = createTaskExecutor({
    runId: "r1",
    store,
    worktrees,
    agents: profile(),
    adapters: [
      fakeAdapter((prompt, cwd) => {
        prompts.push(prompt);
        // First attempt writes the wrong content; after seeing the failure it fixes it.
        writeFileSync(join(cwd, "hello.txt"), prompt.includes("previous attempt failed") ? "hello\n" : "helo\n");
      }),
    ],
  });
  const s = new Scheduler({
    runId: "r1",
    store,
    execute,
    limits: { concurrency: 1 },
    tasks: [task("a", { acceptance: [checkFile("hello.txt", "hello")] })],
  });
  const r = await s.run();
  assert.equal(r.status, "done");
  assert.equal(r.tasks[0].attempts, 2);
  assert.match(prompts[1], /exited with code 1/);
  assert.equal(git("show", "orhoai/r1/a:hello.txt").trim(), "hello");
  const statuses = store
    .read("r1")
    .filter((e) => e.event.type === "task.status")
    .map((e) => e.event.status);
  assert.deepEqual(statuses, ["running", "verifying", "queued", "running", "verifying", "done"]);
});

test("a read-only agent that writes files fails and its changes are reverted", async () => {
  const { dir } = repo();
  const store = new FileEventStore(mkdtempSync(join(tmpdir(), "orhoai-ev-")));
  const worktrees = new WorktreeManager(dir, mkdtempSync(join(tmpdir(), "orhoai-home-")));
  const execute = createTaskExecutor({
    runId: "r1",
    store,
    worktrees,
    agents: profile("read-only"),
    adapters: [fakeAdapter((_p, cwd) => writeFileSync(join(cwd, "sneaky.txt"), "x"))],
  });
  const s = new Scheduler({
    runId: "r1",
    store,
    execute,
    limits: { concurrency: 1 },
    tasks: [task("a", { maxAttempts: 1 })],
  });
  const r = await s.run();
  assert.equal(r.tasks[0].status, "failed");
  const reason = store
    .read("r1")
    .map((e) => e.event)
    .find((e) => e.status === "failed").reason;
  assert.match(reason, /Read-only agent changed files \(reverted\): sneaky\.txt/);
});

test("unknown assignee fails clearly", async () => {
  const { dir } = repo();
  const store = new FileEventStore(mkdtempSync(join(tmpdir(), "orhoai-ev-")));
  const execute = createTaskExecutor({
    runId: "r1",
    store,
    worktrees: new WorktreeManager(dir, mkdtempSync(join(tmpdir(), "orhoai-home-"))),
    agents: profile(),
    adapters: [],
  });
  const res = await execute(task("a"), { attempt: 1, signal: new AbortController().signal });
  assert.equal(res.ok, false);
  assert.match(res.reason, /No adapter "fake"/);
});
