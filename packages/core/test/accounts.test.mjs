import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AccountStore, DEFAULT_ACCOUNT } from "../dist/index.js";

const isolated = {
  key: "claude-code",
  displayName: "Claude Code",
  accounts: { mode: "isolated", envVar: "CLAUDE_CONFIG_DIR", loginCommand: [], logoutCommand: [] },
};
const single = {
  key: "antigravity",
  displayName: "Antigravity CLI",
  accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
};
const store = () => new AccountStore(mkdtempSync(join(tmpdir(), "orhoai-acc-")));

test("default account adds no environment", () => {
  const s = store();
  assert.equal(s.activeId("claude-code"), DEFAULT_ACCOUNT);
  assert.deepEqual(s.env(isolated), {});
});

test("an isolated account gets its own config dir and becomes active on request", () => {
  const s = store();
  const work = s.add(isolated, "work", "opus");
  assert.ok(existsSync(s.dir(work)));
  s.setActive("claude-code", work.id);
  assert.deepEqual(s.env(isolated), { CLAUDE_CONFIG_DIR: s.dir(work) });
  assert.equal(s.model(isolated), "opus");
});

test("removing the active account falls back to default and deletes its dir", () => {
  const s = store();
  const a = s.add(isolated, "temp");
  s.setActive("claude-code", a.id);
  s.remove(a.id);
  assert.equal(s.activeId("claude-code"), DEFAULT_ACCOUNT);
  assert.equal(existsSync(s.dir(a)), false);
});

test("single-account CLIs cannot get profiles", () => {
  assert.throws(() => store().add(single, "second"), /one sign-in per computer/);
});
