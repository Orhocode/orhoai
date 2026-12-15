import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { builtinAdapters, type AgentAdapter, type QuotaReport } from "@orhoai/adapters";
import type { AgentProfile, ReviewComment } from "@orhoai/shared";
import { AccountStore } from "./accounts.js";
import { ApprovalBroker } from "./approvals.js";
import { FileEventStore, type StoredEvent } from "./event-store.js";
import { PlanningSession } from "./lead.js";
import { normalizePlan, type DraftPlan } from "./plan.js";
import { buildSteerPrompt, steerSchema, type SteerTurn } from "./steer.js";
import { INTEGRATION, Orchestrator, isRevisable } from "./orchestrator.js";
import { applyStatus, mergeIntegration, openPullRequest, prBody, type ApplyStatus } from "./apply.js";
import { projectRun } from "./projection.js";
import { DEFAULT_TEAM, normalizeTeam, readProjectConfig, type TeamConfig } from "./team.js";
import { budgetUsed, runSpend } from "./budget.js";
import { withAccountFailover } from "./failover.js";
import { buildLearnPrompt, learnSchema, ProjectMemory, type LearnedNotes } from "./memory.js";
import { emptyAdapterUsage, summarizeUsage, type AdapterUsage } from "./usage.js";
import { WorktreeManager } from "./worktrees.js";

export interface AgentLimits {
  adapter: string;
  displayName: string;
  /** Label of the active account. */
  account: string;
  /** Limits as the CLI reports them; undefined if it has no way to tell. */
  quota?: QuotaReport;
  /** True if the CLI can report limits at all. */
  quotaSupported: boolean;
  usage: AdapterUsage;
}

export interface RunSummary {
  runId: string;
  goal: string;
  phase: "planning" | "approved" | "running" | "finished";
  createdAt: string;
  repo: string;
  sandbox: boolean;
  tasksDone: number;
  tasksTotal: number;
  failed: boolean;
  costUsd: number;
  /** Approvals waiting for the user. */
  approvals: number;
  /** Approved and not finished, but nothing is working on it (the app quit mid-run). */
  interrupted: boolean;
}

export interface NewRunInput {
  goal: string;
  /** Git repository to work in; omitted = a fresh sandbox repo. */
  repo?: string;
  /** Team for this run; omitted = the repo's orhoai.config.json, else the last used team. */
  team?: Partial<TeamConfig>;
}

/** Everything needed to plan and run, saved next to the run's event log. */
export interface RunConfig extends TeamConfig {
  runId: string;
  repo: string;
  sandbox: boolean;
}

export interface RunManagerOptions {
  home?: string;
  adapters?: AgentAdapter[];
  /** Called when a run starts or stops doing background work (planning or executing). */
  onBusy?: (runId: string, busy: boolean) => void;
}

/**
 * Owns runs for one process (desktop app, MCP server, CLI): creating them, the planning
 * conversation, approval, execution and cancellation. Run settings are saved next to the
 * event log, so runs survive restarts and any OrhoAI front end can list them.
 */
export class RunManager {
  readonly home: string;
  readonly store: FileEventStore;
  readonly accounts: AccountStore;
  readonly memory: ProjectMemory;
  readonly approvals: ApprovalBroker;
  readonly adapters: AgentAdapter[];
  private orchestrators = new Map<string, Orchestrator>();
  private busy = new Set<string>();
  private onBusy?: (runId: string, busy: boolean) => void;

  constructor(o: RunManagerOptions = {}) {
    this.home = o.home ?? process.env.ORHOAI_HOME ?? join(homedir(), ".orhoai");
    this.store = new FileEventStore(join(this.home, "runs"));
    this.accounts = new AccountStore(this.home);
    this.memory = new ProjectMemory(this.home);
    this.approvals = new ApprovalBroker(this.store);
    this.adapters = o.adapters ?? builtinAdapters;
    this.onBusy = o.onBusy;
  }

  private configPath(runId: string) {
    if (!/^[\w-]+$/.test(runId)) throw new Error(`Invalid run id: ${runId}`);
    return join(this.home, "runs", `${runId}.config.json`);
  }

