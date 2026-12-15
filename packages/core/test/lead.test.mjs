import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FileEventStore,
  Orchestrator,
  PlanningSession,
  WorktreeManager,
  buildLeadPrompt,
  normalizePlan,
  projectRun,
} from "../dist/index.js";

const workers = [
  { id: "builder", adapter: "fake", displayName: "Builder", role: "worker", permission: "auto" },
  { id: "tester", adapter: "fake", displayName: "Tester", role: "worker", permission: "auto" },
];
const t = (id, extra = {}) => ({
  id,
  title: id,
  brief: `do ${id}`,
  scope: [],
  acceptance: [],
  dependsOn: [],
  assignee: "builder",
  ...extra,
});
const tmp = (p) => mkdtempSync(join(tmpdir(), p));

test("normalizePlan reports every problem at once", () => {
  const { plan, errors } = normalizePlan(
    { goal: "g", tasks: [t("Bad_ID"), t("a", { assignee: "nobody" }), t("a"), t("b", { brief: " " })] },
    { runId: "r1", workers },
  );
  assert.equal(plan, undefined);
  assert.equal(errors.length, 4);
  assert.match(errors.join("\n"), /kebab-case[\s\S]*not a worker[\s\S]*used twice[\s\S]*empty brief/);
});

test("normalizePlan catches dependency cycles and builds draft tasks", () => {
  assert.match(
    normalizePlan(
      { goal: "g", tasks: [t("a", { dependsOn: ["b"] }), t("b", { dependsOn: ["a"] })] },
      { runId: "r1", workers },
    ).errors[0],
    /cycle/,
  );
  const { plan } = normalizePlan(
    { goal: " g ", tasks: [t("a"), t("b", { dependsOn: ["a"] })] },
    { runId: "r1", workers, maxAttempts: 2 },
  );
  assert.equal(plan.goal, "g");
  assert.deepEqual(
    plan.tasks.map((x) => [x.id, x.status, x.maxAttempts]),
    [
      ["a", "draft", 2],
      ["b", "draft", 2],
    ],
  );
});

test("lead prompt includes workers, conversation, current plan and fixes", () => {
  const p = buildLeadPrompt({ workers }, [{ role: "user", text: "Add login" }], { goal: "g", tasks: [] }, ["bad id"]);
  assert.match(p, /`builder`: Builder/);
  assert.match(p, /\*\*User:\*\* Add login/);
  assert.match(p, /Current plan/);
  assert.match(p, /invalid[\s\S]*bad id/);
});

/** A fake lead that answers with the given turns in order. */
const fakeLead = (turns) => {
  const prompts = [];
  return {
    prompts,
    adapter: {
      key: "fake-lead",
      displayName: "Fake lead",
      command: "x",
      accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
      detect: async () => ({ installed: true }),
      authStatus: async () => ({ loggedIn: true }),
      run: async () => ({ exitCode: 0 }),
      ask: async (req) => {
        prompts.push(req.prompt);
        return { data: turns.shift(), costUsd: 0.01 };
      },
    },
  };
};

test("planning: questions first, an invalid plan is repaired, then proposed", async () => {
  const store = new FileEventStore(tmp("orhoai-ev-"));
  const lead = fakeLead([
    { reply: "Which framework?", plan: null },
    { reply: "Plan", plan: { goal: "g", tasks: [t("a", { assignee: "ghost" })] } },
    { reply: "Fixed plan", plan: { goal: "g", tasks: [t("a"), t("b", { assignee: "tester", dependsOn: ["a"] })] } },
  ]);
  const session = new PlanningSession({ runId: "r1", store, repo: ".", lead: { adapter: lead.adapter }, workers });

  const first = await session.start("Add a login page");
  assert.equal(first.reply, "Which framework?");
  assert.equal(first.plan, undefined);

  const second = await session.send("React");
  assert.equal(second.reply, "Fixed plan");
  assert.equal(second.plan.tasks.length, 2);
  assert.match(lead.prompts[2], /not a worker/); // repair turn saw the error

  const s = projectRun("r1", store.read("r1"));
  assert.equal(s.goal, "Add a login page");
  assert.deepEqual(
    s.messages.map((m) => [m.role, m.text]),
    [
      ["user", "Add a login page"],
      ["lead", "Which framework?"],
      ["user", "React"],
      ["lead", "Fixed plan"],
    ],
  );
  assert.equal(s.plan.tasks.length, 2);
  assert.equal(s.phase, "planning");
  assert.ok(s.totalCostUsd > 0);
});

test("a lead without structured answers is rejected", () => {
  const { adapter } = fakeLead([]);
  delete adapter.ask;
  assert.throws(
    () =>
      new PlanningSession({
        runId: "r1",
        store: new FileEventStore(tmp("orhoai-ev-")),
        repo: ".",
        lead: { adapter },
        workers,
      }),
    /cannot be the lead/,
  );
});

