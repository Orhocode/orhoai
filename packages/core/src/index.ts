/**
 * @orhoai/core — the orchestrator.
 *
 * Planned modules (see docs/ARCHITECTURE.md):
 *  - event-store   append-only event log (SQLite)
 *  - worktrees     create / clean git worktrees per task
 *  - scheduler     dependency-aware task queue, parallel lanes
 *  - lead          the lead agent: planning chat, dispatch, review
 *  - gates         acceptance commands (tests, lint, typecheck)
 *  - budget        per-agent and per-run spending limits
 *  - approvals     human-in-the-loop queue for risky actions
 */
export * from "./accounts.js";
export * from "./scheduler.js";
export * from "./worktree-guard.js";
