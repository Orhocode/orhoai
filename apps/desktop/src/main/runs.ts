import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { builtinAdapters, type AgentAdapter } from "@orhoai/adapters";
import {
  AccountStore, FileEventStore, Orchestrator, PlanningSession, WorktreeManager, projectRun, type StoredEvent,
} from "@orhoai/core";
import type { AgentProfile } from "@orhoai/shared";
import type { NewRunInput, RunSummary } from "../preload/api";

interface RunConfig {
  runId: string;
  repo: string;
  sandbox: boolean;
  lead: string;
  leadModel?: string;
  workers: AgentProfile[];
  review: boolean;
  concurrency: number;
}

/**
 * Owns every run in the app: planning sessions, orchestrators and the shared event log.
 * Run settings are saved next to the event log, so the run list and unfinished planning
 * conversations survive restarts.
 */
export class RunManager {
  readonly home = process.env.ORHOAI_HOME ?? join(homedir(), ".orhoai");
  readonly store = new FileEventStore(join(this.home, "runs"));
  readonly accounts = new AccountStore(this.home);
  private orchestrators = new Map<string, Orchestrator>();
  private busy = new Set<string>();

  constructor(private notifyBusy: (runId: string, busy: boolean) => void) {}

  private configPath(runId: string) {
    return join(this.home, "runs", `${runId}.config.json`);
  }

  config(runId: string): RunConfig {
    return JSON.parse(readFileSync(this.configPath(runId), "utf8")) as RunConfig;
  }

  private adapter(key: string): AgentAdapter {
    const a = builtinAdapters.find((x) => x.key === key);
    if (!a) throw new Error(`Unknown agent ${key}`);
    return a;
  }

  isBusy(runId: string) {
    return this.busy.has(runId);
  }

  list(): RunSummary[] {
    return this.store
      .runs()
      .filter((id) => existsSync(this.configPath(id)))
      .map((id) => {
        const s = projectRun(id, this.store.read(id));
        const cfg = this.config(id);
        const tasks = Object.values(s.tasks);
        return {
          runId: id,
          goal: s.goal ?? "",
          phase: s.phase,
          createdAt: s.createdAt ?? "",
          repo: cfg.repo,
          sandbox: cfg.sandbox,
          tasksDone: tasks.filter((t) => t.status === "done").length,
          tasksTotal: tasks.length,
          failed: tasks.some((t) => t.status === "failed"),
          costUsd: s.totalCostUsd,
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  events(runId: string): StoredEvent[] {
    return this.store.read(runId);
  }

  /** A throwaway git repo, so a user can try OrhoAI without touching their projects. */
  createSandbox(): string {
    const repo = mkdtempSync(join(tmpdir(), "orhoai-sandbox-"));
    const git = (...a: string[]) => execFileSync("git", a, { cwd: repo });
    git("init", "-q", "-b", "main");
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "sandbox", private: true, scripts: { test: "node --test" } }, null, 2) + "\n");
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

  create(input: NewRunInput): string {
    const repo = input.repo ?? this.createSandbox();
    const err = this.validateRepo(repo);
    if (err) throw new Error(err);
    const runId = `run-${new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14)}-${Math.random().toString(36).slice(2, 6)}`;
    const cfg: RunConfig = {
      runId,
      repo,
      sandbox: !input.repo,
      lead: input.lead,
      leadModel: input.leadModel || undefined,
      workers: input.workers.map((w) => ({
        id: w.id,
        adapter: w.adapter,
        displayName: w.id[0]!.toUpperCase() + w.id.slice(1),
        role: "worker",
        permission: "auto",
        model: w.model || undefined,
      })),
      review: input.review,
      concurrency: input.concurrency,
    };
    writeFileSync(this.configPath(runId), JSON.stringify(cfg, null, 2));
    void this.withBusy(runId, () => this.session(cfg).start(input.goal));
    return runId;
  }

  private session(cfg: RunConfig) {
    const lead = this.adapter(cfg.lead);
    return new PlanningSession({
      runId: cfg.runId,
      store: this.store,
      repo: cfg.repo,
      lead: { adapter: lead, model: cfg.leadModel ?? this.accounts.model(lead), env: this.accounts.env(lead) },
      workers: cfg.workers,
    });
  }

  send(runId: string, text: string): void {
    void this.withBusy(runId, () => this.session(this.config(runId)).send(text));
  }

  /** Approve the plan and run it in the background; progress arrives as events. */
  approve(runId: string): void {
    const cfg = this.config(runId);
    const lead = this.adapter(cfg.lead);
    const orch = new Orchestrator({
      runId,
      store: this.store,
      worktrees: new WorktreeManager(cfg.repo, this.home),
      workers: cfg.workers,
      adapters: builtinAdapters,
      accounts: this.accounts,
      limits: { concurrency: cfg.concurrency },
      agentTimeoutMs: 20 * 60_000,
      review: cfg.review ? { adapter: lead, model: cfg.leadModel ?? this.accounts.model(lead), env: this.accounts.env(lead) } : undefined,
    });
    orch.approve();
    this.orchestrators.set(runId, orch);
    void this.withBusy(runId, async () => {
      try {
        await orch.execute();
      } finally {
        this.orchestrators.delete(runId);
      }
    });
  }

  cancel(runId: string): void {
    this.orchestrators.get(runId)?.cancel();
  }

  private async withBusy(runId: string, fn: () => Promise<unknown>) {
    this.busy.add(runId);
    this.notifyBusy(runId, true);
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
      this.notifyBusy(runId, false);
    }
  }
}
