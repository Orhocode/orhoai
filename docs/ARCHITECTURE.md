# OrhoAI Architecture

> Status: design draft for Phase 1. Open an issue to discuss changes.

## 1. Goals

- **Lead-agent orchestration.** The user plans with one lead agent; the lead runs many
  worker agents autonomously and reports back.
- **Vendor neutral.** Any coding agent CLI can be a lead or a worker through an adapter.
- **Safe by default.** Isolation per task, mandatory quality gates, approvals for risky
  actions, budgets, and a full audit trail.
- **Local first.** Runs on the user's machine with the user's own agent subscriptions.
  No cloud relay, no key handling.
- **Observable.** Everything the UI shows is derived from one append-only event log.

## 2. System overview

```
┌─────────────────────────── Desktop app (Electron) ───────────────────────────┐
│  Planning chat │ Plan editor │ Control room │ Panes: terminal / diff / browser │
└───────────────────────────────▲──────────────────────────────────────────────┘
                                │ IPC (typed events + commands)
┌───────────────────────────────┴──── @orhoai/core ────────────────────────────┐
│  Lead agent ─► Scheduler ─► Worker lanes ─► Gates ─► Review ─► Merge          │
│       │            │             │            │                               │
│   Planner      Worktrees     Adapters      Budget / Approvals                 │
│                                                                               │
│                Event store (append-only JSONL)    ·  Project memory           │
└───────────────────────────────▲──────────────────────────────────────────────┘
                                │ spawn (headless CLI / PTY)
            claude -p   ·   codex exec   ·   agy -p   ·   gemini -p   ·   …
```

## 3. Lifecycle of a run

1. **Plan** — The user chats with the lead agent in _planning mode_ (read-only access to
   the repo). The lead asks clarifying questions, then emits a structured `Plan`:
   tasks with `brief`, `scope`, `acceptance`, `dependsOn` and a suggested `assignee`.
2. **Approve** — The plan is shown as an editable task tree. Nothing executes until the
   user approves. Edits are recorded as events.
3. **Schedule** — The scheduler picks tasks whose dependencies are done and starts them
   in parallel lanes (configurable concurrency).
4. **Execute** — For each task: create a worktree (outside the repo) on branch
   `orhoai/<run>/<task>`, run the assigned adapter headless in it, stream output.
5. **Gate** — Run the task's acceptance commands in the worktree. Failure → the output is
   fed back to the same agent (up to `maxAttempts`), then the lead may reassign the task.
6. **Review** — The lead reviews the diff against the brief and scope. It can approve,
   request changes or escalate to the user (`needs-human`).
7. **Merge** — Approved branches are merged into the run's integration branch in
   dependency order; conflicts go back to a worker or to the user.
8. **Report** — The lead summarises the run; the user merges the integration branch or
   opens a PR.

## 4. Components

### 4.1 Adapters (`@orhoai/adapters`)

One file per agent implementing `AgentAdapter`:

```ts
interface AgentAdapter {
  key: string; // "claude-code"
  displayName: string;
  detect(): Promise<{ installed: boolean; version?: string }>;
  run(req: AgentRunRequest, onOutput: (chunk: string) => void): Promise<AgentRunResult>;
}
```

| Agent           | Headless command | Permission mapping                                                                         |
| --------------- | ---------------- | ------------------------------------------------------------------------------------------ |
| Claude Code     | `claude -p`      | `--permission-mode plan / acceptEdits`                                                     |
| Codex           | `codex exec`     | `--sandbox read-only / workspace-write`                                                    |
| Antigravity CLI | `agy -p`         | `--mode plan --sandbox` / `--mode accept-edits`, `--dangerously-skip-permissions` for auto |
| Gemini CLI      | `gemini -p`      | `--yolo` for auto                                                                          |

**Verified on Windows (2026-12-15)** with `pnpm verify:adapters`: Claude Code, Codex and
Antigravity CLI can write in `auto` and are blocked in `read-only`.

