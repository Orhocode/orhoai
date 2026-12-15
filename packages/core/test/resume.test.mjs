import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunManager, projectRun } from "../dist/index.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const base = {
  command: "x",
  accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
  detect: async () => ({ installed: true }),
  authStatus: async () => ({ loggedIn: true }),
  models: async () => [],
};
const lead = {
  ...base,
  key: "fake-lead",
  displayName: "Lead",
  run: async () => ({ exitCode: 0 }),
  ask: async (req) => {
    if (req.prompt.includes("worth remembering")) return { data: { notes: [] } };
    const t = (id, deps = []) => ({
      id,
      title: id,
      brief: "b",
      scope: [],
      acceptance: [],
      dependsOn: deps,
      assignee: "w",
    });
    return { data: { reply: "Plan", plan: { goal: "g", tasks: [t("a"), t("b"), t("c", ["b"])] } } };
  },
};
const worker = (hangOn) => ({
  ...base,
  key: "fake-worker",
  displayName: "Worker",
  run: (req) => {
    const id = req.prompt.match(/## Task: (\w+)/)[1];
    if (id === hangOn) {
      writeFileSync(join(req.cwd, "half-done.txt"), "x");
      return new Promise(() => {}); // the app "dies" here
    }
    writeFileSync(join(req.cwd, `${id}.txt`), id);
    return Promise.resolve({ exitCode: 0 });
  },
});

test("an interrupted run resumes: done tasks stay, the running one restarts clean, then it integrates", async () => {
  const dir = tmp("orhoai-res-");
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "README.md"), "r\n");
  git("add", ".");
  git("commit", "-qm", "init");
  const home = tmp("orhoai-home-");
  const team = {
    lead: "fake-lead",
    workers: [{ id: "w", adapter: "fake-worker" }],
    review: false,
    approvals: false,
    concurrency: 1,
  };

  // First "app session": b hangs forever, as if the app quit while it ran.
  const first = new RunManager({ home, adapters: [lead, worker("b")] });
  const id = first.create({ goal: "Do it", repo: dir, team });
  await first.idle(id);
  first.approve(id);
  for (let i = 0; i < 200 && projectRun(id, first.events(id)).tasks.b.status !== "running"; i++)
    await new Promise((r) => setTimeout(r, 20));
  assert.equal(projectRun(id, first.events(id)).tasks.a.status, "done");

  // Second "app session" on the same folder.
  const second = new RunManager({ home, adapters: [lead, worker(undefined)] });
  assert.equal(second.summary(id).interrupted, true);
  assert.equal(second.list().find((r) => r.runId === id).interrupted, true);
  second.resume(id);
  assert.throws(() => second.resume(id), /not interrupted/);
  await new Promise((r) => setTimeout(r, 50));
  await second.idle(id);

  const s = projectRun(id, second.events(id));
  assert.equal(s.phase, "finished");
  assert.deepEqual(
    Object.values(s.tasks).map((t) => [t.id, t.status]),
    [
      ["a", "done"],
      ["b", "done"],
      ["c", "done"],
    ],
  );
  assert.ok(
    s.decisions.some((d) => /Resuming the interrupted run: restarting b; 1 task\(s\) already done/.test(d.message)),
  );
  const files = git("ls-tree", "--name-only", `orhoai/${id}/_integration`).split("\n");
  assert.deepEqual(files.sort(), ["README.md", "a.txt", "b.txt", "c.txt"]);
  assert.ok(!files.includes("half-done.txt"), "the interrupted attempt's edits were reverted");
  assert.equal(second.summary(id).interrupted, false);
  assert.ok(existsSync(dir));
});
