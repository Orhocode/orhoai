import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorktreeManager } from "../dist/index.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));

function repo() {
  const dir = tmp("orhoai-deps-");
  const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  // No trailing slash on purpose for one of them: both forms are common.
  writeFileSync(join(dir, ".gitignore"), "node_modules/\napps/web/node_modules\n.venv/\n");
  mkdirSync(join(dir, "apps", "web"), { recursive: true });
  writeFileSync(join(dir, "apps", "web", "index.js"), "");
  writeFileSync(join(dir, "README.md"), "r\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  // "Installed" dependencies in the user's checkout.
  mkdirSync(join(dir, "node_modules", "left-pad", "node_modules", "inner"), { recursive: true });
  writeFileSync(join(dir, "node_modules", "left-pad", "index.js"), "module.exports = 'padded';");
  mkdirSync(join(dir, "apps", "web", "node_modules", "react"), { recursive: true });
  writeFileSync(join(dir, "apps", "web", "node_modules", "react", "index.js"), "precious");
  mkdirSync(join(dir, ".venv", "lib"), { recursive: true });
  return { dir, git };
}

test("a new worktree gets the user's installed dependencies linked, invisible to git", () => {
  const { dir, git } = repo();
  const wm = new WorktreeManager(dir, tmp("orhoai-home-"));
  const wt = wm.create("r1", "a");
  assert.deepEqual(wt.prepared.linked.sort(), [".venv", "apps/web/node_modules", "node_modules"]);
  assert.deepEqual(wt.prepared.warnings, []);
  assert.ok(lstatSync(join(wt.path, "node_modules")).isSymbolicLink());
  // The task's checks can use them.
  const out = execFileSync("node", ["-e", "process.stdout.write(require('left-pad'))"], {
    cwd: wt.path,
    encoding: "utf8",
  });
  assert.equal(out, "padded");
  // git sees nothing new, and committing everything adds no link.
  assert.equal(git(wt.path, "status", "--porcelain"), "");
  git(wt.path, "add", "-A");
  assert.equal(git(wt.path, "diff", "--cached", "--name-only"), "");
  const exclude = readFileSync(join(dir, ".git", "info", "exclude"), "utf8");
  assert.match(exclude, /# OrhoAI dependency links/);
  for (const p of ["/node_modules", "/apps/web/node_modules", "/.venv"])
    assert.ok(exclude.split(/\r?\n/).includes(p), p);
  // Idempotent: the existing worktree is returned without preparing again.
  assert.equal(wm.create("r1", "a").prepared, undefined);
});

test("removing a worktree never deletes the user's real dependency folders", () => {
  const { dir } = repo();
  const wm = new WorktreeManager(dir, tmp("orhoai-home-"));
  const wt = wm.create("r1", "a");
  wm.remove("r1", "a", { deleteBranch: true });
  assert.equal(existsSync(wt.path), false);
  assert.equal(readFileSync(join(dir, "apps", "web", "node_modules", "react", "index.js"), "utf8"), "precious");
  assert.ok(existsSync(join(dir, "node_modules", "left-pad", "index.js")));
  assert.ok(existsSync(join(dir, ".venv", "lib")));
  // Startup recovery goes through the same safe path.
  const again = wm.create("r2", "b");
  wm.recover(() => false);
  assert.equal(existsSync(again.path), false);
  assert.ok(existsSync(join(dir, "node_modules", "left-pad", "index.js")));
});

test("project setup commands run in new worktrees; a failure is reported", () => {
  const { dir } = repo();
  const ok = new WorktreeManager(dir, tmp("orhoai-home-"), [
    "node -e \"require('fs').writeFileSync('setup-ran.txt', '1')\"",
  ]);
  const wt = ok.create("r1", "a");
  assert.equal(wt.prepared.setupError, undefined);
  assert.ok(existsSync(join(wt.path, "setup-ran.txt")));
  assert.match(
    wt.prepared.warnings.join(" "),
    /created 1 untracked file\(s\) that the task could commit: setup-ran\.txt/,
  );
  // A setup step that rewrites a tracked file is reverted: the task starts clean.
  const rw = new WorktreeManager(dir, tmp("orhoai-home-"), [
    "node -e \"require('fs').writeFileSync('README.md', 'changed')\"",
  ]);
  const wt2 = rw.create("r1", "c");
  assert.equal(readFileSync(join(wt2.path, "README.md"), "utf8").trim(), "r");
  assert.match(wt2.prepared.warnings.join(" "), /Reverted 1 tracked file\(s\) that preparing changed: README\.md/);
  const bad = new WorktreeManager(dir, tmp("orhoai-home-"), ['node -e "process.exit(3)"']);
  assert.match(bad.create("r1", "b").prepared.setupError, /Setup command failed: node -e/);
});