test("orchestrator: approve, run in parallel on dependency branches, integrate", async () => {
  const repo = tmp("orhoai-orch-");
  const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(repo, "README.md"), "r\n");
  git("add", ".");
  git("commit", "-qm", "init");

  const store = new FileEventStore(tmp("orhoai-ev-"));
  const lead = fakeLead([
    {
      reply: "Plan ready",
      plan: {
        goal: "g",
        tasks: [
          t("a"),
          t("b"),
          t("c", {
            assignee: "tester",
            dependsOn: ["a", "b"],
            acceptance: [
              `node -e "const f=require('fs');process.exit(f.existsSync('a.txt')&&f.existsSync('b.txt')?0:1)"`,
            ],
          }),
        ],
      },
    },
  ]);
  await new PlanningSession({ runId: "r1", store, repo, lead: { adapter: lead.adapter }, workers }).start("Do it");

  // Fake worker: writes <task>.txt; the task id is in the prompt title.
  const worker = {
    key: "fake",
    displayName: "Fake",
    command: "x",
    accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
    detect: async () => ({ installed: true }),
    authStatus: async () => ({ loggedIn: true }),
    run: async (req) => {
      const id = req.prompt.match(/## Task: (\w+)/)[1];
      writeFileSync(join(req.cwd, `${id}.txt`), id);
      return { exitCode: 0 };
    },
  };
  const orch = new Orchestrator({
    runId: "r1",
    store,
    worktrees: new WorktreeManager(repo, tmp("orhoai-home-")),
    workers,
    adapters: [worker],
    limits: { concurrency: 2 },
  });
  await assert.rejects(orch.execute(), /Approve the plan first/);
  orch.approve();
  assert.throws(() => orch.approve(), /already approved/);

  const out = await orch.execute();
  assert.equal(out.status, "done");
  assert.equal(out.integrationBranch, "orhoai/r1/_integration");
  const files = git("ls-tree", "--name-only", "orhoai/r1/_integration").split("\n").sort();
  assert.deepEqual(files, ["README.md", "a.txt", "b.txt", "c.txt"]);
  assert.equal(git("rev-parse", "--abbrev-ref", "HEAD"), "main");
  assert.equal(git("status", "--porcelain"), "");
  const s = projectRun("r1", store.read("r1"));
  assert.equal(s.phase, "finished");
  assert.match(s.decisions.at(-1).message, /merged into orhoai\/r1\/_integration/);
});

test("integration gate catches checks that only passed vacuously on their own branch", async () => {
  const repo = tmp("orhoai-int-");
  const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(repo, "README.md"), "r\n");
  git("add", ".");
  git("commit", "-qm", "init");

  // "tests" checks module.txt only if it exists, like a test file that skips when the
  // module is missing. Planned in parallel, it passes on its own branch.
  const skipIfMissing = `node -e "const f=require('fs');process.exit(!f.existsSync('module.txt')?0:f.readFileSync('module.txt','utf8').trim()==='good'?0:1)"`;
  const store = new FileEventStore(tmp("orhoai-ev-"));
  const lead = fakeLead([
    {
      reply: "Plan",
      plan: { goal: "g", tasks: [t("module"), t("tests", { assignee: "tester", acceptance: [skipIfMissing] })] },
    },
  ]);
  await new PlanningSession({ runId: "r1", store, repo, lead: { adapter: lead.adapter }, workers }).start("Do it");
  const worker = {
    key: "fake",
    displayName: "Fake",
    command: "x",
    accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
    detect: async () => ({ installed: true }),
    authStatus: async () => ({ loggedIn: true }),
    models: async () => [],
    run: async (req) => {
      const id = req.prompt.match(/## Task: (\w+)/)[1];
      writeFileSync(join(req.cwd, id === "module" ? "module.txt" : "tests.txt"), id === "module" ? "bad" : "t");
      return { exitCode: 0 };
    },
  };
  const orch = new Orchestrator({
    runId: "r1",
    store,
    worktrees: new WorktreeManager(repo, tmp("orhoai-home-")),
    workers,
    adapters: [worker],
    limits: { concurrency: 2 },
  });
  orch.approve();
  const out = await orch.execute();
  assert.equal(out.status, "done"); // every task passed on its own branch…
  assert.match(out.integrationError, /merged result fails its checks/); // …but not together
  const s = projectRun("r1", store.read("r1"));
  assert.match(s.output._integration, /exit 1/);
  assert.doesNotMatch(s.decisions.at(-1).message, /all checks pass/);
});

