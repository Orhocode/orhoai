import { useEffect, useMemo, useRef, useState } from "react";
import type { Task } from "@orhoai/shared";
import type { RunState } from "@orhoai/core/projection";
import { IconBranch, IconCheck, IconCopy, IconFolder, IconSend, IconStop } from "./icons";
import { DiffReview } from "./DiffReview";
import { PlanEditor } from "./PlanEditor";
import { TerminalPane } from "./TerminalPane";
import { Markdown } from "./Markdown";
import { agentColor, money } from "./format";
import { useI18n } from "./i18n";
import { useRun } from "./useRun";

interface Config {
  repo: string;
  sandbox: boolean;
  lead: string;
  workers: { id: string; adapter: string }[];
  budgetUsd?: number;
  budgetTokens?: number;
  review: boolean;
}

export function RunView({ runId }: { runId: string }) {
  const { t } = useI18n();
  const { state, busy, loaded } = useRun(runId);
  const [cfg, setCfg] = useState<Config>();
  const [selected, setSelected] = useState<string>();
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    window.orho.runConfig(runId).then(setCfg);
  }, [runId]);

  const tasks = Object.values(state.tasks);
  const colorOf = useMemo(() => {
    const m: Record<string, string> = {};
    cfg?.workers.forEach((w, i) => (m[w.id] = agentColor(i)));
    return m;
  }, [cfg]);

  // Follow the action: select the first active task until the user picks one.
  const [userPicked, setUserPicked] = useState(false);
  const active = tasks.find((t) => ["running", "verifying", "reviewing"].includes(t.status));
  const current = selected && state.tasks[selected] ? state.tasks[selected] : !userPicked && active ? active : tasks[0];

  const done = tasks.filter((t) => t.status === "done").length;
  const integration = state.decisions
    .map((d) => d.message.match(/^All tasks merged into (\S+?_integration)/)?.[1])
    .find(Boolean);
  const integrationError = [...state.decisions]
    .reverse()
    .find((d) => /^(The merged result fails|Merging .* conflicts)/.test(d.message))?.message;
  const failed = state.phase === "finished" && (tasks.some((t) => t.status !== "done") || !!integrationError);

  if (!loaded) return <div className="page muted">{t("run.loading")}</div>;

  return (
    <div className="run">
      <header className="run-head">
        <div className="run-title">
          <span className={`phase-pill ${state.phase} ${failed ? "failed" : ""}`}>
            {busy && state.phase !== "finished" && <span className="pulse" />}
            {failed ? t("phase.failed") : t(`phase.${state.phase}`)}
          </span>
          <h2 title={state.goal}>{state.goal}</h2>
        </div>
        <div className="run-stats">
          {tasks.length > 0 && state.phase !== "planning" && (
            <div className="progress" title={t("run.tasksDone", { done, total: tasks.length })}>
              <div className="bar">
                <div style={{ width: `${(done / tasks.length) * 100}%` }} />
              </div>
              <span>
                {done}/{tasks.length}
              </span>
            </div>
          )}
          <BudgetStat state={state} budgetUsd={cfg?.budgetUsd} budgetTokens={cfg?.budgetTokens} />
          {cfg && (
            <button className="chip ghost" onClick={() => window.orho.openPath(cfg.repo)} title={cfg.repo}>
              <IconFolder /> {cfg.sandbox ? "sandbox" : cfg.repo.split(/[\\/]/).pop()}
            </button>
          )}
          {(state.phase === "running" || state.phase === "approved") && busy && (
            <button className="btn danger small" onClick={() => window.orho.cancelRun(runId)}>
              <IconStop /> {t("run.stop")}
            </button>
          )}
        </div>
      </header>

      <Interrupted runId={runId} state={state} busy={busy} />
      {state.approvals.length > 0 && <Approvals runId={runId} state={state} onShow={setSelected} />}
      {integration && cfg && (
        <Integration
          runId={runId}
          branch={integration}
          repo={cfg.repo}
          sandbox={cfg.sandbox}
          state={state}
          busy={busy}
        />
      )}
      {integrationError && (
        <div className="integration bad">
          <strong>{t("int.failed")}</strong>
          <span className="muted small">{integrationError.split("\n")[0]}</span>
        </div>
      )}

      <div className={`run-body ${state.phase === "planning" ? "planning" : ""}`}>
        <Chat runId={runId} state={state} busy={busy} />
        <section className="board-wrap">
          {editing && state.phase === "planning" && state.plan ? (
            <PlanEditor
              runId={runId}
              state={state}
              workers={cfg?.workers.map((w) => w.id) ?? []}
              onClose={() => setEditing(false)}
            />
          ) : tasks.length === 0 ? (
            <div className="empty">
              <div className="empty-orb" />
              <p>{busy ? t("run.studying") : t("run.planHere")}</p>
            </div>
          ) : (
            <Board
              tasks={tasks}
              colorOf={colorOf}
              selected={current?.id}
              onSelect={(id) => {
                setSelected(id);
                setUserPicked(true);
              }}
            />
          )}
          {state.phase === "planning" && state.plan && !editing && (
            <div className="approve-bar">
              <div>
                <strong>{t("run.planSummary", { tasks: tasks.length, workers: cfg?.workers.length ?? 0 })}</strong>
                {cfg?.review ? t("run.reviewsAll") : ""}
                <div className="muted small">{t("run.approveHint")}</div>
              </div>
              <button className="btn ghost" disabled={busy} onClick={() => setEditing(true)}>
                {t("pe.edit")}
              </button>
              <button className="btn primary" disabled={busy} onClick={() => window.orho.approveRun(runId)}>
                <IconCheck /> {t("run.approve")}
              </button>
            </div>
          )}
        </section>
        {state.phase !== "planning" && current && (
          <Inspector
            runId={runId}
            task={current}
            state={state}
            busy={busy}
            color={colorOf[current.assignee ?? ""]}
            agentName={AGENT_NAMES[cfg?.workers.find((w) => w.id === current.assignee)?.adapter ?? ""]}
          />
        )}
      </div>
    </div>
  );
}