**Agent permission modes are not trusted on their own.** In testing, Antigravity's
`--mode plan` still wrote a file (it needs `--sandbox`). After every read-only turn,
core checks the worktree with `git status` (`changedFiles`) and reverts any change
(`revertWorktree`), recording a policy violation.

Interactive sessions (when the user opens an agent's pane) use a real PTY (`node-pty`)
instead of headless mode. Usage/cost is parsed from structured output where a CLI offers
it (e.g. JSON output modes).

### 4.1a Accounts

Users often have several subscriptions (work / personal, free / paid) and switch between
them. OrhoAI stores **account profiles** in `~/.orhoai/accounts.json` (or `$ORHOAI_HOME`).
A profile is only a label, an optional default model (plans differ in which models they
allow) and a config directory. **OrhoAI never sees passwords or tokens**: "Sign in" opens
a terminal running the CLI's own login with the profile's environment.

| Agent           | Account support    | How                                                                           |
| --------------- | ------------------ | ----------------------------------------------------------------------------- |
| Claude Code     | many, side by side | `CLAUDE_CONFIG_DIR=<profile dir>`, `claude auth login`                        |
| Codex           | many, side by side | `CODEX_HOME=<profile dir>`, `codex login`                                     |
| Antigravity CLI | one per computer   | sign-in lives in the OS credential store; switch = `agy logout` + `agy login` |
| Gemini CLI      | one per computer   | not verified yet                                                              |

Each agent has an _active account_ (default: the CLI's own sign-in). Runs use the active
account's environment and model unless a task overrides them. This is also the basis for
Phase 2's quota-aware switching: when an account hits its limit, move to the next one.

### 4.2 Lead agent

Any adapter with `ask()` (structured, read-only answers against a JSON schema) can lead.
Claude Code (`--output-format json --json-schema --permission-mode plan
--strict-mcp-config`) and Antigravity (`--output-format json --json-schema --mode plan
--sandbox`) implement it today.

**Planning** (`PlanningSession`). Each user message is one lead turn. The lead reads the
repository and the whole conversation (and the current plan, when revising) and returns
`{ reply, plan | null }`: questions while the goal is unclear, a complete plan once it is
clear. A task that tests or builds on another task's code must depend on it. `normalizePlan` checks the plan (kebab-case unique ids, known workers, non-empty
briefs, no unknown dependencies or cycles) and reports every problem at once; the lead
gets one repair turn. The conversation is stored as `chat.message` events, plans as
`plan.proposed`, the lead's cost as `agent.usage`.

**Execution** (`Orchestrator`). `approve()` records `plan.approved`; `execute()` runs the
scheduler with the task executor. Each task's worktree starts from the branch of its
first dependency, with the other dependencies merged in, so a task sees the work it
builds on. When every task is done, all task branches are merged (dependency order) into
`orhoai/<run>/_integration`, and every task's acceptance commands run once more on the
merged result. Each task was only checked on its own branch; the final gate catches
tasks that break each other, and checks that passed vacuously (e.g. tests that skipped
because the code they test was not on their branch). The user's branches are never touched: they review that
branch and merge it, or open a PR from it.

`scripts/orho.mjs` (`pnpm orho [repo]`) is the terminal front end: chat with the lead,
approve, watch workers live. Without a repo path it uses a throwaway sandbox.

**Review.** After a task's checks pass, the lead reviews its diff (read-only, in the
task's worktree) against the brief and scope and answers `approve` or `request_changes`
with concrete comments (`reviewSchema`). Files changed outside the task's scope globs are
listed for the lead (`outOfScope`, `scopeMatcher`). Requested changes go back to the same
worker as the failure reason of its next attempt; only approved work is committed. Every
verdict is a `lead.decision` event and the lead's cost an `agent.usage` event.
`ORHOAI_REVIEW=off` turns review off in `pnpm orho`.

**MCP server** (`packages/mcp`). A stdio MCP server over `RunManager` lets any MCP client
drive OrhoAI: `start_run` and `send_message` (they wait for the lead's answer),
`approve_run` (optionally waiting for the end), `get_run`, `get_task_output`, `get_diff`,
`cancel_run`, `list_runs`. Runs are shared with the app and the CLI. The tools are
run-level on purpose: the lead stays in charge of dispatching and reviewing tasks.

### 4.3 Scheduler

`Scheduler` runs an approved task graph:

- The graph is validated first: unknown dependencies and cycles are rejected.
- A task starts once all its dependencies are `done`. Ready tasks start in plan order up
  to a global `concurrency` limit and optional per-agent limits (e.g. `{ codex: 1 }` for a
  rate-limited plan).
- Each attempt is delegated to an injected `execute(task, { attempt, previousFailure,
signal })` (worktree + adapter + gate in a real run). A failed or thrown attempt is
  retried with the failure reason, up to `maxAttempts`.
- A task out of attempts fails, and every task depending on it (transitively) is
  cancelled; independent tasks keep running.
- `cancel()` aborts running attempts through their `AbortSignal` and cancels the rest.
- Every transition is a `task.status` event, so the event log projects to exactly the
  scheduler's final state.

The selection logic (`pickTasks`) is pure and unit-tested on its own.

### 4.4 Worktree manager

`WorktreeManager` gives every task its own git worktree on branch `orhoai/<run>/<task>`,
so agents never touch each other's files or the user's checkout.

- Worktrees live **outside the repository**, under
  `~/.orhoai/worktrees/<repo>-<hash>/<run>/<task>`: no `.gitignore` entry is needed and
  tools that scan the project never see them.
- `create` is idempotent; after `remove` the branch is kept, so re-creating resumes the
  agent's committed work.
- `commitAll` commits the agent's changes on the task branch (never on the user's branch);
  `diff` shows the task's changes against a base ref, uncommitted ones included. It
  marks only untracked files intent-to-add and never stages edits, so an edit the agent
  reverts disappears from the next diff.
- Changed files are detected by content (`git diff HEAD` + untracked), not by `git status`:
  with `core.autocrlf=true` a file rewritten with LF endings looks modified to `status`
  although nothing changed.
- `recover` runs at startup: it prunes entries whose folder is gone and removes
  worktrees of tasks that are no longer active, keeping their branches.

### 4.5 Gates and the task executor

`runGate(commands, cwd)` runs acceptance commands in the task's worktree through the
shell, in order, stopping at the first failure, with a per-command timeout (process tree
killed on Windows). `describeGateFailure` turns the failing command and the tail of its
output into the reason the agent sees on its next attempt.

`createTaskExecutor` is the `execute` function the scheduler calls for each attempt:

1. create (or reuse) the task's worktree;
2. run the assigned agent headless with the worker prompt (`buildWorkerPrompt`: brief,
   scope, acceptance, and the previous failure if any), using the agent's active account,
   streaming output as `agent.output` events;
3. read-only agents: if anything changed, revert it and fail the attempt;
4. emit `verifying` and run default gates + the task's acceptance commands;
5. the lead reviews the diff (when review is on);
6. commit the work on the task branch.

`scripts/demo-run.mjs` runs this end to end with real agents (Claude Code builds a
module, Antigravity writes its tests) and prints the event stream live.

**Workers can run their own checks.** OrhoAI writes a small Node script outside the
worktree (`~/.orhoai/worktrees/<repo>/_checks/<run>-<task>.mjs`) that runs the task's
default gates and acceptance commands in the worktree. The worker is told to run it as
one plain command, `node "<script>"`, which is passed to the adapter in
`allowedCommands` together with the raw commands. A single plain command matches
permission rules reliably, where quotes, `||` or emoji in raw acceptance commands do not. Claude Code gets them as exact `--allowedTools` rules for both its Bash and
PowerShell tools (package-manager scripts also with extra arguments), since print mode cannot
answer permission prompts; Codex `exec` and Antigravity in `auto` already run commands
in their sandbox. The worker catches its own failures before the gate, which saves
attempts. Workers also run with `--strict-mcp-config`: they don't need the user's MCP
connectors.

**Prompts go on stdin** for CLIs installed as `.cmd` shims (Claude Code, Gemini CLI):
`cmd.exe` rejects line breaks in arguments. Codex also reads stdin (`codex exec -`).
Antigravity does not read stdin, but it is a native binary, so a multi-line `-p=<prompt>`
argument passes intact.

### 4.6 Budget & quotas

Per-run and per-agent limits (USD, tokens, wall time, attempts). When a CLI hits its
subscription limit, the lead can reassign to another agent.

### 4.7 Approvals

Actions classified as risky (push, delete, dependency install, network access outside
an allowlist, merging to the default branch) pause and enter the approval queue.

### 4.8 Event store

Append-only. Every state change is an `OrhoEvent` (see `@orhoai/shared`), stored with a
gap-free per-run sequence number. The UI is a projection of the event stream
(`projectRun` for a full replay, `applyEvent` to fold events as they stream in), so runs
can be replayed and resumed after a crash.

Current backend: `FileEventStore`, one JSONL file per run in `~/.orhoai/runs/`. One
synchronous line per append; a torn last line from a crash is skipped on read. SQLite is
planned behind the same `EventStore` interface once core runs in its own Node process
(Electron 33 ships Node 20, which has no built-in SQLite, and a native module would need
rebuilding per platform).

### 4.9 Project memory

`.orhoai/memory/` in the repo: typed notes (decision, pattern, warning, lesson) with an
index injected into agent prompts. Committed with the code, so it travels with the repo.

## 5. Desktop app

| Screen            | Purpose                                                                       |
| ----------------- | ----------------------------------------------------------------------------- |
| **Planning chat** | Talk with the lead; plan preview builds up on the side                        |
| **Plan editor**   | Task tree: edit briefs, scope, acceptance, assignee; approve                  |
| **Control room**  | Task graph with live status, lanes, cost meters, decisions queue, kill switch |
| **Agent pane**    | Live terminal or chat view of one agent; send messages mid-run                |
| **Diff review**   | Per-task diff, gate output, inline comments sent back to the agent            |
| **Settings**      | Agents (detected CLIs), roles, permissions, budgets, gates                    |

Stack: Electron + React + TypeScript, xterm.js terminals, Monaco diff editor,
IPC events typed from `@orhoai/shared`.

## 6. Configuration

A repository can carry its team in **`orhoai.config.json`** at its root
([schema](orhoai.config.schema.json)):

```json
{
  "lead": "claude-code",
  "leadModel": "opus",
  "workers": [
    { "id": "builder", "adapter": "codex", "model": "gpt-5.6-luna" },
    { "id": "tester", "adapter": "antigravity" }
  ],
  "concurrency": 3,
  "review": true,
  "gates": ["npm run lint"],
  "maxAttempts": 3
}
```

The format is JSON on purpose: reading a project config must never execute code from the
repository. A new run uses the repository's config if present, otherwise the last team
used (`~/.orhoai/team.json`). In the app, _Save as project default_ writes the file after
asking; commit it to share the team.

`RunManager` (core) owns runs for any front end (desktop app, `pnpm orho`, MCP server):
create (sandbox or a repo), the planning conversation, approve, cancel, and listing.
Run settings are stored next to the event log, so every front end sees the same runs.

## 7. Security model

- Agents only write inside their own worktree; the main checkout is never touched
  until merge.
- OrhoAI never reads or stores API keys; each CLI uses its own login.
- Secrets are redacted from the event log.
- Risky actions require human approval; `auto` mode is opt-in per agent.

## 8. Open questions

- Electron vs Tauri for the shell (Electron chosen for `node-pty` + xterm maturity).
- How much of the lead's reasoning to show by default in the control room.
- Plugin API surface for third-party adapters and panels.
