import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AccountFailover,
  AccountStore,
  DEFAULT_ACCOUNT,
  FileEventStore,
  Scheduler,
  WorktreeManager,
  createTaskExecutor,
  isLimitError,
  projectRun,
  quotaExhausted,
} from "../dist/index.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));

/** An isolated-account agent. `full` = config dirs whose quota is used up. */
function agent(full, onRun) {
  const used = (env) => (full.has(env.FAKE_HOME ?? "default") ? 100 : 10);
  return {
    key: "fake",
    displayName: "Fake",
    command: "fake",
    accounts: { mode: "isolated", envVar: "FAKE_HOME", loginCommand: [], logoutCommand: [] },
    detect: async () => ({ installed: true }),
    authStatus: async () => ({ loggedIn: true }),
    models: async () => [],
    quota: async (env = {}) => ({ windows: [{ label: "5 hours", usedPercent: used(env) }] }),
    run: async (req, onOutput) => onRun(req, onOutput),
  };
}

test("isLimitError and quotaExhausted", () => {
  assert.ok(isLimitError("Error: You've hit your usage limit. Try again at 5pm."));
  assert.ok(isLimitError("429 Too Many Requests"));
  assert.ok(isLimitError("RESOURCE_EXHAUSTED: quota"));
  assert.ok(!isLimitError("tests failed: expected 3 to equal 4"));
  assert.ok(quotaExhausted({ windows: [{ label: "x", usedPercent: 100 }] }));
  assert.ok(!quotaExhausted({ windows: [{ label: "x", usedPercent: 99 }] }));
  assert.ok(!quotaExhausted(undefined));
});

test("switchFrom skips accounts with no quota left and makes the next one active", async () => {
  const accounts = new AccountStore(tmp("orhoai-acc-"));
  const a = agent(new Set(), () => ({ exitCode: 0 }));
  const one = accounts.add(a, "one");
  const two = accounts.add(a, "two");
  const fo = new AccountFailover(accounts);
  const full = new Set([accounts.dir(one)]);
  a.quota = async (env = {}) => ({ windows: [{ label: "w", usedPercent: full.has(env.FAKE_HOME) ? 100 : 0 }] });
  const tried = new Set();
  assert.equal(await fo.switchFrom(a, tried), two.id, "default -> one is full -> two");
  assert.equal(accounts.activeId("fake"), two.id);
  assert.equal(await fo.switchFrom(a, tried), undefined, "nothing left");
  const single = { ...a, accounts: { mode: "single", loginCommand: [], logoutCommand: [] } };
  assert.deepEqual(fo.candidates(single), []);
  assert.equal(DEFAULT_ACCOUNT, "default");
});

test("a worker that hits its limit is rerun on another account", async () => {
  const dir = tmp("orhoai-fo-");
  const git = (...x) => execFileSync("git", x, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "README.md"), "demo\n");
  git("add", ".");
  git("commit", "-qm", "init");

  const home = tmp("orhoai-home-");
  const accounts = new AccountStore(home);
  const envs = [];
  const a = agent(new Set(), (req, onOutput) => {
    envs.push(req.env.FAKE_HOME ?? "default");
    if (!req.env.FAKE_HOME) {
      onOutput("Error: usage limit reached for this account\n");
      return { exitCode: 1 };
    }
    writeFileSync(join(req.cwd, "ok.txt"), "ok\n");
    return { exitCode: 0 };
  });
  const backup = accounts.add(a, "backup");
  const store = new FileEventStore(tmp("orhoai-ev-"));
  const execute = createTaskExecutor({
    runId: "r1",
    store,
    worktrees: new WorktreeManager(dir, home),
    agents: [{ id: "worker", adapter: "fake", displayName: "Worker", role: "worker", permission: "auto" }],
    adapters: [a],
    accounts,
  });
  const s = new Scheduler({
    runId: "r1",
    store,
    execute,
    limits: { concurrency: 1 },
    tasks: [
      {
        id: "a",
        runId: "r1",
        title: "A",
        brief: "b",
        scope: [],
        acceptance: [],
        dependsOn: [],
        assignee: "worker",
        status: "queued",
        attempts: 0,
        maxAttempts: 1,
      },
    ],
  });
  const r = await s.run();
  assert.equal(r.status, "done", "succeeds within one attempt");
  assert.deepEqual(envs, ["default", accounts.dir(backup)]);
  assert.equal(accounts.activeId("fake"), backup.id);
  const state = projectRun("r1", store.read("r1"));
  assert.ok(state.decisions.some((d) => /switched to account "backup"/.test(d.message)));
});

test("the lead switches accounts when planning hits a usage limit", async () => {
  const { PlanningSession } = await import("../dist/index.js");
  const accounts = new AccountStore(tmp("orhoai-acc-"));
  const calls = [];
  const lead = {
    ...agent(new Set(), () => ({ exitCode: 0 })),
    ask: async (req) => {
      calls.push(req.env.FAKE_HOME ?? "default");
      if (!req.env.FAKE_HOME) throw new Error("Claude Code returned no structured answer: You've hit your usage limit");
      return { data: { reply: "What should it do?", plan: null } };
    },
  };
  const spare = accounts.add(lead, "spare");
  const store = new FileEventStore(tmp("orhoai-ev-"));
  const session = new PlanningSession({
    runId: "r1",
    store,
    repo: ".",
    lead: { adapter: lead, accounts },
    workers: [{ id: "w", adapter: "fake", displayName: "W", role: "worker", permission: "auto" }],
  });
  const r = await session.start("Build it");
  assert.equal(r.reply, "What should it do?");
  assert.deepEqual(calls, ["default", accounts.dir(spare)]);
  const state = projectRun("r1", store.read("r1"));
  assert.ok(state.decisions.some((d) => /lead switched to account "spare"/.test(d.message)));
});

test("a non-limit lead error is not retried on another account", async () => {
  const { withAccountFailover } = await import("../dist/index.js");
  const accounts = new AccountStore(tmp("orhoai-acc-"));
  const a = agent(new Set(), () => ({ exitCode: 0 }));
  accounts.add(a, "spare");
  let n = 0;
  await assert.rejects(
    withAccountFailover(
      a,
      accounts,
      async () => {
        n++;
        throw new Error("Expected JSON output, got: nonsense");
      },
      () => {},
    ),
    /Expected JSON/,
  );
  assert.equal(n, 1);
});