  exists(runId: string): boolean {
    return existsSync(this.configPath(runId));
  }

  config(runId: string): RunConfig {
    if (!this.exists(runId)) throw new Error(`No run ${runId}`);
    const raw = JSON.parse(readFileSync(this.configPath(runId), "utf8")) as RunConfig & {
      workers: (AgentProfile | TeamConfig["workers"][number])[];
    };
    // Runs created before team configs existed have no gates / maxAttempts.
    return {
      ...DEFAULT_TEAM,
      ...raw,
      gates: raw.gates ?? [],
      maxAttempts: raw.maxAttempts ?? DEFAULT_TEAM.maxAttempts,
    };
  }

  adapter(key: string): AgentAdapter {
    const a = this.adapters.find((x) => x.key === key);
    if (!a) throw new Error(`Unknown agent ${key}`);
    return a;
  }

  /** Agent keys that can lead (they answer with structured output). */
  leadCapable(): string[] {
    return this.adapters.filter((a) => typeof a.ask === "function").map((a) => a.key);
  }

  isBusy(runId: string) {
    return this.busy.has(runId);
  }

  list(): RunSummary[] {
    return this.store
      .runs()
      .filter((id) => this.exists(id))
      .map((id) => this.summary(id))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  summary(runId: string): RunSummary {
    const s = projectRun(runId, this.store.read(runId));
    const cfg = this.config(runId);
    const tasks = Object.values(s.tasks);
    return {
      runId,
      goal: s.goal ?? "",
      phase: s.phase,
      createdAt: s.createdAt ?? "",
      repo: cfg.repo,
      sandbox: cfg.sandbox,
      tasksDone: tasks.filter((t) => t.status === "done").length,
      tasksTotal: tasks.length,
      failed: tasks.some((t) => t.status === "failed"),
      costUsd: s.totalCostUsd,
      approvals: s.approvals.length,
      interrupted: this.isInterrupted(runId, s.phase),
    };
  }

  /**
   * Where to open a terminal for a task: its worktree while it exists, else the repository.
   * Also the task's agent, for resuming its session there.
   */
  terminalTarget(runId: string, taskId?: string): { cwd: string; adapter?: AgentAdapter; worktree: boolean } {
    const cfg = this.config(runId);
    if (!taskId) return { cwd: cfg.repo, worktree: false };
    if (!/^[\w-]+$/.test(taskId)) throw new Error("Invalid task id.");
    const s = projectRun(runId, this.store.read(runId));
    const task = s.tasks[taskId];
    const worker = cfg.workers.find((w) => w.id === task?.assignee);
    const wt = new WorktreeManager(cfg.repo, this.home).list().find((w) => w.runId === runId && w.taskId === taskId);
    return {
      cwd: wt?.path ?? cfg.repo,
      adapter: worker ? this.adapters.find((a) => a.key === worker.adapter) : undefined,
      worktree: !!wt,
    };
  }

  /** The run's integration branch, if every task was merged and the final checks passed. */
  private integrationOf(runId: string): string {
    const s = projectRun(runId, this.store.read(runId));
    // The latest integration outcome counts (a revision rebuilds the branch).
    const last = [...s.decisions]
      .reverse()
      .find((d) => /^(All tasks merged into |The merged result fails|Merging .* conflicts)/.test(d.message));
    if (!last || !/^All tasks merged into /.test(last.message))
      throw new Error("This run has no merged result that passed its checks.");
    if (this.busy.has(runId)) throw new Error("This run is still working.");
    return WorktreeManager.branchName(runId, INTEGRATION);
  }

  /** What applying the result would do: current branch, uncommitted changes, remote, gh. */
  applyStatus(runId: string): ApplyStatus & { integration: string; changes: number } {
    const integration = this.integrationOf(runId);
    const repo = this.config(runId).repo;
    // Commits the run added on top of where it started: 0 = no code changes at all
    // (e.g. work only in shared folders or output files), so there is nothing to merge.
    const s = projectRun(runId, this.store.read(runId));
    let changes = 0;
    try {
      changes = Number(
        execFileSync("git", ["rev-list", "--count", `${s.base ?? "HEAD"}..${integration}`], {
          cwd: repo,
          encoding: "utf8",
        }).trim(),
      );
    } catch {
      changes = 0;
    }
    return { ...applyStatus(repo, integration), integration, changes };
  }

  /** Merge the run's result into the repository's checked-out branch. */
  applyMerge(runId: string): { commit: string; branch: string } {
    const integration = this.integrationOf(runId);
    const s = projectRun(runId, this.store.read(runId));
    const title = (s.goal ?? runId).split("\n")[0]!.slice(0, 72);
    const r = mergeIntegration(this.config(runId).repo, integration, `OrhoAI: ${title}\n\nRun ${runId}`);
    this.store.append(runId, {
      type: "run.applied",
      runId,
      kind: "merge",
      ref: r.commit,
      branch: r.branch,
      at: new Date().toISOString(),
    });
    this.store.append(runId, {
      type: "lead.decision",
      runId,
      message: `Merged into ${r.branch} (${r.commit.slice(0, 8)}).`,
      at: new Date().toISOString(),
    });
    return r;
  }

  /** Push the result as orhoai/<runId> and open a pull request into the current branch. */
  applyPullRequest(runId: string): { url: string; branch: string; base: string } {
    const integration = this.integrationOf(runId);
    const s = projectRun(runId, this.store.read(runId));
    const title = (s.goal ?? runId).split("\n")[0]!.slice(0, 72);
    const r = openPullRequest(this.config(runId).repo, runId, integration, title, prBody(s));
    this.store.append(runId, {
      type: "run.applied",
      runId,
      kind: "pr",
      ref: r.url,
      branch: r.base,
      at: new Date().toISOString(),
    });
    this.store.append(runId, {
      type: "lead.decision",
      runId,
      message: `Opened a pull request into ${r.base}: ${r.url}`,
      at: new Date().toISOString(),
    });
    return r;
  }

  /** The user answers a pending approval (approve or reject, with an optional note). */
  resolveApproval(runId: string, id: string, approved: boolean, note?: string): void {
    if (!this.approvals.resolve(runId, id, { approved, note: note?.trim() || undefined }))
      throw new Error("This approval is no longer pending (the run may have been restarted or cancelled).");
  }

  /** What OrhoAI spent per agent CLI, from all run logs. */
  usage(now = new Date()): AdapterUsage[] {
    const runs = this.store
      .runs()
      .filter((id) => this.exists(id))
      .map((id) => {
        const cfg = this.config(id);
        return {
          lead: cfg.lead,
          workers: Object.fromEntries(cfg.workers.map((w) => [w.id, w.adapter])),
          events: this.store.read(id),
        };
      });
    return summarizeUsage(runs, now);
  }

  /** Usage plus each CLI's own limits for its active account. */
  async limits(now = new Date()): Promise<AgentLimits[]> {
    const usage = this.usage(now);
    return Promise.all(
      this.adapters.map(async (a) => {
        const id = this.accounts.activeId(a.key);
        let quota: QuotaReport | undefined;
        try {
          quota = await a.quota?.(this.accounts.env(a));
        } catch {
          quota = undefined;
        }
        return {
          adapter: a.key,
          displayName: a.displayName,
          account: this.accounts.get(id)?.label ?? "default",
          quota,
          quotaSupported: !!a.quota,
          usage: usage.find((u) => u.adapter === a.key) ?? emptyAdapterUsage(a.key, now),
        };
      }),
    );
  }

  events(runId: string): StoredEvent[] {
    return this.store.read(runId);
  }

  /** The team last used to start a run (the default team before that). */
  lastTeam(): TeamConfig {
    const f = join(this.home, "team.json");
    return existsSync(f)
      ? { ...DEFAULT_TEAM, ...(JSON.parse(readFileSync(f, "utf8")) as Partial<TeamConfig>) }
      : DEFAULT_TEAM;
  }

  /**
   * The team a new run in `repo` starts with: the repository's orhoai.config.json if it
   * has one, else the last used team.
   */
  teamFor(repo?: string): { team: TeamConfig; source: "project" | "last" } {
    const project = repo ? readProjectConfig(repo) : undefined;
    if (project) {
      const { team, errors } = this.checkTeam({ ...this.lastTeam(), ...project });
      if (!team) throw new Error(`orhoai.config.json: ${errors.join(" ")}`);
      return { team, source: "project" };
    }
    return { team: this.lastTeam(), source: "last" };
  }

  checkTeam(input: Partial<TeamConfig>) {
    return normalizeTeam(input, { adapters: this.adapters.map((a) => a.key), leadCapable: this.leadCapable() });
  }

  /** A throwaway git repo, so a user can try OrhoAI without touching their projects. */
  createSandbox(): string {
    const repo = mkdtempSync(join(tmpdir(), "orhoai-sandbox-"));
    const git = (...a: string[]) => execFileSync("git", a, { cwd: repo });
    git("init", "-q", "-b", "main");
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify({ name: "sandbox", private: true, scripts: { test: "node --test" } }, null, 2) + "\n",
    );
    git("add", ".");
    git("-c", "user.name=OrhoAI", "-c", "user.email=orhoai@localhost", "commit", "-qm", "init");
    return repo;
  }

