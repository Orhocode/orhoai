import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ApprovalBroker,
  FileEventStore,
  Orchestrator,
  PlanningSession,
  WorktreeManager,
  askedQuestion,
  normalizeTeam,
  projectRun,
  reportedIssues,
} from "../dist/index.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const workers = [
  { id: "maker", adapter: "fake", displayName: "Maker", role: "worker", permission: "full" },
  { id: "critic", adapter: "fake", displayName: "Critic", role: "worker", permission: "auto" },
];

async function setup(tasks, behave) {
  const dir = tmp("orhoai-film-");
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "README.md"), "r\n");
  git("add", ".");
  git("commit", "-qm", "init");
  const store = new FileEventStore(tmp("orhoai-ev-"));
  const lead = {
    key: "lead",
    displayName: "Lead",
    accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
    ask: async () => ({ data: { reply: "ok", plan: { goal: "g", tasks } } }),
  };
  await new PlanningSession({ runId: "r1", store, repo: dir, lead: { adapter: lead }, workers }).start("go");
  const calls = [];
  const worker = {
    key: "fake",
    displayName: "Fake",
    command: "x",
    accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
    detect: async () => ({ installed: true }),
    authStatus: async () => ({ loggedIn: true }),
    run: async (req, onOutput) => {
      const id = req.prompt.match(/## Task: (.+)/)[1];
      calls.push({ id, prompt: req.prompt, permission: req.permission });
      const out = behave(id, req, calls.filter((c) => c.id === id).length);
      writeFileSync(join(req.cwd, `${calls.length}.txt`), "x");
      onOutput(out ?? "done\n");
      return { exitCode: 0 };
    },
  };
  const broker = new ApprovalBroker(store);
  const orch = new Orchestrator({
    runId: "r1",
    store,
    worktrees: new WorktreeManager(dir, tmp("orhoai-home-")),
    workers,
    adapters: [worker],
    limits: { concurrency: 1 },
    questions: broker,
  });
  orch.approve();
  return { orch, store, broker, calls };
}

const t = (id, extra = {}) => ({
  id,
  title: id,
  brief: `do ${id}`,
  scope: [],
  acceptance: [],
  dependsOn: [],
  assignee: "maker",
  outputs: [],
  loop: null,
  ...extra,
});

