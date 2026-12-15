import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_TEAM,
  RunManager,
  normalizeTeam,
  projectRun,
  readProjectConfig,
  writeProjectConfig,
} from "../dist/index.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const base = {
  key: "",
  displayName: "",
  command: "x",
  accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
  detect: async () => ({ installed: true }),
  authStatus: async () => ({ loggedIn: true }),
  models: async () => [],
};

/** Lead that plans one task per worker; workers write <task>.txt. */
const lead = {
  ...base,
  key: "fake-lead",
  displayName: "Lead",
  run: async () => ({ exitCode: 0 }),
  ask: async (req) => {
    if (req.prompt.includes("reviewing a worker's change"))
      return { data: { verdict: "approve", summary: "ok", comments: [] } };
    const workers = [...req.prompt.matchAll(/- `([a-z0-9-]+)`:/g)].map((m) => m[1]);
    return {
      data: {
        reply: "Plan ready",
        plan: {
          goal: "g",
          tasks: workers.map((w) => ({
            id: `do-${w}`,
            title: w,
            brief: "write a file",
            scope: [],
            acceptance: [],
            dependsOn: [],
            assignee: w,
          })),
        },
      },
    };
  },
};
const worker = {
  ...base,
  key: "fake-worker",
  displayName: "Worker",
  run: async (req) => {
    writeFileSync(join(req.cwd, `${req.prompt.match(/## Task: (\S+)/)[1]}.txt`), "x");
    return { exitCode: 0 };
  },
};
const manager = () => new RunManager({ home: tmp("orhoai-home-"), adapters: [lead, worker] });
const team = {
  lead: "fake-lead",
  workers: [
    { id: "alpha", adapter: "fake-worker" },
    { id: "beta", adapter: "fake-worker" },
  ],
};

function repo() {
  const dir = tmp("orhoai-repo-");
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "README.md"), "r\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return { dir, git };
}

test("normalizeTeam fills defaults and reports every problem", () => {
  const ok = normalizeTeam(
    { lead: "claude-code" },
    { adapters: ["claude-code", "antigravity"], leadCapable: ["claude-code"] },
  );
  assert.deepEqual(
    ok.team.workers.map(({ id, adapter }) => ({ id, adapter })),
    DEFAULT_TEAM.workers,
  );
  assert.equal(ok.team.maxAttempts, 3);
  const bad = normalizeTeam(
    {
      lead: "codex",
      workers: [
        { id: "A B", adapter: "x" },
        { id: "a-b", adapter: "codex" },
        { id: "a-b", adapter: "codex" },
      ],
      concurrency: 0,
    },
    { adapters: ["codex"], leadCapable: ["claude-code"] },
  );
  assert.equal(bad.team, undefined);
  assert.match(
    bad.errors.join("\n"),
    /cannot be the lead[\s\S]*kebab-case[\s\S]*unknown agent "x"[\s\S]*used twice[\s\S]*concurrency/,
  );
});

test("project config round-trips and wins over the last used team", () => {
  const m = manager();
  const { dir } = repo();
  assert.equal(m.teamFor(dir).source, "last");
  const file = writeProjectConfig(dir, { ...DEFAULT_TEAM, ...team, gates: ["npm run lint"], maxAttempts: 2 });
  assert.ok(existsSync(file));
  assert.match(readFileSync(file, "utf8"), /"\$schema"/);
  assert.equal(readProjectConfig(dir).maxAttempts, 2);
  const r = m.teamFor(dir);
  assert.equal(r.source, "project");
  assert.deepEqual(r.team.gates, ["npm run lint"]);
  writeFileSync(file, "{ not json");
  assert.throws(() => m.teamFor(dir), /not valid JSON/);
});

test("a full run through RunManager: sandbox, plan, approve, integrate; team remembered", async () => {
  const m = manager();
  assert.throws(() => m.create({ goal: " ", team }), /goal is empty/);
  const runId = m.create({ goal: "Do it", team });
  await m.idle(runId);
  let s = projectRun(runId, m.events(runId));
  assert.equal(s.messages.at(-1).text, "Plan ready");
  assert.deepEqual(Object.keys(s.tasks).sort(), ["do-alpha", "do-beta"]);
  assert.equal(m.summary(runId).sandbox, true);
  assert.deepEqual(
    m.lastTeam().workers.map((w) => w.id),
    ["alpha", "beta"],
  );

  m.approve(runId);
  await new Promise((r) => setTimeout(r, 50));
  await m.idle(runId);
  s = projectRun(runId, m.events(runId));
  assert.equal(s.phase, "finished");
  assert.ok(s.decisions.some((d) => /All tasks merged into \S+_integration and all checks pass/.test(d.message)));
  const repoDir = m.config(runId).repo;
  const files = execFileSync("git", ["ls-tree", "--name-only", `orhoai/${runId}/_integration`], {
    cwd: repoDir,
    encoding: "utf8",
  });
  assert.match(files, /alpha\.txt[\s\S]*beta\.txt/);
  assert.equal(m.list()[0].runId, runId);
});

test("errors during planning become a lead message instead of crashing", async () => {
  const broken = {
    ...lead,
    ask: async () => {
      throw new Error("CLI not signed in");
    },
  };
  const m = new RunManager({ home: tmp("orhoai-home-"), adapters: [broken, worker] });
  const runId = m.create({ goal: "x", team });
  await m.idle(runId);
  assert.match(projectRun(runId, m.events(runId)).messages.at(-1).text, /CLI not signed in/);
});

test("reviewModel is used for reviews and memory, leadModel for planning", async () => {
  const models = [];
  const recLead = {
    ...lead,
    ask: async (req) => {
      const kind = req.prompt.includes("reviewing a worker's change")
        ? "review"
        : req.prompt.includes("worth remembering")
          ? "learn"
          : "plan";
      models.push([kind, req.model]);
      if (kind === "learn") return { data: { notes: [] } };
      return lead.ask(req);
    },
  };
  const m = new RunManager({ home: tmp("orhoai-home-"), adapters: [recLead, worker] });
  const { dir } = repo();
  const t = { ...team, workers: [team.workers[0]], leadModel: "big", reviewModel: "small", review: true };
  assert.equal(m.checkTeam(t).team.reviewModel, "small");
  const id = m.create({ goal: "Do it", repo: dir, team: t });
  await m.idle(id);
  m.approve(id);
  await new Promise((r) => setTimeout(r, 50));
  await m.idle(id);
  assert.deepEqual(models, [
    ["plan", "big"],
    ["review", "small"],
    ["learn", "small"],
  ]);
});