  /** Check that a folder is a git repository with at least one commit. */
  validateRepo(path: string): string | undefined {
    try {
      execFileSync("git", ["rev-parse", "HEAD"], { cwd: path, stdio: "pipe" });
      return undefined;
    } catch {
      return "This folder is not a git repository with at least one commit.";
    }
  }

  /** Create a run and start planning in the background. Returns the run id. */
  create(input: NewRunInput): string {
    if (!input.goal?.trim()) throw new Error("The goal is empty.");
    const repo = input.repo ?? this.createSandbox();
    const err = this.validateRepo(repo);
    if (err) throw new Error(err);
    const base = input.team ? { ...this.teamFor(input.repo).team, ...input.team } : this.teamFor(input.repo).team;
    const { team, errors } = this.checkTeam(base);
    if (!team) throw new Error(errors.join(" "));
    const runId = `run-${new Date()
      .toISOString()
      .replace(/[-:T.Z]/g, "")
      .slice(0, 14)}-${Math.random().toString(36).slice(2, 6)}`;
    const cfg: RunConfig = { ...team, runId, repo, sandbox: !input.repo };
    writeFileSync(this.configPath(runId), JSON.stringify(cfg, null, 2));
    writeFileSync(join(this.home, "team.json"), JSON.stringify(team, null, 2));
    void this.withBusy(runId, () => this.session(cfg).start(input.goal.trim())).then(() => this.autoStart(runId));
    return runId;
  }

