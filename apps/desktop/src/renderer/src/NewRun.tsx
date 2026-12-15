import { useEffect, useState } from "react";
import type { AgentView, ModelOption, TeamConfig, TeamWorker } from "../../preload/api";
import { useI18n } from "./i18n";
import { IconFolder, IconPlus, IconSpark, IconTrash, Logo } from "./icons";
import { agentColor } from "./format";

/** Models per agent, fetched once from the agent's active account. */
const modelCache = new Map<string, Promise<ModelOption[]>>();
const loadModels = (agent: string) => {
  if (!modelCache.has(agent)) modelCache.set(agent, window.orho.listModels(agent));
  return modelCache.get(agent)!;
};

function ModelSelect({
  agent,
  value,
  onChange,
  emptyLabel,
}: {
  agent: string;
  value?: string;
  onChange: (m: string | undefined) => void;
  /** Text of the "no model chosen" option; defaults to "Default model". */
  emptyLabel?: string;
}) {
  const { t } = useI18n();
  const [models, setModels] = useState<ModelOption[] | null>(null);
  useEffect(() => {
    setModels(null);
    let alive = true;
    loadModels(agent).then((m) => alive && setModels(m));
    return () => {
      alive = false;
    };
  }, [agent]);
  return (
    <select value={value ?? ""} disabled={!models} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">{models ? (emptyLabel ?? t("new.defaultModel")) : t("new.loadingModels")}</option>
      {models?.map((m) => (
        <option key={m.id} value={m.id}>
          {m.label}
        </option>
      ))}
    </select>
  );
}

