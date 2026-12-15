import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedFiles, revertWorktree } from "../dist/index.js";

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "orhoai-guard-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir });
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  writeFileSync(join(dir, "a.txt"), "original\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return dir;
}

test("clean worktree has no changes", () => {
  assert.deepEqual(changedFiles(repo()), []);
});

test("detects edits and new files, then reverts them", () => {
  const dir = repo();
  writeFileSync(join(dir, "a.txt"), "edited\n");
  writeFileSync(join(dir, "new.txt"), "x");
  assert.deepEqual(changedFiles(dir).sort(), ["a.txt", "new.txt"]);
  revertWorktree(dir);
  assert.deepEqual(changedFiles(dir), []);
});

test("line-ending-only rewrites are not changes (core.autocrlf=true)", () => {
  const dir = repo();
  execFileSync("git", ["config", "core.autocrlf", "true"], { cwd: dir });
  writeFileSync(join(dir, "a.txt"), "original\r\n");
  assert.deepEqual(changedFiles(dir), []);
  writeFileSync(join(dir, "a.txt"), "original\n");
  assert.deepEqual(changedFiles(dir), []);
});
