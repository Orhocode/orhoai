import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorktreeManager } from "../dist/index.js";

function setup() {
  const repo = mkdtempSync(join(tmpdir(), "orhoai-repo-"));
  const home = mkdtempSync(join(tmpdir(), "orhoai-home-"));
  const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(repo, "app.txt"), "v1\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return { repo, git, wm: new WorktreeManager(repo, home) };
}

test("creates a worktree outside the repo on its own branch", () => {
  const { repo, git, wm } = setup();
  const w = wm.create("run1", "t1");
  assert.equal(w.branch, "orhoai/run1/t1");
  assert.ok(existsSync(join(w.path, "app.txt")));
  assert.ok(!w.path.startsWith(repo), "worktree must live outside the repo");
  assert.equal(git("status", "--porcelain"), "", "user checkout untouched");
  assert.deepEqual(
    wm.list().map((x) => x.taskId),
    ["t1"],
  );
});

test("create is idempotent and keeps the agent's work", () => {
  const { wm } = setup();
  const w = wm.create("run1", "t1");
  writeFileSync(join(w.path, "work.txt"), "in progress");
  const again = wm.create("run1", "t1");
  assert.equal(again.path, w.path);
  assert.equal(readFileSync(join(again.path, "work.txt"), "utf8"), "in progress");
});

test("parallel tasks are isolated from each other", () => {
  const { wm } = setup();
  const a = wm.create("run1", "a");
  const b = wm.create("run1", "b");
  writeFileSync(join(a.path, "app.txt"), "from a\n");
  assert.equal(readFileSync(join(b.path, "app.txt"), "utf8").trim(), "v1");
});

test("commitAll commits on the task branch and diff shows the change", () => {
  const { git, wm } = setup();
  const w = wm.create("run1", "t1");
  assert.equal(wm.commitAll(w, "nothing"), undefined);
  writeFileSync(join(w.path, "app.txt"), "v2\n");
  writeFileSync(join(w.path, "new.txt"), "hi\n");
  const d = wm.diff(w, "main");
  assert.match(d, /\+v2/);
  assert.match(d, /new\.txt/);
  const sha = wm.commitAll(w, "task t1");
  assert.ok(sha);
  assert.equal(git("log", "-1", "--format=%s", "orhoai/run1/t1"), "task t1");
  assert.equal(git("rev-parse", "main") !== sha, true, "main is not moved");
});

test("remove deletes the folder; the branch is kept unless asked", () => {
  const { git, wm } = setup();
  const w = wm.create("run1", "t1");
  wm.remove("run1", "t1");
  assert.ok(!existsSync(w.path));
  assert.ok(git("branch", "--list", "orhoai/run1/t1"));
  wm.create("run1", "t2");
  wm.remove("run1", "t2", { deleteBranch: true });
  assert.equal(git("branch", "--list", "orhoai/run1/t2"), "");
});

test("re-creating after remove resumes from the kept branch", () => {
  const { wm } = setup();
  const w = wm.create("run1", "t1");
  writeFileSync(join(w.path, "done.txt"), "x");
  wm.commitAll(w, "work");
  wm.remove("run1", "t1");
  const back = wm.create("run1", "t1");
  assert.ok(existsSync(join(back.path, "done.txt")));
});

test("recover removes orphans and prunes folders deleted by hand", () => {
  const { wm } = setup();
  wm.create("run1", "keep");
  wm.create("run1", "orphan");
  const gone = wm.create("run2", "gone");
  rmSync(gone.path, { recursive: true, force: true });
  const removed = wm.recover((w) => w.taskId === "keep");
  assert.deepEqual(
    removed.map((w) => w.taskId),
    ["orphan"],
  );
  assert.deepEqual(
    wm.list().map((w) => w.taskId),
    ["keep"],
  );
});

test("rejects ids that could escape the worktree folder", () => {
  const { wm } = setup();
  assert.throws(() => wm.create("../x", "t1"), /Invalid/);
  assert.throws(() => wm.create("run1", "a/b"), /Invalid/);
});

test("diff does not stage edits: a reverted edit disappears from the next diff", () => {
  const { wm } = setup();
  const w = wm.create("run1", "t1");
  writeFileSync(join(w.path, "app.txt"), "changed\n");
  assert.match(wm.diff(w, "main"), /\+changed/);
  writeFileSync(join(w.path, "app.txt"), "v1\n");
  assert.doesNotMatch(wm.diff(w, "main"), /changed/);
  assert.equal(execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: w.path, encoding: "utf8" }).trim(), "");
});
