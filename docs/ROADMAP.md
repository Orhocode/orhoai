# Roadmap

## Phase 1 — Foundation (end-to-end loop)

- [x] Monorepo, CI, lint (ESLint + Prettier), tests (node:test)
- [x] Adapters: Claude Code, Codex, Antigravity CLI, Gemini CLI (headless) + detection
- [x] Multiple accounts per agent and account switching
- [x] Event store (append-only JSONL, SQLite later) and run projection
- [x] Worktree manager
- [x] Scheduler with dependencies, parallel lanes, per-agent limits, retries and cancel
- [x] Lead agent: planning conversation, structured plans, approval, orchestrated run with integration branch (`pnpm orho`)
- [x] Lead agent: diff review (approve / request changes, scope check)
- [x] Orchestration MCP server
- [x] Acceptance gates with retry, task executor, live end-to-end demo with real agents
- [x] Desktop shell (Electron + React)
- [x] Planning chat + plan approval
- [x] Control room: task board, live output, stop
- [x] Team settings and `orhoai.config.json`

## Phase 2 — Quality & control

- [x] Diff review with inline comments back to agents
- [x] Lead review and reassign on failure
- [x] Usage & limits screen, quota detection and automatic account switching (workers and lead)
- [x] Budgets (spending and token caps per run)
- [x] Approval queue for risky changes (dependencies, deletions, CI, secrets)
- [x] Project memory (private notes per project + shared `.orhoai/memory.md`)
- [x] Kanban board view (switch between dependency steps and status columns)
- [x] Interactive terminal panes (shell in a task worktree; resume the agent's own session there)
- [ ] Split view, command palette

## Phase 3 — Ecosystem

- [x] OpenCode adapter (free models, any provider, Ollama)
- [ ] More adapters: Aider, Ollama (direct), Cursor CLI, Kimi, Qwen Code, …
- [ ] Plugin system (adapters, panels, themes)
- [ ] Embedded browser pane
- [ ] Scheduled runs and webhook triggers (GitHub, Slack)

## Phase 4 — Anywhere

- [ ] Remote hosts (SSH, cloud VMs)
- [ ] Mobile companion: notifications and approvals
- [ ] Multi-repo runs
