<div align="center">

# OrhoAI

**The open-source agent development environment with an autonomous lead agent.**

Plan with one lead agent. It splits the work, runs Claude Code, Codex, Antigravity and other
coding agents in parallel, each in its own git worktree, gates every change on tests,
reviews the diff and merges — while you watch from a live control room.

`Status: early development (Phase 1)` · `License: MIT`

[Türkçe](#türkçe) · [Architecture](docs/ARCHITECTURE.md) · [Roadmap](docs/ROADMAP.md) · [Contributing](CONTRIBUTING.md)

</div>

---

## Why OrhoAI?

Agent IDEs let you run many coding agents side by side — but *you* still drive each one.
OrhoAI adds a **lead agent** on top:

1. **Plan together.** You talk to the lead. It asks clarifying questions and drafts a plan:
   a task tree with an assignee, a file scope and acceptance checks for every task.
2. **Approve.** Nothing runs until you approve (and edit) the plan.
3. **Autonomous execution.** The lead dispatches tasks to worker agents in isolated
   worktrees, runs the acceptance gate, reviews diffs, retries or reassigns failures,
   and merges what passes.
4. **Watch & steer.** A control room shows every agent's live terminal, the task graph,
   diffs, cost and a queue of decisions that need you.

## Features (planned)

| Area | Highlights |
|---|---|
| **Lead agent** | planning chat · editable task tree · plan approval · dispatch · review · retry/reassign |
| **Agents** | adapter per CLI: Claude Code, Codex, Antigravity CLI, Gemini CLI, Aider, OpenCode, Ollama, … · roles & permission levels |
| **Isolation** | one git worktree per task · scoped files · no agent touches another's work |
| **Quality gates** | tests / lint / typecheck must pass · lead reviews the diff · inline comments sent back to agents |
| **Control room** | live terminals · task graph · status per agent · cost & quota meters · kill switch |
| **Workspace** | split panes · real PTY terminals · diff viewer · embedded browser · command palette |
| **Memory** | project memory in the repo (`.orhoai/memory`) · shared transcript of who did what |
| **Governance** | approval queue for risky actions · budgets · append-only event log |
| **Automation** | scheduled runs · webhooks (GitHub, Slack, …) · MCP server · plugins |

See the full plan in the [roadmap](docs/ROADMAP.md).

## Repository layout

```
apps/desktop        Electron app (UI)
packages/core       orchestrator: lead agent, scheduler, worktrees, gates, budget
packages/adapters   one adapter per coding agent CLI
packages/shared     domain types and the event model
docs/               architecture and roadmap
```

## Requirements

- Node.js 22+ and pnpm 9+
- Git 2.40+
- At least one coding agent CLI, signed in with your own account
  (e.g. `claude`, `codex`, `agy`). OrhoAI never handles your API keys or passwords;
  it runs the CLIs you already use.

## Development

```bash
pnpm install
pnpm typecheck                     # build packages + typecheck everything
pnpm --filter @orhoai/desktop dev  # run the desktop app with hot reload
```

## Contributing

Contributions are welcome — read [CONTRIBUTING.md](CONTRIBUTING.md). Good first issues
are labelled `good first issue`. A new agent adapter is a great first contribution.

## License

[MIT](LICENSE)

---

## Türkçe

**OrhoAI**, açık kaynaklı bir ajan geliştirme ortamıdır. Bir **şef ajan** ile ne
yapacağınızı konuşursunuz; şef planı çıkarır, siz onaylarsınız. Ardından şef işi
görevlere böler, Claude Code, Codex, Gemini gibi ajanları her biri kendi git
worktree'sinde paralel çalıştırır, testlerden geçirir, diff'leri inceler ve birleştirir.
Siz her şeyi canlı bir kontrol odasından izler, gerektiğinde müdahale edersiniz.

Ayrıntılar: [Mimari](docs/ARCHITECTURE.md) · [Yol haritası](docs/ROADMAP.md)
