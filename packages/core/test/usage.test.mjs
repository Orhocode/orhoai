import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeUsage } from "../dist/index.js";
import { parseAgyUsage, parseCodexRateLimits, windowLabel } from "@orhoai/adapters";

const ev = (agentId, at, inputTokens, outputTokens, costUsd) => ({
  runId: "r",
  seq: 1,
  event: { type: "agent.usage", agentId, inputTokens, outputTokens, costUsd, at },
});

test("summarizeUsage attributes lead and workers to adapters and buckets by time", () => {
  const now = new Date("2026-12-15T12:00:00Z");
  const out = summarizeUsage(
    [
      {
        lead: "claude-code",
        workers: { codex: "codex" },
        events: [
          ev("lead", "2026-12-15T11:00:00Z", 100, 50, 0.1),
          ev("codex", "2026-12-14T20:00:00Z", 10, 5),
          ev("codex", "2026-12-01T00:00:00Z", 1, 1),
          ev("ghost", "2026-12-15T11:00:00Z", 999, 999),
        ],
      },
    ],
    now,
  );
  const claude = out.find((u) => u.adapter === "claude-code");
  const codex = out.find((u) => u.adapter === "codex");
  assert.equal(out.length, 2);
  assert.deepEqual(claude.last5h, { inputTokens: 100, outputTokens: 50, costUsd: 0.1, calls: 1 });
  assert.equal(codex.last5h.calls, 0);
  assert.equal(codex.last24h.calls, 1);
  assert.equal(codex.last7d.calls, 1);
  assert.equal(codex.total.calls, 2);
  assert.equal(codex.daily.length, 14);
  assert.equal(claude.daily.at(-1).tokens, 150);
});

test("parseAgyUsage turns remaining percentages into used ones", () => {
  const r = parseAgyUsage(
    "Gemini Models\tWeekly Limit Remaining\t93%\t2026-12-21T17:03:07Z\nGemini Models\tFive Hour Limit Remaining\t100%\t\nnoise\n",
  );
  assert.equal(r.windows.length, 2);
  assert.deepEqual(r.windows[0], { label: "Gemini Models · Weekly", usedPercent: 7, resetsAt: "2026-12-21T17:03:07Z" });
  assert.equal(r.windows[1].label, "Gemini Models · 5 hours");
  assert.equal(r.windows[1].resetsAt, undefined);
  assert.equal(parseAgyUsage("Not signed in"), undefined);
});

test("parseCodexRateLimits reads primary and secondary windows", () => {
  const r = parseCodexRateLimits({
    primary: { used_percent: 22, window_minutes: 43200, resets_at: 1797360515 },
    secondary: { used_percent: 5, window_minutes: 300 },
    plan_type: "free",
  });
  assert.equal(r.plan, "free");
  assert.equal(r.windows[0].label, "Monthly");
  assert.equal(r.windows[0].usedPercent, 22);
  assert.ok(r.windows[0].resetsAt.startsWith("2026-"));
  assert.equal(r.windows[1].label, "5 hours");
  assert.equal(windowLabel(10080), "Weekly");
  assert.equal(parseCodexRateLimits({ primary: null }), undefined);
});
