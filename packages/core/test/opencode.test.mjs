import { test } from "node:test";
import assert from "node:assert/strict";
import { openCodeEvents, builtinAdapters } from "@orhoai/adapters";

test("openCodeEvents renders text and tool calls and sums usage across chunks", () => {
  const ev = openCodeEvents();
  const lines = [
    { type: "step_start", part: {} },
    { type: "tool_use", part: { tool: "write", state: { title: "hello.txt" } } },
    { type: "step_finish", part: { tokens: { input: 100, output: 5 }, cost: 0.01 } },
    { type: "text", part: { text: "Done." } },
    { type: "step_finish", part: { tokens: { input: 50, output: 2 }, cost: 0 } },
  ].map((e) => JSON.stringify(e) + "\n");
  const all = lines.join("");
  // Split mid-line to check buffering.
  const out = ev.push(all.slice(0, 30)) + ev.push(all.slice(30)) + ev.push("\n");
  assert.equal(out, "› write hello.txt\nDone.\n");
  assert.deepEqual(ev.usage, { inputTokens: 150, outputTokens: 7, costUsd: 0.01 });
  assert.equal(ev.summary, "Done.");
  assert.equal(ev.push("plain warning\n"), "plain warning\n");
});

test("OpenCode is a built-in adapter", () => {
  const a = builtinAdapters.find((x) => x.key === "opencode");
  assert.equal(a.accounts.mode, "single");
});

test("claudeStreamEvents renders tool calls and text and reads cost and tokens from the result line", async () => {
  const { claudeStreamEvents, claudeUsage } = await import("@orhoai/adapters");
  const ev = claudeStreamEvents();
  const lines = [
    { type: "system", subtype: "init" },
    { type: "assistant", message: { content: [{ type: "thinking", thinking: "" }] } },
    { type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: "a.txt" } }] } },
    { type: "rate_limit_event", rate_limit_info: {} },
    { type: "assistant", message: { content: [{ type: "text", text: "Done." }] } },
    {
      type: "result",
      total_cost_usd: 0.02,
      usage: {
        input_tokens: 17,
        cache_creation_input_tokens: 8000,
        cache_read_input_tokens: 50000,
        output_tokens: 300,
      },
    },
  ].map((e) => JSON.stringify(e) + "\n");
  const all = lines.join("");
  const out = ev.push(all.slice(0, 50)) + ev.push(all.slice(50)) + ev.push("\n");
  assert.equal(out, "› Write a.txt\nDone.\n");
  assert.deepEqual(ev.usage, { inputTokens: 8017, outputTokens: 300, costUsd: 0.02 });
  assert.equal(ev.summary, "Done.");
  assert.deepEqual(claudeUsage(undefined), { inputTokens: 0, outputTokens: 0 });
});

test("resume finds the session of this exact worktree", async () => {
  const { newestSessionIn, findCodexSession, samePath } = await import("@orhoai/adapters");
  const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const wt = join(tmpdir(), "wt", "run-1", "task-a");
  const other = join(tmpdir(), "wt", "run-2", "task-b");
  assert.equal(
    newestSessionIn(wt, [
      { id: "s-other", directory: other, updated: 30 },
      { id: "s-old", directory: wt, updated: 10 },
      { id: "s-new", directory: wt.toUpperCase() === wt ? wt : wt, updated: 20 },
      { id: 5, directory: wt, updated: 99 },
    ]),
    "s-new",
  );
  assert.equal(newestSessionIn(wt, []), undefined);
  assert.ok(samePath(wt + "/", wt));

  const home = mkdtempSync(join(tmpdir(), "codex-home-"));
  const day = join(home, "sessions", "2026", "12", "15");
  mkdirSync(day, { recursive: true });
  const meta = (id, cwd) => JSON.stringify({ type: "session_meta", payload: { id, session_id: id, cwd } }) + "\n{}\n";
  writeFileSync(join(day, "rollout-2026-12-15T10-00-00-a.jsonl"), meta("mine-old", wt));
  writeFileSync(join(day, "rollout-2026-12-15T11-00-00-b.jsonl"), meta("mine-new", wt));
  writeFileSync(join(day, "rollout-2026-12-15T12-00-00-c.jsonl"), meta("theirs", other));
  assert.equal(findCodexSession(home, wt), "mine-new");
  assert.equal(findCodexSession(home, join(tmpdir(), "nowhere")), undefined);
});
