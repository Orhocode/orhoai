<div align="center">

<img src="docs/images/logo.svg" width="72" alt="" />

# OrhoAI

**An open-source agent orchestra for your codebase.**

You plan with one lead agent. It splits the work, runs Claude Code, Codex, Antigravity
and other coding agents in parallel, each in its own git worktree, checks every change
with your tests, reviews the diff, and merges what passes. You watch it all live.

[![CI](https://github.com/Orhocode/orhoai/actions/workflows/ci.yml/badge.svg)](https://github.com/Orhocode/orhoai/actions/workflows/ci.yml)
![License: MIT](https://img.shields.io/badge/license-MIT-8f7dff)
![Status: early](https://img.shields.io/badge/status-early%20development-3cc6b4)

[Quick start](#quick-start) · [How it works](#how-it-works) · [Architecture](docs/ARCHITECTURE.md) · [Roadmap](docs/ROADMAP.md) · [Contributing](CONTRIBUTING.md) · [Türkçe](#türkçe)

<img src="docs/images/running.png" alt="OrhoAI control room: tasks running in parallel with live agent output" width="100%" />

</div>

## Why OrhoAI?

Agent IDEs let you run many coding agents side by side, but you still drive each one
yourself. OrhoAI puts a **lead agent** in charge:

- **You talk to one agent.** The lead reads your repo, asks what it needs, and proposes a
  plan: tasks, who does each one, and the commands that prove each task is done.
- **Nothing runs until you approve.** Ask for changes in the chat, then press _Approve & run_.
- **Workers run in parallel and in isolation.** Each task gets its own git worktree and
  branch, so agents never step on each other or on your checkout.
- **Every change is checked twice.** Your acceptance commands (tests, lint, build) must
  pass, then the lead reviews the diff against the task. Failures go back to the worker
  with the reason, and it fixes them.
- **You stay in control.** A live control room shows every task, every agent's output,
  every lead decision and the cost. Stop at any time. Your own branches are never
  touched: you get one integration branch to review and merge.

## Screenshots

| Start a run                                                                    | Approve the plan                                                                      |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| <img src="docs/images/new-run.png" alt="New run: goal, repository and team" /> | <img src="docs/images/plan.png" alt="The lead's plan, ready to approve" />            |
| **Watch the workers**                                                          | **Review the result**                                                                 |
| <img src="docs/images/running.png" alt="Tasks running with live output" />     | <img src="docs/images/finished.png" alt="Finished run with the integration branch" /> |

## Supported agents

OrhoAI runs the agent CLIs you already use, signed in with your own accounts and
subscriptions. It never sees your passwords or API keys.

| Agent                                                 | Lead | Worker | Accounts           | Models                            |
| ----------------------------------------------------- | :--: | :----: | ------------------ | --------------------------------- |
| [Claude Code](https://docs.anthropic.com/claude-code) |  ✅  |   ✅   | many, side by side | Opus / Sonnet / Haiku             |
| [Codex CLI](https://github.com/openai/codex)          |      |   ✅   | many, side by side | from your plan                    |
| [Antigravity CLI](https://antigravity.google) (`agy`) |  ✅  |   ✅   | one per computer   | from your plan (`agy models`)     |
| [OpenCode](https://opencode.ai)                       |      |   ✅   | one per computer   | free models, any provider, Ollama |
| Gemini CLI                                            |      |   🧪   | one per computer   |                                   |

More adapters are welcome: see [#5](https://github.com/Orhocode/orhoai/issues/5). An adapter is one file.

## Quick start

**You need** Node.js 22+, Git, and at least one agent CLI above, installed and signed in.

```bash
git clone https://github.com/Orhocode/orhoai.git
cd orhoai
npx pnpm@9 install
npx pnpm@9 app
```

The app opens on **New run**. Without a folder, OrhoAI creates a throwaway **sandbox
repo**, which is the safest way to try it. Pick one of the examples, press
_Start planning_, then _Approve & run_.

To work on a real project, click **Sandbox repo** and choose a git repository. OrhoAI only
writes to its own `orhoai/<run>/…` branches.

<details>
<summary><b>Prefer the terminal?</b></summary>

```bash
npx pnpm@9 orho                 # sandbox repo
npx pnpm@9 orho path/to/repo    # your repository
```

Chat with the lead, type `y` to approve, and watch the workers' output stream by.
`ORHOAI_LEAD`, `ORHOAI_WORKERS=builder=claude-code,tester=antigravity` and
`ORHOAI_REVIEW=off` change the team.
</details>

<details>
<summary><b>Drive OrhoAI from another agent (MCP)</b></summary>

OrhoAI ships an MCP server, so Claude Code, Codex, Antigravity or any MCP client can start
runs, answer the lead, approve plans and follow progress. Build once (`npx pnpm@9 -r build`),
then register it, for example with Claude Code:

```bash
claude mcp add orhoai -- node /absolute/path/to/orhoai/packages/mcp/dist/main.js
```

Tools: `start_run`, `send_message`, `approve_run`, `get_run`, `get_task_output`,
`get_diff`, `cancel_run`, `list_runs`. Runs are shared with the app.
</details>

## How it works

```
 you ⇄ lead agent ──► plan (tasks · assignees · acceptance commands) ──► you approve
                                         │
          ┌──────────────────────────────┼──────────────────────────────┐
          ▼                              ▼                              ▼
   worktree: task A               worktree: task B               worktree: task C
   Claude Code                    Antigravity                    (after A and B)
          │ run checks ─► lead review ─► commit on orhoai/<run>/<task>  │
          └──────────────────────────────┬──────────────────────────────┘
                                         ▼
                          orhoai/<run>/_integration ──► you merge or open a PR
```

1. **Plan.** The lead reads the repository and the conversation, then answers with
   questions or a structured plan, which is validated (ids, workers, dependency cycles).
2. **Schedule.** Tasks start as soon as their dependencies are done, up to your
   parallelism limit. A task's worktree starts from the branches it depends on.
3. **Execute.** The worker gets a brief with scope and acceptance commands, and may run
   those commands itself to check its work.
4. **Gate and review.** OrhoAI runs the acceptance commands, then the lead reviews the diff
   (scope, bugs, leftover debug code). Problems go back to the worker, up to 3 attempts.
5. **Integrate.** All task branches are merged into one integration branch.

Everything is an event in an append-only log (`~/.orhoai/runs`), which is how the UI
updates live and how runs survive restarts. Details are in the [architecture](docs/ARCHITECTURE.md).

## Accounts and cost

- **Multiple accounts:** add several Claude Code or Codex accounts (work, personal, free
  plan) under _Agents & accounts_ and choose which one is active. Sign-in happens in the
  agent's own CLI.
- **Models:** the model pickers list what the active account can actually use.
- **Cost:** agents bill your existing subscriptions or plans. The cost shown in the app is
  what the agents report (for subscriptions, Claude Code reports an API-equivalent
  estimate, not a charge).

## Project layout

```
apps/desktop        Electron + React app: planning chat, control room, agents & accounts
packages/core       orchestrator: lead, scheduler, worktrees, gates, review, events, accounts
packages/adapters   one adapter per coding agent CLI
packages/mcp        MCP server: drive OrhoAI from any MCP-capable agent
packages/shared     domain types and the event model
scripts/            terminal front end (orho), live demo, adapter verification
```

## Development

```bash
npx pnpm@9 install
npx pnpm@9 test               # build + unit and end-to-end tests (fake agents)
npx pnpm@9 typecheck
npx pnpm@9 app:dev            # desktop app with hot reload
npx pnpm@9 verify:adapters    # check installed agent CLIs for real
npx pnpm@9 demo               # two real agents build and test a module, live
```

## Contributing

Contributions are welcome! Start with [CONTRIBUTING.md](CONTRIBUTING.md) and the
[good first issues](https://github.com/Orhocode/orhoai/labels/good%20first%20issue). New
agent adapters are a great first contribution. For bigger ideas, open a
[discussion](https://github.com/Orhocode/orhoai/discussions).

## License

[MIT](LICENSE)

---

## Türkçe

**OrhoAI**, kod tabanın için açık kaynaklı bir **ajan orkestrasyonu**.

- Bir **şef ajan** ile ne yapılacağını konuşursun. Şef repoyu inceler, sorular sorar ve
  bir plan önerir: görevler, her görevi hangi ajanın yapacağı ve kabul kriterleri.
- Sen **onaylamadan** hiçbir şey çalışmaz.
- Onaydan sonra Claude Code, Codex ve Antigravity gibi ajanlar, her biri kendi git
  worktree'sinde **paralel** çalışır.
- Her değişiklik önce testlerden geçer, sonra şef tarafından incelenir. Sorun varsa iş,
  sebebiyle birlikte ajana geri döner.
- Sonunda her şey tek bir entegrasyon branch'inde birleştirilir. **Senin branch'lerine
  dokunulmaz.**
- Tüm süreci canlı bir **kontrol odasından** izlersin. Arayüz İngilizce ve Türkçe.

**Hızlı başlangıç:** Node.js 22+, Git ve kurulu, giriş yapılmış en az bir ajan CLI'ı gerekir.

```bash
git clone https://github.com/Orhocode/orhoai.git
cd orhoai
npx pnpm@9 install
npx pnpm@9 app
```

Klasör seçmezsen OrhoAI geçici bir sandbox repo kullanır, projelerine dokunulmaz.
Ayrıntılar için: [Mimari](docs/ARCHITECTURE.md) · [Yol haritası](docs/ROADMAP.md)
