import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileEventStore, Scheduler, pickTasks, projectRun, validateTaskGraph } from "../dist/index.js";

const task = (id, { deps = [], agent = "codex", max = 3 } = {}) => ({
  id,
  runId: "r1",
  title: id,
  brief: "",
  scope: [],
  acceptance: [],
  dependsOn: deps,
  assignee: agent,
  status: "queued",
  attempts: 0,
  maxAttempts: max,
});
const store = () => new FileEventStore(mkdtempSync(join(tmpdir(), "orhoai-sch-")));
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

test("validates unknown dependencies and cycles", () => {
  assert.throws(() => validateTaskGraph([task("a", { deps: ["x"] })]), /unknown task x/);
  assert.throws(() => validateTaskGraph([task("a", { deps: ["b"] }), task("b", { deps: ["a"] })]), /cycle/);
  validateTaskGraph([task("a"), task("b", { deps: ["a"] })]);
});

test("pickTasks respects global and per-agent limits in plan order", () => {
  const ts = [task("a"), task("b"), task("c", { agent: "claude" }), task("d")];
  assert.deepEqual(
    pickTasks(ts, { concurrency: 2 }).map((t) => t.id),
    ["a", "b"],
  );
  assert.deepEqual(
    pickTasks(ts, { concurrency: 3, perAgent: { codex: 1 } }).map((t) => t.id),
    ["a", "c"],
  );
  ts[0].status = "running";
  assert.deepEqual(
    pickTasks(ts, { concurrency: 2, perAgent: { codex: 1 } }).map((t) => t.id),
    ["c"],
  );
});

test("runs dependencies in order and parallelises independent tasks", async () => {
  const order = [];
  let running = 0,
    peak = 0;
  const s = new Scheduler({
    runId: "r1",
    store: store(),
    limits: { concurrency: 2 },
    tasks: [task("a"), task("b"), task("c", { deps: ["a", "b"] })],
    execute: async (t) => {
      running++;
      peak = Math.max(peak, running);
      order.push(`start ${t.id}`);
      await tick();
      order.push(`end ${t.id}`);
      running--;
      return { ok: true };
    },
  });
  const r = await s.run();
  assert.equal(r.status, "done");
  assert.equal(peak, 2);
  assert.ok(order.indexOf("start c") > order.indexOf("end a"));
  assert.ok(order.indexOf("start c") > order.indexOf("end b"));
});

test("never exceeds the concurrency limit", async () => {
  let running = 0,
    peak = 0;
  const s = new Scheduler({
    runId: "r1",
    store: store(),
    limits: { concurrency: 3 },
    tasks: Array.from({ length: 10 }, (_, i) => task(`t${i}`)),
    execute: async () => {
      running++;
      peak = Math.max(peak, running);
      await tick();
      running--;
      return { ok: true };
    },
  });
  assert.equal((await s.run()).status, "done");
  assert.equal(peak, 3);
});

test("retries with the previous failure reason, then succeeds", async () => {
  const seen = [];
  const st = store();
  const s = new Scheduler({
    runId: "r1",
    store: st,
    limits: { concurrency: 1 },
    tasks: [task("a")],
    execute: async (_t, { attempt, previousFailure }) => {
      seen.push([attempt, previousFailure]);
      return attempt < 3 ? { ok: false, reason: `tests failed #${attempt}` } : { ok: true };
    },
  });
  const r = await s.run();
  assert.equal(r.status, "done");
  assert.deepEqual(seen, [
    [1, undefined],
    [2, "tests failed #1"],
    [3, "tests failed #2"],
  ]);
  assert.equal(r.tasks[0].attempts, 3);
  const statuses = st.read("r1").map((e) => e.event.status);
  assert.deepEqual(statuses, ["running", "queued", "running", "queued", "running", "done"]);
});

test("a task that runs out of attempts fails and cancels its dependents, others finish", async () => {
  const s = new Scheduler({
    runId: "r1",
    store: store(),
    limits: { concurrency: 2 },
    tasks: [
      task("bad", { max: 2 }),
      task("child", { deps: ["bad"] }),
      task("grandchild", { deps: ["child"] }),
      task("other"),
    ],
    execute: async (t) => (t.id === "bad" ? { ok: false, reason: "boom" } : { ok: true }),
  });
  const r = await s.run();
  const by = Object.fromEntries(r.tasks.map((t) => [t.id, t]));
  assert.equal(r.status, "failed");
  assert.equal(by.bad.status, "failed");
  assert.equal(by.bad.attempts, 2);
  assert.equal(by.child.status, "cancelled");
  assert.equal(by.grandchild.status, "cancelled");
  assert.equal(by.other.status, "done");
});

test("a thrown error counts as a failed attempt", async () => {
  const s = new Scheduler({
    runId: "r1",
    store: store(),
    limits: { concurrency: 1 },
    tasks: [task("a", { max: 1 })],
    execute: async () => {
      throw new Error("adapter crashed");
    },
  });
  const r = await s.run();
  assert.equal(r.tasks[0].status, "failed");
});

test("cancel aborts running attempts and cancels the rest", async () => {
  let aborted = false;
  const s = new Scheduler({
    runId: "r1",
    store: store(),
    limits: { concurrency: 1 },
    tasks: [task("a"), task("b", { deps: ["a"] })],
    execute: (_t, { signal }) =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => {
          aborted = true;
          resolve({ ok: false, reason: "aborted" });
        });
      }),
  });
  const p = s.run();
  await tick(10);
  s.cancel();
  const r = await p;
  assert.equal(r.status, "cancelled");
  assert.ok(aborted);
  assert.deepEqual(
    r.tasks.map((t) => t.status),
    ["cancelled", "cancelled"],
  );
});

test("the event log projects to the same state the scheduler ended with", async () => {
  const st = store();
  const at = "2026-12-15T00:00:00.000Z";
  const tasks = [task("a", { max: 2 }), task("b", { deps: ["a"] })].map((t) => ({ ...t, status: "draft" }));
  st.append("r1", { type: "plan.proposed", runId: "r1", plan: { runId: "r1", goal: "g", tasks }, at });
  st.append("r1", { type: "plan.approved", runId: "r1", at });
  const s = new Scheduler({
    runId: "r1",
    store: st,
    limits: { concurrency: 2 },
    tasks: tasks.map((t) => ({ ...t, status: "queued" })),
    execute: async (t, { attempt }) => (t.id === "a" && attempt === 1 ? { ok: false, reason: "flaky" } : { ok: true }),
  });
  const r = await s.run();
  const p = projectRun("r1", st.read("r1"));
  assert.equal(p.phase, "finished");
  for (const t of r.tasks) {
    assert.equal(p.tasks[t.id].status, t.status);
    assert.equal(p.tasks[t.id].attempts, t.attempts);
  }
  assert.equal(p.tasks.a.attempts, 2);
});