  private profiles(cfg: RunConfig): AgentProfile[] {
    return cfg.workers.map((w) => ({
      id: w.id,
      adapter: w.adapter,
      displayName: w.id[0]!.toUpperCase() + w.id.slice(1),
      role: "worker",
      permission: w.commands === "all" ? "full" : "auto",
      model: w.model || undefined,
    }));
  }

  /** The lead for planning, or (`routine`) for reviews, hand-overs and memory with `reviewModel`. */
  private lead(cfg: RunConfig, routine = false) {
    const adapter = this.adapter(cfg.lead);
    return {
      adapter,
      model: (routine ? cfg.reviewModel : undefined) ?? cfg.leadModel ?? this.accounts.model(adapter),
      env: this.accounts.env(adapter),
      accounts: this.accounts,
    };
  }

  private session(cfg: RunConfig) {
    return new PlanningSession({
      runId: cfg.runId,
      store: this.store,
      repo: cfg.repo,
      lead: this.lead(cfg),
      workers: this.profiles(cfg),
      memory: this.memoryFor(cfg),
      shared: cfg.shared,
      autoStart: cfg.autoStart,
      maxAttempts: cfg.maxAttempts,
    });
  }

  /** Send a message to the lead while planning. Runs in the background. */
  send(runId: string, text: string): void {
    const orch = this.orchestrators.get(runId);
    if (orch?.isSteerable()) return this.steer(runId, orch, text);
    if (projectRun(runId, this.store.read(runId)).phase !== "planning")
      throw new Error(
        "The plan is already approved; the lead takes messages again only while the workers are running.",
      );
    if (this.busy.has(runId)) throw new Error("The lead is still working on the previous message.");
    const cfg = this.config(runId);
    void this.withBusy(runId, () => this.session(cfg).send(text)).then(() => this.autoStart(runId));
  }

