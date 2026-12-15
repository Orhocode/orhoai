import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunManager, defaultExec, openPullRequest, prBody, projectRun } from "../dist/index.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));

function repo() {
  const dir = tmp("orhoai-ap-");
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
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
const lead = {
  ...base,
  key: "fake-lead",
  displayName: "Lead",
  run: async () => ({ exitCode: 0 }),
  ask: async (req) => {
    if (req.prompt.includes("worth remembering")) return { data: { notes: [] } };
    if (req.prompt.includes("reviewing a worker's change"))
      return { data: { verdict: "approve", summary: "ok", comments: [] } };
    return {
      data: {
        reply: "Plan",
        plan: {
          goal: "g",
          tasks: [
            {
              id: "a",
              title: "Add a",
              brief: "b",
              scope: [],
              acceptance: ['node -e ""'],
              dependsOn: [],
              assignee: "w",
            },
          ],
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
    writeFileSync(join(req.cwd, "a.txt"), "a\n");
    return { exitCode: 0 };
  },
};
const team = { lead: "fake-lead", workers: [{ id: "w", adapter: "fake-worker" }], approvals: false };

async function finishedRun() {
  const r = repo();
  const m = new RunManager({ home: tmp("orhoai-home-"), adapters: [lead, worker] });
  const id = m.create({ goal: "Add the a file", repo: r.dir, team });
  await m.idle(id);
  assert.throws(() => m.applyMerge(id), /no merged result/);
  m.approve(id);
  await new Promise((res) => setTimeout(res, 50));
  await m.idle(id);
  return { ...r, m, id };
}

test("merge the result into the checked-out branch, once, and only with a clean tree", async () => {
  const { m, id, dir, git } = await finishedRun();
  const st = m.applyStatus(id);
  assert.equal(st.branch, "main");
  assert.equal(st.ahead > 0, true);
  assert.equal(st.remote, undefined);

  writeFileSync(join(dir, "README.md"), "edited\n");
  assert.throws(() => m.applyMerge(id), /uncommitted edits: README\.md/);
  git("checkout", "--", "README.md");

  const r = m.applyMerge(id);
  assert.equal(r.branch, "main");
  assert.equal(readFileSync(join(dir, "a.txt"), "utf8").trim(), "a");
  assert.match(git("log", "-1", "--format=%s"), /^OrhoAI: Add the a file$/);
  assert.equal(git("log", "-1", "--format=%p").split(" ").length, 2, "a merge commit");
  assert.throws(() => m.applyMerge(id), /already contains everything/);
  const s = projectRun(id, m.events(id));
  assert.deepEqual(
    s.applied.map((a) => [a.kind, a.branch]),
    [["merge", "main"]],
  );
});

test("open a pull request: push orhoai/<run> and call gh with a written description", async () => {
  const { m, id, dir, git } = await finishedRun();
  const remote = tmp("orhoai-remote-");
  execFileSync("git", ["init", "-q", "--bare"], { cwd: remote });
  git("remote", "add", "origin", remote);
  const calls = [];
  let body = "";
  const exec = (cmd, args, cwd) => {
    if (cmd !== "gh") return defaultExec(cmd, args, cwd);
    calls.push(args.join(" "));
    if (args[0] === "pr") {
      body = readFileSync(args[args.indexOf("--body-file") + 1], "utf8");
      return "https://github.com/me/repo/pull/7";
    }
    return "";
  };
  const s = projectRun(id, m.events(id));
  const r = openPullRequest(dir, id, `orhoai/${id}/_integration`, "Add the a file", prBody(s), exec);
  assert.equal(r.url, "https://github.com/me/repo/pull/7");
  assert.equal(r.base, "main");
  assert.ok(execFileSync("git", ["rev-parse", `refs/heads/orhoai/${id}`], { cwd: remote, encoding: "utf8" }).trim());
  assert.match(calls.at(-1), new RegExp(`pr create --head orhoai/${id} --base main --title Add the a file`));
  assert.match(body, /## Goal\nAdd the a file[\s\S]*\*\*Add a\*\* \(`a`, w\): done[\s\S]*## Checks[\s\S]*node -e/);
  assert.throws(
    () =>
      openPullRequest(dir, id, `orhoai/${id}/_integration`, "t", "b", (c, a, w) =>
        c === "gh"
          ? (() => {
              throw new Error("no gh");
            })()
          : defaultExec(c, a, w),
      ),
    /GitHub CLI \(gh\) is not installed or not signed in/,
  );
});
