import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileEventStore, applyEvent, emptyRun, projectRun } from "../dist/index.js";

const at = "2026-12-15T00:00:00.000Z";
const store = () => new FileEventStore(mkdtempSync(join(tmpdir(), "orhoai-ev-")));

const task = (id, deps = []) => ({
  id,
  runId: "r1",
  title: id,
  brief: "",
  scope: [],
  acceptance: [],
  dependsOn: deps,
  status: "draft",
  attempts: 0,
  maxAttempts: 3,
});

function seedRun(s) {
  s.append("r1", { type: "run.created", runId: "r1", goal: "Add login page", at });
  s.append("r1", {
    type: "plan.proposed",
    runId: "r1",
    plan: { runId: "r1", goal: "Add login page", tasks: [task("t1"), task("t2", ["t1"])] },
    at,
  });
  s.append("r1", { type: "plan.approved", runId: "r1", at });
}

test("appends with gap-free sequence numbers and reads back", () => {
  const s = store();
  seedRun(s);
  const ev = s.read("r1");
  assert.deepEqual(
    ev.map((e) => e.seq),
    [1, 2, 3],
  );
  assert.deepEqual(
    s.read("r1", 2).map((e) => e.seq),
    [3],
  );
  assert.deepEqual(s.runs(), ["r1"]);
});

test("sequence continues after reopening the store (crash/restart)", () => {
  const s = store();
  seedRun(s);
  const reopened = new FileEventStore(s.dir);
  assert.equal(reopened.append("r1", { type: "lead.decision", runId: "r1", message: "go", at }).seq, 4);
});

test("a torn last line is skipped", () => {
  const s = store();
  seedRun(s);
  appendFileSync(join(s.dir, "r1.jsonl"), '{"runId":"r1","seq":4,"ev');
  assert.equal(s.read("r1").length, 3);
});

test("subscribers receive appended events", () => {
  const s = store();
  const got = [];
  const off = s.subscribe((e) => got.push(e.seq));
  seedRun(s);
  off();
  s.append("r1", { type: "lead.decision", runId: "r1", message: "x", at });
  assert.deepEqual(got, [1, 2, 3]);
});

test("rejects run ids that could escape the directory", () => {
  assert.throws(() => store().append("../evil", { type: "plan.approved", runId: "x", at }), /Invalid run id/);
});

test("projection rebuilds run state from events", () => {
  const s = store();
  seedRun(s);
  s.append("r1", { type: "task.status", taskId: "t1", status: "running", at });
  s.append("r1", { type: "agent.output", taskId: "t1", agentId: "codex", chunk: "hello ", at });
  s.append("r1", { type: "agent.output", taskId: "t1", agentId: "codex", chunk: "world", at });
  s.append("r1", { type: "agent.usage", agentId: "codex", inputTokens: 100, outputTokens: 20, costUsd: 0.01, at });
  s.append("r1", { type: "approval.requested", id: "a1", runId: "r1", action: "push", detail: "origin main", at });
  s.append("r1", { type: "lead.decision", runId: "r1", message: "t1 to Codex", at });

  const r = projectRun("r1", s.read("r1"));
  assert.equal(r.goal, "Add login page");
  assert.equal(r.phase, "running");
  assert.equal(r.tasks.t1.status, "running");
  assert.equal(r.tasks.t1.attempts, 1);
  assert.equal(r.tasks.t2.status, "queued");
  assert.equal(r.output.t1, "hello world");
  assert.equal(r.usage.codex.inputTokens, 100);
  assert.equal(r.approvals.length, 1);
  assert.equal(r.lastSeq, 9);

  s.append("r1", { type: "approval.resolved", id: "a1", approved: true, at });
  s.append("r1", { type: "task.status", taskId: "t1", status: "done", at });
  s.append("r1", { type: "task.status", taskId: "t2", status: "failed", at });
  const done = projectRun("r1", s.read("r1"));
  assert.equal(done.approvals.length, 0);
  assert.equal(done.phase, "finished");
});

test("incremental apply equals full replay and ignores duplicates", () => {
  const s = store();
  seedRun(s);
  s.append("r1", { type: "task.status", taskId: "t1", status: "running", at });
  const events = s.read("r1");
  const live = emptyRun("r1");
  for (const e of events) applyEvent(live, e);
  applyEvent(live, events[3]); // duplicate delivery
  assert.deepEqual(live, projectRun("r1", events));
});
