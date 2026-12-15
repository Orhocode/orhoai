import { test } from "node:test";
import assert from "node:assert/strict";
import { bashRules } from "../../adapters/dist/index.js";
import { buildWorkerPrompt } from "../dist/index.js";

test("acceptance commands become exact Bash rules; package scripts allow extra args", () => {
  assert.deepEqual(bashRules(["npm test", `node -e "process.exit(0)"`, "pnpm run lint", "  ", "npm test"]), [
    "Bash(npm test)",
    "Bash(npm test:*)",
    `Bash(node -e "process.exit(0)")`,
    "Bash(pnpm run lint)",
    "Bash(pnpm run lint:*)",
  ]);
});

test("arbitrary commands are not widened", () => {
  assert.deepEqual(bashRules(["node --test"]), ["Bash(node --test)"]);
  assert.ok(!bashRules(["rm -rf build && npm test"]).some((r) => r === "Bash(rm:*)"));
});

test("the worker is told it may run its checks", () => {
  const p = buildWorkerPrompt({ id: "a", runId: "r", title: "A", brief: "b", scope: [], acceptance: ["npm test"], dependsOn: [], status: "queued", attempts: 0, maxAttempts: 1 });
  assert.match(p, /You are allowed to run them/);
});