export function NewRun({ onCreated }: { onCreated: (runId: string) => void }) {
  const { t } = useI18n();
  const t_ = t;
  const [agents, setAgents] = useState<AgentView[]>([]);
  const [goal, setGoal] = useState("");
  const [repo, setRepo] = useState<string | undefined>();
  const [repoError, setRepoError] = useState<string>();
  const [team, setTeam] = useState<TeamConfig>();
  const [teamSource, setTeamSource] = useState<"project" | "last">("last");
  const [leadCapableKeys, setLeadCapableKeys] = useState<string[]>([]);
  const [saved, setSaved] = useState<string>();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string>();

  // The team follows the chosen repo: its orhoai.config.json, else the last used team.
  useEffect(() => {
    setSaved(undefined);
    window.orho.teamFor(repo).then((r) => {
      setTeam(r.team);
      setTeamSource(r.source);
      setLeadCapableKeys(r.leadCapable);
      if (r.error) setError(r.error);
    });
  }, [repo]);
  const patch = (p: Partial<TeamConfig>) => team && setTeam({ ...team, ...p });
  const workers = team?.workers ?? [];
  const setWorkers = (w: TeamWorker[]) => patch({ workers: w });

  useEffect(() => {
    window.orho.listAgents().then(setAgents);
  }, []);
  const installed = agents.filter((a) => a.installed);
  const leadCapable = installed.filter((a) => leadCapableKeys.includes(a.key));
  const update = (i: number, p: Partial<TeamWorker>) =>
    setWorkers(workers.map((x, k) => (k === i ? { ...x, ...p } : x)));

  const pick = async () => {
    const r = await window.orho.pickRepo();
    if (r.error) setRepoError(r.error);
    else if (r.path) {
      setRepo(r.path);
      setRepoError(undefined);
    }
  };

  const clean = (): TeamConfig => ({
    ...team!,
    workers: workers.map((w) => ({
      ...w,
      id: w.id
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, "-"),
    })),
  });

  const start = async () => {
    setStarting(true);
    setError(undefined);
    try {
      const t = clean();
      if (new Set(t.workers.map((w) => w.id)).size !== t.workers.length) throw new Error(t_("new.uniqueNames"));
      const runId = await window.orho.createRun({ goal: goal.trim(), repo, team: t });
      onCreated(runId);
    } catch (e) {
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
      setStarting(false);
    }
  };

  const saveToProject = async () => {
    if (!repo) return;
    const r = await window.orho.saveProjectTeam(repo, clean());
    if (r.error) setError(r.error);
    else if (r.file) {
      setSaved(r.file);
      setTeamSource("project");
    }
  };

  return (
    <div className="page new-page">
      <div className="hero">
        <Logo size={44} />
        <h1>{t("new.title")}</h1>
        <p className="muted">{t("new.lede")}</p>
      </div>

      <div className="composer card">
        <textarea
          autoFocus
          placeholder={t("new.placeholder")}
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && goal.trim() && start()}
        />
        <div className="composer-bar">
          <button className="chip" onClick={pick} title={t("new.repoTitle")}>
            <IconFolder /> {repo ? repo.split(/[\\/]/).slice(-2).join("/") : t("new.sandbox")}
          </button>
          {repo && (
            <button className="chip ghost" onClick={() => setRepo(undefined)}>
              {t("new.useSandbox")}
            </button>
          )}
          <span className="grow" />
          <span className="muted small">Ctrl+Enter</span>
          <button className="btn primary" disabled={!goal.trim() || starting} onClick={start}>
            <IconSpark /> {starting ? t("new.starting") : t("new.start")}
          </button>
        </div>
      </div>
      {repoError && <div className="alert">{repoError}</div>}
      {error && <div className="alert">{error}</div>}
      {!repo && <p className="muted small center">{t("new.sandboxNote")}</p>}

      <div className="examples">
        {(["new.ex1", "new.ex2", "new.ex3"] as const).map((k) => (
          <button key={k} className="example" onClick={() => setGoal(t(k))}>
            {t(k)}
          </button>
        ))}
      </div>

      {team && (
        <div className="team card">
          <div className="team-head">
            <h3>{t("new.team")}</h3>
            <span className="muted small">{t("new.teamNote")}</span>
            <span className="grow" />
            {teamSource === "project" && <span className="badge">{t("team.fromProject")}</span>}
            {repo && (
              <button className="btn ghost small" onClick={saveToProject} title={t("team.saveHint")}>
                {t("team.save")}
              </button>
            )}
          </div>
          {saved && <div className="note-ok small">{t("team.saved", { file: saved })}</div>}
          <div className="team-grid">
            <label className="field">
              <span>{t("new.lead")}</span>
              <select
                value={team.lead}
                onChange={(e) => patch({ lead: e.target.value, leadModel: undefined, reviewModel: undefined })}
              >
                {leadCapable.map((a) => (
                  <option key={a.key} value={a.key}>
                    {a.displayName}
                  </option>
                ))}
              </select>
            </label>
            <label className="field wide">
              <span>{t("new.leadModel")}</span>
              <ModelSelect agent={team.lead} value={team.leadModel} onChange={(leadModel) => patch({ leadModel })} />
            </label>
            <label className="field">
              <span>{t("new.parallel")}</span>
              <select value={team.concurrency} onChange={(e) => patch({ concurrency: Number(e.target.value) })}>
                {[1, 2, 3, 4, 5, 6, 8].map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? t("new.task") : t("new.tasks", { n })}
                  </option>
                ))}
              </select>
            </label>
            <label className="field check">
              <input type="checkbox" checked={team.review} onChange={(e) => patch({ review: e.target.checked })} />
              <span>{t("new.review")}</span>
            </label>
            <label className="field check" title={t("new.autoStartHint")}>
              <input
                type="checkbox"
                checked={!!team.autoStart}
                onChange={(e) => patch({ autoStart: e.target.checked || undefined })}
              />
              <span>{t("new.autoStart")}</span>
            </label>
            {team.review && (
              <label className="field wide" title={t("new.reviewModelHint")}>
                <span>{t("new.reviewModel")}</span>
                <ModelSelect
                  agent={team.lead}
                  value={team.reviewModel}
                  emptyLabel={t("new.sameAsLead")}
                  onChange={(reviewModel) => patch({ reviewModel })}
                />
              </label>
            )}
          </div>
          <div className="workers">
            {workers.map((w, i) => (
              <div className="worker-row" key={i}>
                <span className="swatch" style={{ background: agentColor(i) }} />
                <input value={w.id} onChange={(e) => update(i, { id: e.target.value })} />
                <select value={w.adapter} onChange={(e) => update(i, { adapter: e.target.value, model: undefined })}>
                  {installed.map((a) => (
                    <option key={a.key} value={a.key}>
                      {a.displayName}
                    </option>
                  ))}
                </select>
                <ModelSelect agent={w.adapter} value={w.model} onChange={(model) => update(i, { model })} />
                <label className="worker-cmds" title={t("new.allCommandsHint")}>
                  <input
                    type="checkbox"
                    checked={w.commands === "all"}
                    onChange={(e) => update(i, { commands: e.target.checked ? "all" : undefined })}
                  />
                  {t("new.allCommands")}
                </label>
                <button
                  className="icon-btn"
                  disabled={workers.length === 1}
                  onClick={() => setWorkers(workers.filter((_, k) => k !== i))}
                  title={t("new.removeWorker")}
                >
                  <IconTrash />
                </button>
              </div>
            ))}
            <button
              className="btn ghost small"
              onClick={() =>
                setWorkers([
                  ...workers,
                  { id: `worker${workers.length + 1}`, adapter: installed[0]?.key ?? "claude-code" },
                ])
              }
            >
              <IconPlus /> {t("new.addWorker")}
            </button>
          </div>
          <details className="advanced">
            <summary>{t("team.advanced")}</summary>
            <div className="team-grid">
              <label className="field grow-field">
                <span>{t("team.gates")}</span>
                <input
                  placeholder="npm run lint, npm run build"
                  value={team.gates.join(", ")}
                  onChange={(e) =>
                    patch({
                      gates: e.target.value
                        .split(",")
                        .map((g) => g.trim())
                        .filter(Boolean),
                    })
                  }
                />
              </label>
              <label className="field">
                <span>{t("team.budgetUsd")}</span>
                <input
                  type="number"
                  min={0}
                  step={0.5}
                  placeholder={t("team.noLimit")}
                  value={team.budgetUsd ?? ""}
                  onChange={(e) => patch({ budgetUsd: Number(e.target.value) || undefined })}
                />
              </label>
              <label className="field">
                <span>{t("team.budgetTokens")}</span>
                <input
                  type="number"
                  min={0}
                  step={10000}
                  placeholder={t("team.noLimit")}
                  value={team.budgetTokens ?? ""}
                  onChange={(e) => patch({ budgetTokens: Math.round(Number(e.target.value)) || undefined })}
                />
              </label>
              <label className="field">
                <span>{t("team.timeout")}</span>
                <input
                  type="number"
                  min={1}
                  max={600}
                  placeholder="20"
                  value={team.taskTimeoutMinutes ?? ""}
                  onChange={(e) => patch({ taskTimeoutMinutes: Math.round(Number(e.target.value)) || undefined })}
                />
              </label>
              <label className="field">
                <span>{t("team.maxAttempts")}</span>
                <select value={team.maxAttempts} onChange={(e) => patch({ maxAttempts: Number(e.target.value) })}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="field grow-field">
              <span>{t("team.shared")}</span>
              <input
                type="text"
                placeholder=".tmp/filmler"
                value={(team.shared ?? []).join(", ")}
                onChange={(e) =>
                  patch({
                    shared: e.target.value
                      .split(",")
                      .map((g) => g.trim())
                      .filter(Boolean),
                  })
                }
              />
            </label>
            <p className="muted small">{t("team.gatesHint")}</p>
            <p className="muted small">{t("team.sharedHint")}</p>
            <p className="muted small">{t("team.budgetHint")}</p>
            <label className="field check">
              <input
                type="checkbox"
                checked={team.approvals !== false}
                onChange={(e) => patch({ approvals: e.target.checked })}
              />
              <span>{t("team.approvals")}</span>
            </label>
          </details>
          {repo && <MemoryEditor repo={repo} />}
        </div>
      )}
    </div>
  );
}

