import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MEMORY_LIMIT,
  ProjectMemory,
  RunManager,
  buildLeadPrompt,
  buildWorkerPrompt,
  projectRun,
} from "../dist/index.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));

test("ProjectMemory stores notes outside the repo, dedupes and caps them", () => {
  const repo = tmp("orhoai-mrepo-");
  const home = tmp("orhoai-mhome-");
  const m = new ProjectMemory(home);
  assert.ok(m.file(repo).startsWith(home), "private notes live under the OrhoAI home");
  assert.deepEqual(m.add(repo, ["Tests: `npm test`.", "  ", "tests:  npm test"]), ["Tests: `npm test`."]);
  assert.deepEqual(m.add(repo, ["Tests: npm test", "Use tabs."]), ["Use tabs."]);
  assert.equal(m.read(repo), "- Tests: `npm test`.\n- Use tabs.\n");
  m.add(
    repo,
    Array.from({ length: MEMORY_LIMIT + 5 }, (_, i) => `note ${i}`),
  );
  assert.equal(m.notes(repo).length, MEMORY_LIMIT);
  assert.equal(m.notes(repo).at(-1), `note ${MEMORY_LIMIT + 4}`);

  mkdirSync(join(repo, ".orhoai"));
  writeFileSync(join(repo, ".orhoai", "memory.md"), "- Shared team rule.\n");
  m.write(repo, "- Mine.");
  assert.equal(m.context(repo), "- Shared team rule.\n- Mine.");
});

test("memory goes into the lead's and the workers' prompts", () => {
  const workers = [{ id: "w", adapter: "x", displayName: "W", role: "worker", permission: "auto" }];
  assert.match(buildLeadPrompt({ workers, memory: "- Use pnpm." }, []), /## Project memory[\s\S]*Use pnpm/);
  assert.doesNotMatch(buildLeadPrompt({ workers }, []), /Project memory/);
  const task = { id: "a", title: "A", brief: "b", scope: [], acceptance: [], dependsOn: [] };
  assert.match(buildWorkerPrompt(task, undefined, undefined, "- Use pnpm."), /## Project memory[\s\S]*Use pnpm/);
});

test("after a run the lead saves what it learned; the next run's planning sees it", async () => {
  const dir = tmp("orhoai-mr-");
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "README.md"), "r\n");
  git("add", ".");
  git("commit", "-qm", "init");

  const planPrompts = [];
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
      if (req.prompt.includes("reviewing a worker's change"))
        return { data: { verdict: "approve", summary: "ok", comments: [] } };
      if (req.prompt.includes("worth remembering")) return { data: { notes: ["Run the tests with `node --test`."] } };
      planPrompts.push(req.prompt);
      return {
        data: {
          reply: "Plan",
          plan: {
            goal: "g",
            tasks: [{ id: "a", title: "a", brief: "b", scope: [], acceptance: [], dependsOn: [], assignee: "w" }],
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
      writeFileSync(join(req.cwd, "a.txt"), "x");
      return { exitCode: 0 };
    },
  };
  const m = new RunManager({ home: tmp("orhoai-home-"), adapters: [lead, worker] });
  const team = { lead: "fake-lead", workers: [{ id: "w", adapter: "fake-worker" }] };

  const r1 = m.create({ goal: "First", repo: dir, team });
  await m.idle(r1);
  m.approve(r1);
  await new Promise((r) => setTimeout(r, 50));
  await m.idle(r1);
  assert.deepEqual(m.memory.notes(dir), ["Run the tests with `node --test`."]);
  const s = projectRun(r1, m.events(r1));
  assert.ok(s.decisions.some((d) => /Saved 1 note\(s\) to the project memory/.test(d.message)));

  const r2 = m.create({ goal: "Second", repo: dir, team });
  await m.idle(r2);
  assert.match(planPrompts.at(-1), /## Project memory[\s\S]*node --test/);

  // Sandbox runs never touch memory.
  const sb = m.create({ goal: "Sandbox", team });
  await m.idle(sb);
  assert.doesNotMatch(planPrompts.at(-1), /Project memory/);
});
