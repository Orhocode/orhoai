import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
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
function manager(planned) {
  const prompts = [];
  const lead = {
    ...base,
    key: "fake-lead",
    displayName: "Lead",
    run: async () => ({ exitCode: 0 }),
    ask: async (req) => {
      if (req.prompt.includes("worth remembering")) return { data: { notes: [] } };
      if (req.prompt.includes("reviewing a worker's change"))
        return { data: { verdict: "approve", summary: "ok", comments: [] } };
      prompts.push(req.prompt);
      return {
        data: planned
          ? {
              reply: "Assumed Node; plan below.",
              plan: {
                goal: "g",
                tasks: [
                  {
                    id: "a",
                    title: "a",
                    brief: "b",
                    scope: [],
                    acceptance: [],
                    dependsOn: [],
                    assignee: "w",
                    outputs: [],
                    loop: null,
                  },
                ],
              },
            }
          : { reply: "The goal is empty.", plan: null },
      };
    },
  };
  const worker = {
    ...base,
    key: "fake-worker",
    displayName: "Worker",
    run: async (req) => {
      writeFileSync(join(req.cwd, "a.txt"), "a");
      return { exitCode: 0 };
    },
  };
  return { m: new RunManager({ home: tmp("orhoai-home-"), adapters: [lead, worker] }), prompts };
}
const team = { lead: "fake-lead", workers: [{ id: "w", adapter: "fake-worker" }], approvals: false, autoStart: true };

test("with automatic start, one prompt runs the whole thing without Approve", async () => {
  const { m, prompts } = manager(true);
  const id = m.create({ goal: "Make a.txt", team });
  for (let i = 0; i < 400 && projectRun(id, m.events(id)).phase !== "finished"; i++)
    await new Promise((r) => setTimeout(r, 20));
  await m.idle(id);
  const s = projectRun(id, m.events(id));
  assert.equal(s.phase, "finished");
  assert.equal(s.tasks.a.status, "done");
  assert.ok(s.decisions.some((d) => /Automatic start is on/.test(d.message)));
  assert.match(prompts[0], /## The work starts automatically[\s\S]*Do not ask questions/);
  assert.equal(m.lastTeam().autoStart, true);
});

test("without a plan nothing starts; without the setting the lead is not told to skip questions", async () => {
  const none = manager(false);
  const id = none.m.create({ goal: "?", team });
  await none.m.idle(id);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(projectRun(id, none.m.events(id)).phase, "planning");

  const off = manager(true);
  const id2 = off.m.create({ goal: "x", team: { ...team, autoStart: false } });
  await off.m.idle(id2);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(projectRun(id2, off.m.events(id2)).phase, "planning", "waits for Approve");
  assert.doesNotMatch(off.prompts[0], /starts automatically/);
});
