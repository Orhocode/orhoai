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
