import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunManager, WorktreeManager, buildLeadPrompt, projectRun } from "../dist/index.js";
import { LEAD_BLOCKED_TOOLS, LEAD_ROLE } from "@orhoai/adapters";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));

function repo() {
  const dir = tmp("orhoai-sh-");
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(dir, ".gitignore"), ".tmp/\n");
  writeFileSync(join(dir, "README.md"), "r\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return { dir, git };
}

const base = {
  command: "x",
  accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
  detect: async () => ({ installed: true }),
  authStatus: async () => ({ loggedIn: true }),
  models: async () => [],
};

test("tasks work directly in shared folders; work carries over between runs and is never committed", async () => {
  const { dir, git } = repo();
  const reviews = [];
  const leadPrompts = [];
  let step = 0;
  const lead = {
    ...base,
    key: "fake-lead",
    displayName: "Lead",
    run: async () => ({ exitCode: 0 }),
    ask: async (req) => {
      if (req.prompt.includes("worth remembering")) return { data: { notes: [] } };
      if (req.prompt.includes("reviewing a worker's change")) {
        reviews.push(req.prompt);
        return { data: { verdict: "approve", summary: "ok", comments: [] } };
      }
      leadPrompts.push(req.prompt);
      step++;
      return {
        data: {
          reply: "Plan",
          plan: {
            goal: "g",
            tasks: [
              {
                id: `gate-${step}`,
                title: `Gate ${step}`,
                brief: "work in the film folder",
                scope: [],
                acceptance: [`node -e "process.exit(require('fs').existsSync('.tmp/film/ORTAK.md')?0:1)"`],
                dependsOn: [],
                assignee: "w",
                outputs: [],
              },
            ],
          },
        },
      };
    },
  };
  const seen = [];
  const worker = {
    ...base,
    key: "fake-worker",
    displayName: "Worker",
    run: async (req) => {
      const log = join(req.cwd, ".tmp", "film", "ORTAK.md");
      seen.push(existsSync(log) ? readFileSync(log, "utf8") : "");
      appendFileSync(log, `- ${req.prompt.match(/## Task: (.+)/)[1]} done\n`);
      return { exitCode: 0 };
    },
  };
  const m = new RunManager({ home: tmp("orhoai-home-"), adapters: [lead, worker] });
  const team = {
    lead: "fake-lead",
    workers: [{ id: "w", adapter: "fake-worker" }],
    approvals: false,
    shared: [".tmp/film"],
  };

  for (const goal of ["Gate 1", "Gate 2"]) {
    const id = m.create({ goal, repo: dir, team });
    await m.idle(id);
    m.approve(id);
    await new Promise((r) => setTimeout(r, 50));
    await m.idle(id);
    const s = projectRun(id, m.events(id));
    assert.equal(s.phase, "finished", JSON.stringify(s.decisions.map((d) => d.message)));
    assert.ok(
      s.decisions.some((d) => /changed 1 file\(s\) in shared folders:\n[+~] \.tmp\/film\/ORTAK\.md/.test(d.message)),
    );
  }
  // The second run saw what the first wrote: the work carried over.
  assert.deepEqual(seen, ["", "- Gate 1 done\n"]);
  assert.equal(readFileSync(join(dir, ".tmp", "film", "ORTAK.md"), "utf8"), "- Gate 1 done\n- Gate 2 done\n");
  // Never committed, and the review saw the shared changes instead of a code diff.
  assert.equal(git("log", "--all", "--format=%s", "--", ".tmp"), "");
  assert.match(reviews[0], /Files changed in the user's shared folders[\s\S]*\.tmp\/film\/ORTAK\.md/);
  assert.match(leadPrompts[0], /## Shared folders[\s\S]*\.tmp\/film/);
  assert.match(leadPrompts[0], /You never do the work yourself/);
});

test("a shared folder that git does not ignore is not linked", () => {
  const { dir } = repo();
  const wm = new WorktreeManager(dir, tmp("orhoai-home-"), [], ["notes"]);
  const wt = wm.create("r1", "a");
  assert.deepEqual(wt.prepared.linked, []);
  assert.match(wt.prepared.warnings.join(" "), /Shared folder notes is not ignored by git/);
});

test("the lead is told it never does the work, and cannot start sub-agents", () => {
  assert.match(LEAD_ROLE, /Never carry out the work yourself, never start sub-agents/);
  assert.ok(LEAD_BLOCKED_TOOLS.includes("Task") && LEAD_BLOCKED_TOOLS.includes("ExitPlanMode"));
  const p = buildLeadPrompt({ workers: [] }, [{ role: "user", text: "onay" }]);
  assert.match(p, /As soon as the user approves or says to start \("onay"/);
  assert.match(p, /Acceptance commands run with the system shell on/);
});