function Chat({ runId, state, busy }: { runId: string; state: RunState; busy: boolean }) {
  const { t } = useI18n();
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const planning = state.phase === "planning";
  // While workers run, the user can still write to the lead (to add, change or stop tasks).
  const working = !planning && busy && state.phase !== "finished";
  const leadThinking = planning ? busy : working && state.messages.at(-1)?.role === "user";
  const inputLocked = planning ? busy : leadThinking;
  useEffect(() => end.current?.scrollIntoView({ behavior: "smooth" }), [state.messages.length, busy]);
  const send = () => {
    if (!text.trim() || inputLocked) return;
    void window.orho.sendMessage(runId, text.trim());
    setText("");
  };
  // While planning, only account switches matter (the lead's own quota ran out).
  const decisions = planning
    ? state.decisions.filter((d) => /switched to account|account has quota left/.test(d.message))
    : state.decisions;
  return (
    <section className="chat">
      <div className="chat-scroll">
        {state.messages.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>
            {m.role === "lead" && <div className="msg-who">{t("chat.lead")}</div>}
            {m.role === "lead" ? (
              <Markdown text={m.text} />
            ) : (
              <div className="md">
                <p>{m.text}</p>
              </div>
            )}
          </div>
        ))}
        {leadThinking && (
          <div className="msg lead thinking">
            <div className="msg-who">{t("chat.lead")}</div>
            <span className="dots">
              <i />
              <i />
              <i />
            </span>
          </div>
        )}
        {decisions.length > 0 && (
          <div className="timeline">
            <div className="side-label">{t("chat.decisions")}</div>
            {decisions.map((d, i) => (
              <div
                key={i}
                className={`tl-item ${/changes requested/.test(d.message) ? "warn" : /approved|merged/.test(d.message) ? "ok" : ""}`}
              >
                <span className="tl-time">
                  {new Date(d.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
                <Markdown text={d.message} />
              </div>
            ))}
          </div>
        )}
        <div ref={end} />
      </div>
      {planning || working ? (
        <div className="chat-input">
          <textarea
            placeholder={working ? t("chat.steer") : state.plan ? t("chat.askChanges") : t("chat.answer")}
            value={text}
            disabled={inputLocked}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <button
            className="icon-btn send"
            disabled={inputLocked || !text.trim()}
            onClick={send}
            title={t("chat.send")}
          >
            <IconSend />
          </button>
        </div>
      ) : (
        <div className="chat-closed muted small">{t("chat.closed")}</div>
      )}
    </section>
  );
}

