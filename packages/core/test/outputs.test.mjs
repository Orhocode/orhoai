import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FileEventStore,
  Orchestrator,
  PlanningSession,
  WorktreeManager,
  findOutputs,
  normalizePlan,
  projectRun,
} from "../dist/index.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));

function repo() {
  const dir = tmp("orhoai-out-");
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(dir, ".gitignore"), "tmp/\n");
  mkdirSync(join(dir, "renders"));
  writeFileSync(join(dir, "renders", "poster.png"), "old poster");
  writeFileSync(join(dir, "README.md"), "r\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return { dir, git };
}

async function run(dir, outputs, behave, review) {
  const store = new FileEventStore(tmp("orhoai-ev-"));
  const workers = [{ id: "w", adapter: "fake", displayName: "W", role: "worker", permission: "auto" }];
  const lead = {
    key: "lead",
    displayName: "Lead",
    accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
    ask: async () => ({
      data: {
        reply: "ok",
        plan: {
          goal: "g",
          tasks: [
            {
              id: "video",
              title: "Make the intro",
              brief: "render it",
              scope: [],
              acceptance: [],
              dependsOn: [],
              assignee: "w",
              outputs,
            },
          ],
        },
      },
    }),
  };
  await new PlanningSession({ runId: "r1", store, repo: dir, lead: { adapter: lead }, workers }).start("go");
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
      behave(req.cwd);
      return { exitCode: 0 };
    },
  };
  const orch = new Orchestrator({
    runId: "r1",
    store,
    worktrees: new WorktreeManager(dir, tmp("orhoai-home-")),
    workers,
    adapters: [worker],
    limits: { concurrency: 1 },
    review,
  });
  orch.approve();
  const out = await orch.execute();
  return { out, store, prompts };
}

test("output files reach the user's folder and never the commit", async () => {
  const { dir, git } = repo();
  const reviews = [];
  const review = {
    adapter: {
      key: "lead",
      displayName: "Lead",
      accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
      ask: async (req) => {
        reviews.push(req.prompt);
        return { data: { verdict: "approve", summary: "ok", comments: [] } };
      },
    },
  };
  const { out, store, prompts } = await run(
    dir,
    ["renders/**/*.mp4", "renders/poster.png", "tmp/*.mp4"],
    (cwd) => {
      writeFileSync(join(cwd, "intro.js"), "// the script that renders\n");
      mkdirSync(join(cwd, "renders", "2026"), { recursive: true });
      writeFileSync(join(cwd, "renders", "2026", "intro.mp4"), Buffer.alloc(2048, 1));
      writeFileSync(join(cwd, "renders", "poster.png"), "new poster");
      mkdirSync(join(cwd, "tmp"), { recursive: true });
      writeFileSync(join(cwd, "tmp", "clip.mp4"), "clip");
    },
    review,
  );
  assert.equal(out.status, "done");
  assert.match(
    prompts[0],
    /## Output files[\s\S]*renders\/\*\*\/\*\.mp4[\s\S]*not commit|leaves them out of the commit/,
  );
  assert.match(reviews[0], /## Output files \(delivered to the user separately[\s\S]*renders\/2026\/intro\.mp4/);
  assert.doesNotMatch(reviews[0], /intro\.mp4 b\//, "the video is not in the reviewed diff");

  // The branch has the code, not the outputs; the tracked poster keeps its committed version.
  const files = git("ls-tree", "-r", "--name-only", "orhoai/r1/video").split("\n");
  assert.ok(files.includes("intro.js"));
  assert.ok(!files.some((f) => f.endsWith(".mp4")));
  assert.equal(git("show", "orhoai/r1/video:renders/poster.png"), "old poster");

  // Delivered to the user's checkout; the existing poster was kept and the new one placed next to it.
  assert.equal(readFileSync(join(dir, "renders", "2026", "intro.mp4")).length, 2048);
  assert.equal(readFileSync(join(dir, "tmp", "clip.mp4"), "utf8"), "clip");
  assert.equal(readFileSync(join(dir, "renders", "poster.png"), "utf8"), "old poster");
  assert.equal(readFileSync(join(dir, "renders", "poster.orhoai-r1.png"), "utf8"), "new poster");
  const s = projectRun("r1", store.read("r1"));
  assert.equal(s.outputs.video.length, 3);
  assert.ok(s.decisions.some((d) => /Delivered 3 output file\(s\) of video[\s\S]*not committed/.test(d.message)));
});

test("a task that does not produce its outputs fails with a clear reason", async () => {
  const { dir } = repo();
  const { out, store } = await run(dir, ["renders/*.mp4"], (cwd) => writeFileSync(join(cwd, "x.js"), "x"));
  assert.equal(out.status, "failed");
  assert.match(
    projectRun("r1", store.read("r1")).tasks.video
      ? JSON.stringify(store.read("r1").map((e) => e.event.reason ?? ""))
      : "",
    /did not produce its output files/,
  );
});

test("output globs must stay inside the repo; findOutputs skips dependency folders", () => {
  const w = [{ id: "w", adapter: "x", displayName: "W", role: "worker", permission: "auto" }];
  const t = (outputs) => ({
    id: "a",
    title: "a",
    brief: "b",
    scope: [],
    acceptance: [],
    dependsOn: [],
    assignee: "w",
    outputs,
  });
  assert.match(
    normalizePlan({ goal: "g", tasks: [t(["../x.mp4"])] }, { runId: "r", workers: w }).errors[0],
    /inside the repository/,
  );
  assert.match(
    normalizePlan({ goal: "g", tasks: [t(["C:/x.mp4"])] }, { runId: "r", workers: w }).errors[0],
    /inside the repository/,
  );
  assert.deepEqual(
    normalizePlan({ goal: "g", tasks: [t(["out/*.mp4"])] }, { runId: "r", workers: w }).plan.tasks[0].outputs,
    ["out/*.mp4"],
  );
  const d = tmp("orhoai-find-");
  mkdirSync(join(d, "node_modules", "x"), { recursive: true });
  writeFileSync(join(d, "node_modules", "x", "a.mp4"), "");
  writeFileSync(join(d, "b.mp4"), "");
  assert.deepEqual(findOutputs(d, ["**/*.mp4"]), ["b.mp4"]);
  assert.ok(existsSync(d));
});