  /**
   * The user edits the proposed plan by hand. Checked with the same rules as the lead's
   * plans; the edit goes into the conversation so the lead knows about it on its next turn.
   * Returns the problems if the plan is not valid (nothing is saved then).
   */
  editPlan(runId: string, draft: DraftPlan): { errors: string[] } {
    if (this.busy.has(runId)) return { errors: ["The lead is still answering; wait for it."] };
    const s = projectRun(runId, this.store.read(runId));
    if (s.phase !== "planning") return { errors: ["The plan is already approved."] };
    const cfg = this.config(runId);
    const { plan, errors } = normalizePlan(
      { goal: draft.goal || s.plan?.goal || s.goal || "", tasks: draft.tasks },
      { runId, workers: this.profiles(cfg), maxAttempts: cfg.maxAttempts },
    );
    if (!plan) return { errors };
    const at = new Date().toISOString();
    this.store.append(runId, {
      type: "chat.message",
      runId,
      role: "user",
      text: `(I edited the plan by hand: ${describePlanEdit(s.plan?.tasks ?? [], plan.tasks)}. Keep my edits unless I ask otherwise.)`,
      at,
    });
    this.store.append(runId, { type: "plan.proposed", runId, plan, at });
    return { errors: [] };
  }

  /** With autoStart, approve the plan as soon as the lead has one. */
  private autoStart(runId: string): void {
    const cfg = this.config(runId);
    if (!cfg.autoStart) return;
    const s = projectRun(runId, this.store.read(runId));
    if (s.phase !== "planning" || !s.plan || this.busy.has(runId)) return;
    this.store.append(runId, {
      type: "lead.decision",
      runId,
      message: "Automatic start is on: the plan starts without waiting for approval.",
      at: new Date().toISOString(),
    });
    this.approve(runId);
  }

  private steering = new Set<string>();

  /** The user writes while the workers run: the lead answers and may change the running work. */
  private steer(runId: string, orch: Orchestrator, text: string): void {
    if (this.steering.has(runId)) throw new Error("The lead is still answering your previous message.");
    const cfg = this.config(runId);
    const lead = this.lead(cfg);
    if (!lead.adapter.ask) throw new Error(`${lead.adapter.displayName} cannot lead.`);
    const at = () => new Date().toISOString();
    this.store.append(runId, { type: "chat.message", runId, role: "user", text, at: at() });
    this.steering.add(runId);
    void (async () => {
      try {
        const s = projectRun(runId, this.store.read(runId));
        const res = await withAccountFailover(
          lead.adapter,
          lead.accounts,
          (env) =>
            lead.adapter.ask!<SteerTurn>({
              prompt: buildSteerPrompt(s, this.profiles(cfg), text, this.memoryFor(cfg)),
              cwd: cfg.repo,
              schema: steerSchema,
              model: lead.model,
              env,
              timeoutMs: 5 * 60_000,
            }),
          (message) => this.store.append(runId, { type: "lead.decision", runId, message, at: at() }),
          lead.env,
        );
        this.store.append(runId, {
          type: "agent.usage",
          agentId: "lead",
          inputTokens: res.inputTokens ?? 0,
          outputTokens: res.outputTokens ?? 0,
          costUsd: res.costUsd,
          at: at(),
        });
        const outcome = orch.steer(res.data.actions ?? []);
        const failed = outcome.filter((o) => o.startsWith("Could not"));
        const reply = failed.length ? `${res.data.reply}\n\n⚠️ ${failed.join("\n⚠️ ")}` : res.data.reply;
        this.store.append(runId, { type: "chat.message", runId, role: "lead", text: reply, at: at() });
      } catch (err) {
        this.store.append(runId, {
          type: "chat.message",
          runId,
          role: "lead",
          text: `⚠️ ${(err as Error).message}`,
          at: at(),
        });
      } finally {
        this.steering.delete(runId);
      }
    })();
  }

