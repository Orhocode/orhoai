/**
 * @orhoai/core — the orchestrator.
 *
 * Planned modules (see docs/ARCHITECTURE.md):
 *  - event-store   append-only event log (JSONL now, SQLite later) + projection
 *  - worktrees     create / clean git worktrees per task
 *  - scheduler     dependency-aware task queue, parallel lanes
 *  - lead          the lead agent: planning chat, dispatch, review
 *  - gates         acceptance commands (tests, lint, typecheck)
 *  - budget        per-agent and per-run spending limits
 *  - approvals     human-in-the-loop queue for risky actions
 */
export * from "./accounts.js";
export * from "./apply.js";
export * from "./approvals.js";
export * from "./budget.js";
export * from "./event-store.js";
export * from "./executor.js";
export * from "./failover.js";
export * from "./gates.js";
export * from "./lead.js";
export * from "./memory.js";
export * from "./orchestrator.js";
export * from "./outputs.js";
export * from "./plan.js";
export * from "./reassign.js";
export * from "./review.js";
export * from "./risk.js";
export * from "./runs.js";
export * from "./projection.js";
export * from "./scheduler.js";
export * from "./steer.js";
export * from "./team.js";
export * from "./usage.js";
export * from "./worktree-guard.js";
export * from "./worktrees.js";
