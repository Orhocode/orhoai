import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeGateFailure, runGate } from "../dist/index.js";

const dir = () => mkdtempSync(join(tmpdir(), "orhoai-gate-"));

test("passes when every command exits 0", async () => {
  const g = await runGate(['node -e "console.log(1)"', 'node -e "console.log(2)"'], dir());
  assert.equal(g.ok, true);
  assert.equal(g.results.length, 2);
  assert.match(g.results[1].output, /2/);
});

test("stops at the first failure and describes it", async () => {
  const g = await runGate(
    ["node -e \"console.error('expected 3 got 4'); process.exit(2)\"", 'node -e "console.log(9)"'],
    dir(),
  );
  assert.equal(g.ok, false);
  assert.equal(g.results.length, 1);
  assert.equal(g.results[0].exitCode, 2);
  const why = describeGateFailure(g);
  assert.match(why, /exited with code 2/);
  assert.match(why, /expected 3 got 4/);
});

test("times out a hanging command", async () => {
  const g = await runGate(['node -e "setTimeout(()=>{}, 60000)"'], dir(), { timeoutMs: 500 });
  assert.equal(g.ok, false);
  assert.equal(g.results[0].timedOut, true);
  assert.match(describeGateFailure(g), /timed out/);
});