  /** Approve the plan and run it in the background; progress arrives as events. */
  approve(runId: string): void {
    const orch = this.orchestrator(runId);
    orch.approve();
    this.orchestrators.set(runId, orch);
    void this.withBusy(runId, async () => {
      try {
        await orch.execute();
        await this.learn(runId);
      } finally {
        this.orchestrators.delete(runId);
      }
    });
  }

  /** A run whose workers stopped without finishing (the app or the computer went down). */
  isInterrupted(runId: string, phase = projectRun(runId, this.store.read(runId)).phase): boolean {
    return (phase === "running" || phase === "approved") && !this.busy.has(runId) && !this.orchestrators.has(runId);
  }

  /** Continue an interrupted run where it stopped. Runs in the background. */
  resume(runId: string): void {
    if (!this.isInterrupted(runId)) throw new Error("This run is not interrupted.");
    const orch = this.orchestrator(runId);
    this.orchestrators.set(runId, orch);
    void this.withBusy(runId, async () => {
      try {
        await orch.resume();
        await this.learn(runId);
      } finally {
        this.orchestrators.delete(runId);
      }
    });
  }

  /**
   * Send a finished task back to its worker with the user's review comments.
   * Runs in the background; the integration branch is rebuilt afterwards.
   */
  revise(runId: string, taskId: string, comments: ReviewComment[]): void {
    if (this.busy.has(runId)) throw new Error("This run is still working.");
    const s = projectRun(runId, this.store.read(runId));
    if (s.phase !== "finished") throw new Error("Wait until the run has finished before reviewing a task.");
    const task = s.tasks[taskId];
    if (!task || !isRevisable(task)) throw new Error(`Task ${taskId} did not finish.`);
    if (!comments.some((c) => c.text?.trim())) throw new Error("Write at least one comment.");
    const orch = this.orchestrator(runId);
    this.orchestrators.set(runId, orch);
    void this.withBusy(runId, async () => {
      try {
        await orch.revise(taskId, comments);
        await this.learn(runId);
      } finally {
        this.orchestrators.delete(runId);
      }
    });
  }

