import { test } from "node:test";
import assert from "node:assert/strict";
import { bashRules } from "../../adapters/dist/index.js";
import { buildWorkerPrompt } from "../dist/index.js";

test("acceptance commands become exact Bash rules; package scripts allow extra args", () => {
  assert.deepEqual(bashRules(["npm test", `node -e "process.exit(0)"`, "  ", "npm test"]), [
    "Bash(npm test)",
    "Bash(npm test:*)",
    "PowerShell(npm test)",
    "PowerShell(npm test:*)",
    `Bash(node -e "process.exit(0)")`,
    `PowerShell(node -e "process.exit(0)")`,
  ]);
});

test("arbitrary commands are not widened", () => {
  assert.deepEqual(bashRules(["node --test"]), ["Bash(node --test)", "PowerShell(node --test)"]);
  assert.ok(!bashRules(["rm -rf build && npm test"]).some((r) => r === "Bash(rm:*)"));
});

test("the worker is told it may run its checks", () => {
  const p = buildWorkerPrompt({
    id: "a",
    runId: "r",
    title: "A",
    brief: "b",
    scope: [],
    acceptance: ["npm test"],
    dependsOn: [],
    status: "queued",
    attempts: 0,
    maxAttempts: 1,
  });
  assert.match(p, /You are allowed to run them/);
});

test("with a check script the worker gets one plain command", async () => {
  const { mkdtempSync, readFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const { writeCheckScript } = await import("../dist/index.js");
  const dir = mkdtempSync(join(tmpdir(), "orhoai-chk-"));
  const work = mkdtempSync(join(tmpdir(), "orhoai-wt-"));
  const cmd = writeCheckScript(dir, "r1-a", work, [
    `node -e "console.log('a'||'b')"`,
    `node -e "process.exit(require('fs').existsSync('x')?0:3)"`,
  ]);
  assert.match(cmd, /^node "[^"]+\.mjs"$/);
  const file = cmd.slice(6, -1);
  assert.match(readFileSync(file, "utf8"), /existsSync/);
  assert.throws(
    () => execFileSync("node", [file], { stdio: "pipe" }),
    (e) => e.status === 3 && /FAILED \(exit 3\)/.test(String(e.stdout)),
  );
  const p = buildWorkerPrompt(
    {
      id: "a",
      runId: "r",
      title: "A",
      brief: "b",
      scope: [],
      acceptance: ["npm test"],
      dependsOn: [],
      status: "queued",
      attempts: 0,
      maxAttempts: 1,
    },
    undefined,
    cmd,
  );
  assert.ok(p.includes(cmd));
});