test("revise: user comments send a finished task back to its worker, then re-integrate", async () => {
  const repo = tmp("orhoai-rev-");
  const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(repo, "README.md"), "r\n");
  git("add", ".");
  git("commit", "-qm", "init");

  const store = new FileEventStore(tmp("orhoai-ev-"));
  const lead = fakeLead([{ reply: "ok", plan: { goal: "g", tasks: [t("a"), t("b")] } }]);
  await new PlanningSession({ runId: "r1", store, repo, lead: { adapter: lead.adapter }, workers }).start("Do it");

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
      const id = req.prompt.match(/## Task: (\w+)/)[1];
      const revised = /The user reviewed your change/.test(req.prompt);
      writeFileSync(join(req.cwd, `${id}.txt`), revised ? `${id} v2` : id);
      return { exitCode: 0 };
    },
  };
  const orch = new Orchestrator({
    runId: "r1",
    store,
    worktrees: new WorktreeManager(repo, tmp("orhoai-home-")),
    workers,
    adapters: [worker],
    limits: { concurrency: 2 },
  });
  orch.approve();
  await orch.execute();
  await assert.rejects(orch.revise("a", [{ text: "  " }]), /at least one comment/);
  await assert.rejects(orch.revise("zzz", [{ text: "x" }]), /No task/);

  const out = await orch.revise("a", [{ file: "a.txt", line: 1, text: "Say v2." }]);
  assert.equal(out.status, "done");
  assert.match(prompts.at(-1), /The user reviewed your change[\s\S]*`a\.txt:1`: Say v2\./);
  assert.equal(prompts.length, 3, "only task a ran again");
  assert.equal(git("show", "orhoai/r1/a:a.txt"), "a v2");
  assert.equal(git("show", "orhoai/r1/_integration:a.txt"), "a v2");
  assert.equal(git("show", "orhoai/r1/_integration:b.txt"), "b");
  const s = projectRun("r1", store.read("r1"));
  assert.equal(s.phase, "finished");
  assert.deepEqual(s.tasks.a.feedback, [{ file: "a.txt", line: 1, text: "Say v2." }]);
  assert.equal(s.tasks.a.attempts, 1, "a revision counts its own attempts");
  assert.match(s.decisions.at(-1).message, /merged into orhoai\/r1\/_integration/);
});

test("revise: the user's comments reach the review and the memory prompt; a no-op revision fails", async () => {
  const { buildReviewPrompt, buildLearnPrompt } = await import("../dist/index.js");
  const task = { id: "a", title: "A", brief: "Write slugify(text).", scope: [], acceptance: [], dependsOn: [] };
  const fb = [{ file: "src/slugify.js", line: 1, text: "Add a separator parameter." }];
  const review = buildReviewPrompt({ ...task, feedback: fb }, "diff", { outOfScope: [], checks: [] });
  assert.match(
    review,
    /The user's review comments[\s\S]*take precedence over the brief[\s\S]*`src\/slugify\.js:1`: Add a separator/,
  );
  assert.doesNotMatch(buildReviewPrompt(task, "diff", { outOfScope: [], checks: [] }), /review comments/);
  const learn = buildLearnPrompt({
    goal: "g",
    memory: "",
    messages: [],
    tasks: [{ id: "a", title: "A", status: "done", attempts: 1, feedback: fb }],
    decisions: [],
  });
  assert.match(learn, /asked for these changes after reviewing it: Add a separator/);
  assert.match(learn, /Never record the opposite of a change the user requested/);
  assert.match(learn, /Never infer the user.s taste/);

  // A worker that ignores the comments: the revision fails instead of passing an empty diff.
  const repo = tmp("orhoai-noop-");
  const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(repo, "README.md"), "r\n");
  git("add", ".");
  git("commit", "-qm", "init");
  const store = new FileEventStore(tmp("orhoai-ev-"));
  const lead = fakeLead([{ reply: "ok", plan: { goal: "g", tasks: [t("a")] } }]);
  await new PlanningSession({ runId: "r1", store, repo, lead: { adapter: lead.adapter }, workers }).start("Do it");
  let first = true;
  const worker = {
    key: "fake",
    displayName: "Fake",
    command: "x",
    accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
    detect: async () => ({ installed: true }),
    authStatus: async () => ({ loggedIn: true }),
    run: async (req) => {
      if (first) writeFileSync(join(req.cwd, "a.txt"), "a");
      first = false;
      return { exitCode: 0 };
    },
  };
  const orch = new Orchestrator({
    runId: "r1",
    store,
    worktrees: new WorktreeManager(repo, tmp("orhoai-home-")),
    workers,
    adapters: [worker],
    limits: { concurrency: 1 },
  });
  orch.approve();
  await orch.execute();
  const out = await orch.revise("a", fb);
  assert.equal(out.status, "failed");
  const s = projectRun("r1", store.read("r1"));
  assert.match(s.decisions.at(-1).message, /revision of a did not pass/);
});