  /**
   * A task's committed changes as a unified diff: against the branch it was built on
   * (its first dependency, or the run's starting commit). `_integration` = the whole run.
   */
  diff(runId: string, taskId: string): string {
    if (!/^[\w-]+$/.test(taskId)) throw new Error("Invalid task id.");
    const cfg = this.config(runId);
    const s = projectRun(runId, this.store.read(runId));
    const dep = s.tasks[taskId]?.dependsOn[0];
    const from = dep ? WorktreeManager.branchName(runId, dep) : (s.base ?? "HEAD");
    try {
      return execFileSync("git", ["diff", `${from}...${WorktreeManager.branchName(runId, taskId)}`], {
        cwd: cfg.repo,
        encoding: "utf8",
        maxBuffer: 50 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      return "";
    }
  }

  /** Project notes for prompts. Sandbox runs are throwaway, so they neither read nor write memory. */
  private memoryFor(cfg: RunConfig): string | undefined {
    return cfg.sandbox ? undefined : this.memory.context(cfg.repo) || undefined;
  }

  /**
   * After a run: the lead writes down what is worth remembering about the project
   * (commands, conventions, the user's preferences, traps). Best effort: a failure here
   * never affects the run.
   */
  async learn(runId: string): Promise<string[]> {
    const cfg = this.config(runId);
    if (cfg.sandbox || process.env.ORHOAI_MEMORY === "off") return [];
    const events = this.store.read(runId);
    // Learning costs a lead call; never past the budget.
    if (budgetUsed(runSpend(events), { usd: cfg.budgetUsd, tokens: cfg.budgetTokens }) >= 1) return [];
    const s = projectRun(runId, events);
    const lead = this.lead(cfg, true);
    if (!lead.adapter.ask) return [];
    const note = (message: string) =>
      this.store.append(runId, { type: "lead.decision", runId, message, at: new Date().toISOString() });
    try {
      const res = await withAccountFailover(
        lead.adapter,
        lead.accounts,
        (env) =>
          lead.adapter.ask!<LearnedNotes>({
            prompt: buildLearnPrompt({
              goal: s.goal ?? "",
              memory: this.memory.context(cfg.repo),
              messages: s.messages,
              tasks: Object.values(s.tasks),
              decisions: s.decisions.map((d) => d.message),
            }),
            cwd: cfg.repo,
            schema: learnSchema,
            model: lead.model,
            env,
            timeoutMs: 5 * 60_000,
          }),
        note,
        lead.env,
      );
      this.store.append(runId, {
        type: "agent.usage",
        agentId: "lead",
        inputTokens: res.inputTokens ?? 0,
        outputTokens: res.outputTokens ?? 0,
        costUsd: res.costUsd,
        at: new Date().toISOString(),
      });
      const added = this.memory.add(cfg.repo, res.data.notes ?? []);
      if (added.length)
        note(`Saved ${added.length} note(s) to the project memory:\n${added.map((n) => `- ${n}`).join("\n")}`);
      return added;
    } catch (err) {
      note(`Could not update the project memory: ${(err as Error).message}`);
      return [];
    }
  }

  private orchestrator(runId: string) {
    const cfg = this.config(runId);
    return new Orchestrator({
      runId,
      store: this.store,
      worktrees: new WorktreeManager(cfg.repo, this.home, cfg.setup ?? [], cfg.shared ?? []),
      workers: this.profiles(cfg),
      adapters: this.adapters,
      accounts: this.accounts,
      limits: { concurrency: cfg.concurrency },
      defaultGates: cfg.gates,
      memory: this.memoryFor(cfg),
      budget: { usd: cfg.budgetUsd, tokens: cfg.budgetTokens },
      approvals: cfg.approvals === false ? undefined : { broker: this.approvals },
      questions: this.approvals,
      agentTimeoutMs: (cfg.taskTimeoutMinutes ?? 20) * 60_000,
      review: cfg.review ? this.lead(cfg, true) : undefined,
    });
  }

  cancel(runId: string): void {
    this.orchestrators.get(runId)?.cancel();
  }

  /** Resolves when the run has no background work left (planning turn or execution). */
  async idle(runId: string, pollMs = 500): Promise<void> {
    while (this.busy.has(runId)) await new Promise((r) => setTimeout(r, pollMs));
  }

  private async withBusy(runId: string, fn: () => Promise<unknown>) {
    this.busy.add(runId);
    this.onBusy?.(runId, true);
    try {
      await fn();
    } catch (err) {
      this.store.append(runId, {
        type: "chat.message",
        runId,
        role: "lead",
        text: `⚠️ ${(err as Error).message}`,
        at: new Date().toISOString(),
      });
    } finally {
      this.busy.delete(runId);
      this.onBusy?.(runId, false);
    }
  }
}

/** "added x; removed y; changed z" for the lead. */
export function describePlanEdit(before: { id: string }[], after: { id: string }[]): string {
  const b = new Map(before.map((t) => [t.id, JSON.stringify(t)]));
  const a = new Map(after.map((t) => [t.id, t]));
  const added = after.filter((t) => !b.has(t.id)).map((t) => t.id);
  const removed = before.filter((t) => !a.has(t.id)).map((t) => t.id);
  const keys = ["title", "brief", "scope", "acceptance", "dependsOn", "assignee"] as const;
  const changed = after
    .filter((t) => {
      if (!b.has(t.id)) return false;
      const old = JSON.parse(b.get(t.id)!) as Record<string, unknown>;
      return keys.some((k) => JSON.stringify(old[k]) !== JSON.stringify((t as unknown as Record<string, unknown>)[k]));
    })
    .map((t) => t.id);
  const parts = [
    added.length ? `added ${added.join(", ")}` : "",
    removed.length ? `removed ${removed.join(", ")}` : "",
    changed.length ? `changed ${changed.join(", ")}` : "",
  ].filter(Boolean);
  return parts.join("; ") || "no changes";
}
