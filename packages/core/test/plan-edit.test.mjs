import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunManager, describePlanEdit, projectRun } from "../dist/index.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const base = {
  command: "x",
  accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
  detect: async () => ({ installed: true }),
  authStatus: async () => ({ loggedIn: true }),
  models: async () => [],
  run: async () => ({ exitCode: 0 }),
};
const prompts = [];
const lead = {
  ...base,
  key: "fake-lead",
  displayName: "Lead",
  ask: async (req) => {
    prompts.push(req.prompt);
    const t = (id, deps = []) => ({
      id,
      title: id,
      brief: "b",
      scope: [],
      acceptance: [],
      dependsOn: deps,
      assignee: "w",
    });
    return { data: { reply: "Plan", plan: { goal: "g", tasks: [t("a"), t("b", ["a"])] } } };
  },
};
const worker = { ...base, key: "fake-worker", displayName: "Worker" };

test("the user edits the plan; bad edits are refused; the lead sees the edit", async () => {
  const m = new RunManager({ home: tmp("orhoai-home-"), adapters: [lead, worker] });
  const team = {
    lead: "fake-lead",
    workers: [
      { id: "w", adapter: "fake-worker" },
      { id: "v", adapter: "fake-worker" },
    ],
  };
  const id = m.create({ goal: "Do it", team });
  await m.idle(id);
  const s0 = projectRun(id, m.events(id));
  const tasks = s0.plan.tasks.map(({ id, title, brief, scope, acceptance, dependsOn, assignee }) => ({
    id,
    title,
    brief,
    scope,
    acceptance,
    dependsOn,
    assignee,
  }));

  const bad = m.editPlan(id, {
    goal: "g",
    tasks: [...tasks, { ...tasks[0], id: "c", dependsOn: ["zzz"], assignee: "nobody" }],
  });
  assert.match(bad.errors.join(" | "), /"nobody", which is not a worker/);
  assert.equal(projectRun(id, m.events(id)).plan.tasks.length, 2, "nothing saved");

  const edited = [
    { ...tasks[0], brief: "Write a with tests.", assignee: "v", acceptance: ["npm test"] },
    {
      id: "docs",
      title: "Docs",
      brief: "README",
      scope: ["README.md"],
      acceptance: [],
      dependsOn: ["a"],
      assignee: "w",
    },
  ];
  assert.deepEqual(m.editPlan(id, { goal: "", tasks: edited }).errors, []);
  const s = projectRun(id, m.events(id));
  assert.deepEqual(Object.keys(s.tasks), ["a", "docs"]);
  assert.equal(s.tasks.a.assignee, "v");
  assert.equal(s.tasks.a.status, "draft");
  assert.match(s.messages.at(-1).text, /edited the plan by hand: added docs; removed b; changed a/);

  m.send(id, "Looks good?");
  await new Promise((r) => setTimeout(r, 30));
  await m.idle(id);
  assert.match(prompts.at(-1), /Write a with tests\.[\s\S]*"docs"[\s\S]*edited the plan by hand/);

  m.approve(id);
  assert.match(m.editPlan(id, { goal: "", tasks: edited }).errors[0], /already approved|still answering/);
});

test("describePlanEdit", () => {
  assert.equal(describePlanEdit([{ id: "a", title: "x" }], [{ id: "a", title: "x" }]), "no changes");
});