/** What OrhoAI remembers about the chosen project; the lead adds notes after each run. */
function MemoryEditor({ repo }: { repo: string }) {
  const { t } = useI18n();
  const [mem, setMem] = useState<{ notes: string; shared: string }>();
  const [text, setText] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    window.orho.getMemory(repo).then((m) => {
      setMem(m);
      setText(m.notes);
      setSaved(false);
    });
  }, [repo]);
  if (!mem) return null;
  const count = text.split("\n").filter((l) => l.trim()).length;
  return (
    <details className="advanced memory">
      <summary>{t("memory.title", { n: count })}</summary>
      <p className="muted small">{t("memory.lede")}</p>
      {mem.shared.trim() && (
        <>
          <span className="muted small">{t("memory.shared")}</span>
          <pre className="md-code">{mem.shared.trim()}</pre>
        </>
      )}
      <textarea
        rows={Math.min(14, Math.max(4, count + 2))}
        placeholder={t("memory.placeholder")}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setSaved(false);
        }}
      />
      <div className="row-end">
        {saved && <span className="muted small">{t("memory.saved")}</span>}
        <button
          className="btn ghost"
          disabled={text === mem.notes}
          onClick={async () => {
            await window.orho.setMemory(repo, text);
            setMem({ ...mem, notes: text.trim() ? text.trim() + "\n" : "" });
            setText(text.trim() ? text.trim() + "\n" : "");
            setSaved(true);
          }}
        >
          {t("memory.save")}
        </button>
      </div>
    </details>
  );
}