/** Agent CLIs whose sessions can be resumed in a terminal (see AgentAdapter.resumeCommand). */
const AGENT_NAMES: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  opencode: "OpenCode",
};

type BoardView = "steps" | "kanban";

/** Kanban columns: where each task status goes. */
const KANBAN: { key: "queued" | "working" | "review" | "done" | "stopped"; statuses: Task["status"][] }[] = [
  { key: "queued", statuses: ["draft", "queued"] },
  { key: "working", statuses: ["running", "verifying"] },
  { key: "review", statuses: ["reviewing", "needs-human"] },
  { key: "done", statuses: ["done"] },
  { key: "stopped", statuses: ["failed", "cancelled"] },
];

function Board({
  tasks,
  colorOf,
  selected,
  onSelect,
}: {
  tasks: Task[];
  colorOf: Record<string, string>;
  selected?: string;
  onSelect: (id: string) => void;
}) {
  const { t: tr } = useI18n();
  const [view, setView] = useState<BoardView>(() =>
    localStorage.getItem("orhoai.board") === "kanban" ? "kanban" : "steps",
  );
  const pick = (v: BoardView) => {
    localStorage.setItem("orhoai.board", v);
    setView(v);
  };
  // Steps: a task sits one column right of its deepest dependency.
  const steps = useMemo(() => {
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const depth = new Map<string, number>();
    const d = (t: Task): number => {
      if (depth.has(t.id)) return depth.get(t.id)!;
      const v = t.dependsOn.length ? 1 + Math.max(...t.dependsOn.map((x) => (byId.get(x) ? d(byId.get(x)!) : 0))) : 0;
      depth.set(t.id, v);
      return v;
    };
    const cols: Task[][] = [];
    for (const t of tasks) (cols[d(t)] ??= []).push(t);
    return cols.map((col, i) => ({
      key: `step-${i}`,
      title: i === 0 ? tr("run.start") : tr("run.step", { n: i + 1 }),
      tasks: col,
    }));
  }, [tasks, tr]);
  const kanban = useMemo(
    () =>
      KANBAN.map((c) => ({
        key: c.key,
        title: tr(`kanban.${c.key}`),
        tasks: tasks.filter((t) => c.statuses.includes(t.status)),
      }))
        // Failed / cancelled only shows when something is there; usually it would be an empty column.
        .filter((c) => c.key !== "stopped" || c.tasks.length),
    [tasks, tr],
  );
  const columns = view === "kanban" ? kanban : steps;

  return (
    <div className="board-area">
      <div className="board-switch" role="group" aria-label={tr("board.view")}>
        {(["steps", "kanban"] as BoardView[]).map((v) => (
          <button key={v} className={view === v ? "on" : ""} onClick={() => pick(v)}>
            {tr(`board.${v}`)}
          </button>
        ))}
      </div>
      <div className={`board ${view}`}>
        {columns.map((col) => (
          <div className={`column ${col.key}`} key={col.key}>
            <div className="col-head">
              {col.title}
              {view === "kanban" && <span className="col-count">{col.tasks.length}</span>}
            </div>
            {col.tasks.map((t) => (
              <TaskCard
                key={t.id}
                task={t}
                color={colorOf[t.assignee ?? ""]}
                selected={selected === t.id}
                onSelect={onSelect}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function TaskCard({
  task: t,
  color,
  selected,
  onSelect,
}: {
  task: Task;
  color?: string;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const { t: tr } = useI18n();
  return (
    <button className={`task ${t.status} ${selected ? "selected" : ""}`} onClick={() => onSelect(t.id)}>
      <div className="task-top">
        <span className={`status ${t.status}`}>
          {["running", "verifying", "reviewing"].includes(t.status) && <span className="spinner" />}
          {tr(`status.${t.status}`)}
        </span>
        {t.attempts > 1 && (
          <span className="attempts" title={tr("run.attempts")}>
            ×{t.attempts}
          </span>
        )}
      </div>
      <div className="task-title">{t.title}</div>
      <div className="task-foot">
        {t.previousAssignees?.length ? (
          <span className="handed" title={tr("run.reassigned", { from: t.previousAssignees.join(", ") })}>
            {t.previousAssignees.join(" → ")} →
          </span>
        ) : null}
        <span className="assignee" style={{ ["--c" as string]: color ?? "#888" }}>
          {t.assignee}
        </span>
        {t.dependsOn.length > 0 && <span className="deps">{tr("run.after", { deps: t.dependsOn.join(", ") })}</span>}
      </div>
    </button>
  );
}

function Inspector({
  runId,
  task,
  state,
  busy,
  color,
  agentName,
}: {
  runId: string;
  task: Task;
  state: RunState;
  busy: boolean;
  color?: string;
  /** The task agent's name, for "resume its session"; undefined if it cannot resume. */
  agentName?: string;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"output" | "brief" | "changes" | "terminal">("output");
  const out = state.output[task.id] ?? "";
  const box = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    if (box.current && stick.current) box.current.scrollTop = box.current.scrollHeight;
  }, [out, task.id]);
  return (
    <aside className={`inspector ${tab === "changes" || tab === "terminal" ? "wide" : ""}`}>
      <div className="insp-head">
        <span className="swatch" style={{ background: color }} />
        <div className="insp-title">
          <strong>{task.title}</strong>
          <span className="muted small">
            {task.id} · {task.assignee} · {t("insp.attempt", { n: Math.max(task.attempts, 1), max: task.maxAttempts })}
          </span>
        </div>
        <span className={`status ${task.status}`}>{t(`status.${task.status}`)}</span>
      </div>
      {state.outputs[task.id]?.length ? <Outputs files={state.outputs[task.id]!} /> : null}
      <div className="tabs">
        <button className={tab === "output" ? "on" : ""} onClick={() => setTab("output")}>
          {t("insp.output")}
        </button>
        <button className={tab === "brief" ? "on" : ""} onClick={() => setTab("brief")}>
          {t("insp.brief")}
        </button>
        <button className={tab === "changes" ? "on" : ""} onClick={() => setTab("changes")}>
          {t("insp.changes")}
        </button>
        <button className={tab === "terminal" ? "on" : ""} onClick={() => setTab("terminal")}>
          {t("insp.terminal")}
        </button>
      </div>
      {tab === "terminal" ? (
        <TerminalPane runId={runId} taskId={task.id} agent={agentName} />
      ) : tab === "changes" ? (
        <DiffReview
          runId={runId}
          task={task}
          canRevise={
            !busy &&
            state.phase === "finished" &&
            (task.status === "done" || (task.status === "failed" && !!task.feedback?.length))
          }
        />
      ) : tab === "output" ? (
        <pre
          ref={box}
          className="term"
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
        >
          {out || <span className="muted">{task.status === "queued" ? t("insp.waiting") : t("insp.noOutput")}</span>}
        </pre>
      ) : (
        <div className="brief">
          <Markdown text={task.brief} />
          {task.scope.length > 0 && (
            <>
              <h4>{t("insp.scope")}</h4>
              <div className="pills">
                {task.scope.map((s) => (
                  <code key={s}>{s}</code>
                ))}
              </div>
            </>
          )}
          {task.acceptance.length > 0 && (
            <>
              <h4>{t("insp.acceptance")}</h4>
              {task.acceptance.map((a) => (
                <pre key={a} className="md-code">
                  {a}
                </pre>
              ))}
            </>
          )}
        </div>
      )}
    </aside>
  );
}

function Integration({
  runId,
  branch,
  repo,
  sandbox,
  state,
  busy,
}: {
  runId: string;
  branch: string;
  repo: string;
  sandbox: boolean;
  state: RunState;
  busy: boolean;
}) {
  const { t } = useI18n();
  const cmd = `git -C "${repo}" diff --stat HEAD ${branch}`;
  type Status = Awaited<ReturnType<typeof window.orho.applyStatus>>;
  const [st, setSt] = useState<Status>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();
  const applied = state.applied.at(-1);
  useEffect(() => {
    if (!sandbox && !busy) window.orho.applyStatus(runId).then(setSt);
  }, [runId, sandbox, busy, state.applied.length]);
  const ok = st && st.error === undefined ? st : undefined;
  const apply = async (kind: "merge" | "pr") => {
    setWorking(true);
    setError(undefined);
    const r = await window.orho.applyResult(runId, kind);
    setWorking(false);
    if (r.error) setError(r.error);
  };
  const mergeBlocked = !ok
    ? undefined
    : !ok.branch
      ? t("apply.detached")
      : ok.dirty.length
        ? t("apply.dirty", { files: ok.dirty.slice(0, 3).join(", ") })
        : !ok.ahead
          ? t("apply.upToDate", { branch: ok.branch })
          : undefined;
  // Nothing to merge: the run changed no code (only shared folders or output files).
  if (ok && ok.changes === 0 && !applied)
    return (
      <div className="integration">
        <IconCheck />
        <div>
          <strong>{t("int.noCode")}</strong>
          <div className="muted small">{t("int.noCodeNote")}</div>
        </div>
        <span className="grow" />
        <button className="btn ghost small" onClick={() => window.orho.openPath(repo)}>
          <IconFolder /> {t("int.open")}
        </button>
      </div>
    );
  return (
    <div className="integration">
      <IconBranch />
      <div>
        <strong>
          {t("int.merged")} <code>{branch}</code>
        </strong>
        <div className="muted small">
          {applied
            ? applied.kind === "merge"
              ? t("apply.mergedInto", { branch: applied.branch, commit: applied.ref.slice(0, 8) })
              : t("apply.prOpened", { branch: applied.branch })
            : t("int.note")}
          {applied?.kind === "pr" && (
            <>
              {" "}
              <a href={applied.ref} onClick={(e) => (e.preventDefault(), window.orho.openPath(applied.ref))}>
                {applied.ref}
              </a>
            </>
          )}
        </div>
        {error && <div className="alert small">{error}</div>}
      </div>
      <span className="grow" />
      {ok && (
        <>
          <button
            className="btn primary small"
            disabled={working || !!mergeBlocked}
            title={mergeBlocked ?? t("apply.mergeHint", { branch: ok.branch ?? "" })}
            onClick={() => apply("merge")}
          >
            {t("apply.merge", { branch: ok.branch ?? "?" })}
          </button>
          {ok.remote && (
            <button
              className="btn ghost small"
              disabled={working || !ok.gh || !ok.branch}
              title={ok.gh ? t("apply.prHint") : t("apply.noGh")}
              onClick={() => apply("pr")}
            >
              {t("apply.pr")}
            </button>
          )}
        </>
      )}
      <button className="btn ghost small" onClick={() => window.orho.copyText(cmd)} title={cmd}>
        <IconCopy /> {t("int.copy")}
      </button>
      <button className="btn ghost small" onClick={() => window.orho.openPath(repo)}>
        <IconFolder /> {t("int.open")}
      </button>
    </div>
  );
}

/** Cost so far, and how much of the run's budget it is when one is set. */
function BudgetStat({
  state,
  budgetUsd,
  budgetTokens,
}: {
  state: RunState;
  budgetUsd?: number;
  budgetTokens?: number;
}) {
  const { t } = useI18n();
  const tokens = Object.values(state.usage).reduce((n, u) => n + u.inputTokens + u.outputTokens, 0);
  const used = Math.max(budgetUsd ? state.totalCostUsd / budgetUsd : 0, budgetTokens ? tokens / budgetTokens : 0);
  const level = used >= 1 ? "bad" : used >= 0.8 ? "warn" : "";
  const parts = [
    budgetUsd ? `${money(state.totalCostUsd)} / ${money(budgetUsd)}` : money(state.totalCostUsd),
    budgetTokens ? `${Math.round(tokens / 1000)}k / ${Math.round(budgetTokens / 1000)}k tok` : "",
  ].filter(Boolean);
  return (
    <span
      className={`stat budget ${level}`}
      title={budgetUsd || budgetTokens ? t("run.budget", { pct: Math.round(used * 100) }) : t("run.cost")}
    >
      {parts.join(" · ")}
    </span>
  );
}

/** Risky changes waiting for the user's yes. A rejection goes back to the worker with the note. */
function Approvals({ runId, state, onShow }: { runId: string; state: RunState; onShow: (taskId: string) => void }) {
  const { t } = useI18n();
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  const answer = async (id: string, approved: boolean) => {
    const r = await window.orho.resolveApproval(runId, id, approved, notes[id]);
    setError(r.error);
  };
  return (
    <div className="approvals">
      {state.approvals.map((a) => (
        <div key={a.id} className="approval">
          <div className="approval-head">
            <strong>{t("approvals.title")}</strong>
            <span>{actionText(a.action, t)}</span>
            {a.taskId && (
              <button className="chip ghost" onClick={() => onShow(a.taskId!)}>
                {t("approvals.showTask")}
              </button>
            )}
          </div>
          <pre className="approval-detail">{a.detail}</pre>
          <div className="approval-actions">
            <input
              type="text"
              placeholder={/ asks: /.test(a.action) ? t("approvals.answerPlaceholder") : t("approvals.notePlaceholder")}
              value={notes[a.id] ?? ""}
              onChange={(e) => setNotes({ ...notes, [a.id]: e.target.value })}
            />
            <button className="btn ghost" onClick={() => answer(a.id, false)}>
              {/ asks: /.test(a.action) ? t("approvals.stopTask") : t("approvals.reject")}
            </button>
            <button className="btn primary" onClick={() => answer(a.id, true)}>
              <IconCheck /> {/ asks: /.test(a.action) ? t("approvals.answer") : t("approvals.approve")}
            </button>
          </div>
        </div>
      ))}
      {error && <p className="alert small">{error}</p>}
    </div>
  );
}

/** Approval actions come from core in English ("task: Adds or changes dependencies"); translate the known ones. */
function actionText(action: string, t: ReturnType<typeof useI18n>["t"]): string {
  if (/ asks: /.test(action)) {
    const [who, q] = action.split(/ asks: (.*)/s);
    return t("approvals.asks", { task: who ?? "", question: q ?? "" });
  }
  const [task, what] = action.includes(": ")
    ? [action.slice(0, action.indexOf(": ")), action.slice(action.indexOf(": ") + 2)]
    : ["", action];
  const deleted = /^Deletes (\d+) file/.exec(what);
  const text =
    what === "Adds or changes dependencies"
      ? t("risk.dependencies")
      : what === "Changes CI, Docker or git hooks"
        ? t("risk.ci")
        : what === "Touches files that usually hold secrets"
          ? t("risk.secrets")
          : deleted
            ? t("risk.deleted", { n: deleted[1]! })
            : what;
  return task ? `${task}: ${text}` : text;
}

/** The app quit while this run was working: offer to continue where it stopped. */
function Interrupted({ runId, state, busy }: { runId: string; state: RunState; busy: boolean }) {
  const { t } = useI18n();
  const [interrupted, setInterrupted] = useState(false);
  const [error, setError] = useState<string>();
  const active = state.phase === "running" || state.phase === "approved";
  useEffect(() => {
    if (active && !busy) window.orho.isInterrupted(runId).then(setInterrupted);
    else setInterrupted(false);
  }, [runId, active, busy]);
  if (!interrupted) return null;
  const done = Object.values(state.tasks).filter((x) => x.status === "done").length;
  return (
    <div className="integration warn">
      <strong>{t("resume.title")}</strong>
      <span className="muted small">{t("resume.note", { done, total: Object.keys(state.tasks).length })}</span>
      <span className="grow" />
      {error && <span className="alert small">{error}</span>}
      <button
        className="btn primary small"
        onClick={async () => {
          const r = await window.orho.resumeRun(runId);
          if (r.error) setError(r.error);
          else setInterrupted(false);
        }}
      >
        {t("resume.go")}
      </button>
    </div>
  );
}

/** Files the task delivered to the user's folder instead of committing them. */
function Outputs({ files }: { files: { path: string; dest: string; bytes: number }[] }) {
  const { t } = useI18n();
  const size = (b: number) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
  const folderOf = (p: string) => p.replace(/[\\/][^\\/]*$/, "");
  return (
    <div className="outputs">
      <div className="side-label">{t("out.title")}</div>
      {files.map((f) => (
        <div key={f.dest} className="output-row">
          <code title={f.dest}>{f.dest.split(/[\\/]/).slice(-2).join("/")}</code>
          <span className="muted small">{size(f.bytes)}</span>
          <button className="btn ghost small" onClick={() => window.orho.openPath(f.dest)}>
            {t("out.open")}
          </button>
          <button className="btn ghost small" onClick={() => window.orho.openPath(folderOf(f.dest))}>
            <IconFolder />
          </button>
        </div>
      ))}
      <div className="muted small">{t("out.note")}</div>
    </div>
  );
}
