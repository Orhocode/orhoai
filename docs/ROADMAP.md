# Roadmap

## Phase 1 — Foundation (end-to-end loop)
- [ ] Monorepo, CI, lint, test setup
- [x] Adapters: Claude Code, Codex, Antigravity CLI, Gemini CLI (headless) + detection
- [x] Multiple accounts per agent and account switching
- [x] Event store (append-only JSONL, SQLite later) and run projection
- [x] Worktree manager
- [x] Scheduler with dependencies, parallel lanes, per-agent limits, retries and cancel
- [x] Lead agent: planning conversation, structured plans, approval, orchestrated run with integration branch (`pnpm orho`)
- [x] Lead agent: diff review (approve / request changes, scope check)
- [ ] Orchestration MCP server
- [x] Acceptance gates with retry, task executor, live end-to-end demo with real agents
- [x] Desktop shell (Electron + React)
- [x] Planning chat + plan approval
- [x] Control room: task board, live output, stop
- [x] Team settings and `orhoai.config.json`

## Phase 2 — Quality & control
- [ ] Diff review with inline comments back to agents
- [ ] Lead review and reassign on failure
- [ ] Budgets, cost/token tracking, quota detection and account switching
- [ ] Approval queue for risky actions
- [ ] Project memory (`.orhoai/memory`)
- [ ] Kanban board view
- [ ] Interactive PTY panes, split view, command palette

## Phase 3 — Ecosystem
- [ ] More adapters: Aider, OpenCode, Ollama, Cursor CLI, Kimi, Qwen Code, …
- [ ] Plugin system (adapters, panels, themes)
- [ ] MCP server so external agents can join a run
- [ ] Embedded browser pane
- [ ] Scheduled runs and webhook triggers (GitHub, Slack)

## Phase 4 — Anywhere
- [ ] Remote hosts (SSH, cloud VMs)
- [ ] Mobile companion: notifications and approvals
- [ ] Multi-repo runs
