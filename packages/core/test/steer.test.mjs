import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunManager, buildSteerPrompt, projectRun } from "../dist/index.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const base = {
  command: "x",
  accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
  detect: async () => ({ installed: true }),
  authStatus: async () => ({ loggedIn: true }),
  models: async () => [],
};
const t = (id, deps = []) => ({
  id,
  title: id,
  brief: `do ${id}`,
  scope: [],
  acceptance: [],
  dependsOn: deps,
  assignee: "w",
});

function setup(steerAnswer) {
  const dir = tmp("orhoai-steer-");
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "README.md"), "r\n");
  git("add", ".");
  git("commit", "-qm", "init");
  const steerPrompts = [];
  const lead = {
    ...base,
    key: "fake-lead",
    displayName: "Lead",
    run: async () => ({ exitCode: 0 }),
    ask: async (req) => {
      if (req.prompt.includes("worth remembering")) return { data: { notes: [] } };
      if (req.prompt.includes("The user just wrote to you")) {
        steerPrompts.push(req.prompt);
        return { data: steerAnswer };
      }
      return { data: { reply: "Plan", plan: { goal: "g", tasks: [t("a"), t("b", ["a"])] } } };
    },
  };
  let release;
  const gate = new Promise((r) => (release = r));
  const prompts = {};
  const worker = {
    ...base,
    key: "fake-worker",
    displayName: "Worker",
    run: async (req) => {
      const id = req.prompt.match(/## Task: (\w+)/)[1];
      prompts[id] = req.prompt;
      if (id === "a") await Promise.race([gate, new Promise((r) => req.signal?.addEventListener("abort", r))]);
      if (req.signal?.aborted) return { exitCode: 1 };
      writeFileSync(join(req.cwd, `${id}.txt`), id);
      return { exitCode: 0 };
    },
  };
  const m = new RunManager({ home: tmp("orhoai-home-"), adapters: [lead, worker] });
  const team = { lead: "fake-lead", workers: [{ id: "w", adapter: "fake-worker" }], review: false, approvals: false };
  return { m, dir, git, release, prompts, steerPrompts, team };
}

async function startAndWaitForA(m, team, dir) {
  const id = m.create({ goal: "Do it", repo: dir, team });
  await m.idle(id);
  m.approve(id);
  for (let i = 0; i < 200 && projectRun(id, m.events(id)).tasks.a?.status !== "running"; i++)
    await new Promise((r) => setTimeout(r, 20));
  return id;
}

const waitFor = async (fn) => {
  for (let i = 0; i < 300 && !fn(); i++) await new Promise((r) => setTimeout(r, 20));
};

test("while workers run, the lead changes a waiting task, adds one, and refuses to change a running one", async () => {
  const ctx = setup({
    reply: "Done.",
    actions: [
      { type: "update_task", taskId: "b", brief: "do b, and write it in CAPITALS" },
      { type: "add_task", task: { ...t("c", ["a"]), brief: "do c" } },
      { type: "update_task", taskId: "a", brief: "nope" },
    ],
  });
  const id = await startAndWaitForA(ctx.m, ctx.team, ctx.dir);
  ctx.m.send(id, "Also add c, and make b shout.");
  assert.throws(() => ctx.m.send(id, "again"), /still answering/);
  await waitFor(() => projectRun(id, ctx.m.events(id)).messages.at(-1).role === "lead");
  let s = projectRun(id, ctx.m.events(id));
  assert.match(s.messages.at(-1).text, /^Done\.\n\n⚠️ Could not update task a: a has already started/);
  assert.equal(s.tasks.c.status, "queued");
  assert.equal(s.tasks.b.brief, "do b, and write it in CAPITALS");
  assert.match(ctx.steerPrompts[0], /`a` \[running\][\s\S]*`b` \[queued\][\s\S]*The user now says\nAlso add c/);

  ctx.release();
  await new Promise((r) => setTimeout(r, 50));
  await ctx.m.idle(id);
  s = projectRun(id, ctx.m.events(id));
  assert.deepEqual(
    Object.values(s.tasks).map((x) => [x.id, x.status]),
    [
      ["a", "done"],
      ["b", "done"],
      ["c", "done"],
    ],
  );
  assert.match(ctx.prompts.b, /CAPITALS/);
  assert.deepEqual(ctx.git("ls-tree", "--name-only", `orhoai/${id}/_integration`).split("\n").sort(), [
    "README.md",
    "a.txt",
    "b.txt",
    "c.txt",
  ]);
});

test("the lead stops a running task and what depends on it", async () => {
  const ctx = setup({ reply: "Stopped a.", actions: [{ type: "cancel_task", taskId: "a", reason: "not needed" }] });
  const id = await startAndWaitForA(ctx.m, ctx.team, ctx.dir);
  ctx.m.send(id, "Stop a, we don't need it.");
  await new Promise((r) => setTimeout(r, 50));
  await ctx.m.idle(id);
  const s = projectRun(id, ctx.m.events(id));
  assert.equal(s.tasks.a.status, "cancelled");
  assert.equal(s.tasks.b.status, "cancelled");
  assert.ok(s.decisions.some((d) => d.message === "Stopped a."));
  assert.equal(s.messages.at(-1).text, "Stopped a.");
});

test("buildSteerPrompt lists what the lead can do", () => {
  const p = buildSteerPrompt(
    { goal: "g", tasks: {}, decisions: [], messages: [] },
    [{ id: "w", adapter: "x", displayName: "W" }],
    "hi",
  );
  assert.match(p, /cancel_task[\s\S]*update_task[\s\S]*add_task/);
});