async function waitForApproval(store) {
  for (let i = 0; i < 300; i++) {
    const s = projectRun("r1", store.read("r1"));
    if (s.approvals.length) return s.approvals[0];
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("no question asked");
}

test("a worker stops to ask the user and goes on with the answer, keeping its attempt", async () => {
  const { orch, store, broker, calls } = await setup([t("voice")], (id, req, n) =>
    n === 1
      ? "Rendered 3 of 9 lines.\nORHOAI-ASK: The free TTS quota ran out. Shall I wait, or will you add the rest?\n"
      : "all lines done\n",
  );
  const done = orch.execute();
  const q = await waitForApproval(store);
  assert.match(q.action, /^voice asks: The free TTS quota ran out/);
  assert.equal(projectRun("r1", store.read("r1")).tasks.voice.status, "needs-human");
  broker.resolve("r1", q.id, { approved: true, note: "I put lines 4-9 in audio/vo/." });
  const out = await done;
  assert.equal(out.status, "done");
  assert.match(
    calls[1].prompt,
    /The user answered your questions[\s\S]*Q: The free TTS quota ran out[\s\S]*A: I put lines 4-9 in audio\/vo\//,
  );
  assert.equal(projectRun("r1", store.read("r1")).tasks.voice.attempts, 1, "the question did not use up an attempt");
  assert.match(calls[0].prompt, /the word ORHOAI-ASK, a colon, a space and your question/);
  assert.equal(askedQuestion(calls[0].prompt), undefined, "an echoed prompt is not a question");
  assert.equal(calls[0].permission, "full");
});

test("declining a question stops the task: no retry, no hand-over", async () => {
  const { orch, store, broker, calls } = await setup([t("voice")], () => "ORHOAI-ASK: Pay for a TTS service?\n");
  const done = orch.execute();
  const q = await waitForApproval(store);
  broker.resolve("r1", q.id, { approved: false, note: "Never pay." });
  const out = await done;
  assert.equal(out.status, "failed");
  assert.equal(calls.length, 1);
  const s = projectRun("r1", store.read("r1"));
  assert.equal(s.tasks.voice.attempts, 1);
  assert.equal(s.tasks.voice.assignee, "maker", "not handed over");
});

test("a looping critic adds fix rounds until clean, and later tasks wait for the last round", async () => {
  const { orch, store, calls } = await setup(
    [
      t("draft"),
      t("critique", { assignee: "critic", dependsOn: ["draft"], loop: { fixer: "maker", maxRounds: 3 } }),
      t("final", { dependsOn: ["critique"] }),
    ],
    (id, req) => {
      if (id.startsWith("critique"))
        return `notes written\nORHOAI-ISSUES: ${/round 2, after fixes/.test(req.prompt) ? 0 : 2}\n`;
      return "ok\n";
    },
  );
  const out = await orch.execute();
  assert.equal(out.status, "done");
  assert.deepEqual(
    calls.map((c) => c.id),
    ["draft", "critique", "Fix: critique (round 1)", "critique", "final"],
  );
  const s = projectRun("r1", store.read("r1"));
  assert.deepEqual(Object.keys(s.tasks), ["draft", "critique", "final", "critique-fix1", "critique-r2"]);
  assert.deepEqual(s.tasks.final.dependsOn, ["critique-r2"]);
  assert.equal(s.tasks["critique-fix1"].assignee, "maker");
  assert.equal(s.tasks["critique-r2"].round, 2);
  assert.match(calls[2].prompt, /found 2 problem\(s\)[\s\S]*ORHOAI-ISSUES: 2/);
  assert.match(calls[3].prompt, /round 2, after fixes[\s\S]*the word ORHOAI-ISSUES, a colon/);
  assert.equal(reportedIssues(calls[3].prompt), undefined, "an echoed prompt is not a report");
  assert.ok(
    s.decisions.some((d) =>
      /critique found 2 problem\(s\): maker fixes them \(critique-fix1\), then critique-r2 checks again/.test(
        d.message,
      ),
    ),
  );
  assert.ok(s.decisions.some((d) => /critique-r2: no problems left after 2 round\(s\)/.test(d.message)));
});

test("the loop stops at maxRounds", async () => {
  const { orch, store } = await setup(
    [t("critique", { assignee: "critic", loop: { fixer: "maker", maxRounds: 2 } })],
    (id) => (id.startsWith("critique") ? "ORHOAI-ISSUES: 1\n" : "ok\n"),
  );
  const out = await orch.execute();
  assert.equal(out.status, "done");
  const s = projectRun("r1", store.read("r1"));
  assert.ok(s.tasks["critique-r2"]);
  assert.ok(!s.tasks["critique-r3"]);
  assert.ok(
    s.decisions.some((d) =>
      /critique-r2 still finds 1 problem\(s\) after 2 round\(s\); the loop stops/.test(d.message),
    ),
  );
});

test("markers, team settings", () => {
  assert.equal(askedQuestion("x\nORHOAI-ASK: first\nmore\n  orhoai-ask: second?  \n"), "second?");
  assert.equal(askedQuestion("nothing"), undefined);
  // Codex echoes its instructions before working: an old-style example line must not count.
  assert.equal(askedQuestion("user\n    ORHOAI-ASK: <your question>\n...\nTamamlandı."), undefined);
  assert.equal(
    askedQuestion("ORHOAI-ASK: <soru>.\nORHOAI-ASK: Kota bitti, bekleyeyim mi?"),
    "Kota bitti, bekleyeyim mi?",
  );
  assert.equal(reportedIssues("ORHOAI-ISSUES: 3\nORHOAI-ISSUES: 0"), 0);
  assert.equal(reportedIssues("no marker"), undefined);
  const opts = { adapters: ["claude-code"], leadCapable: ["claude-code"] };
  const ok = normalizeTeam(
    { workers: [{ id: "a", adapter: "claude-code", commands: "all" }], taskTimeoutMinutes: 90 },
    opts,
  );
  assert.equal(ok.team.workers[0].commands, "all");
  assert.equal(ok.team.taskTimeoutMinutes, 90);
  assert.match(
    normalizeTeam({ workers: [{ id: "a", adapter: "claude-code" }], taskTimeoutMinutes: 0.5 }, opts).errors[0],
    /taskTimeoutMinutes/,
  );
});
