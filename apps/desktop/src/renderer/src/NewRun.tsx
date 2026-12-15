import { useEffect, useState } from "react";
import type { AgentView, ModelOption, WorkerInput } from "../../preload/api";
import { useI18n } from "./i18n";
import { IconFolder, IconPlus, IconSpark, IconTrash, Logo } from "./icons";
import { agentColor } from "./format";

/** Models per agent, fetched once from the agent's active account. */
const modelCache = new Map<string, Promise<ModelOption[]>>();
const loadModels = (agent: string) => {
  if (!modelCache.has(agent)) modelCache.set(agent, window.orho.listModels(agent));
  return modelCache.get(agent)!;
};

function ModelSelect({ agent, value, onChange }: { agent: string; value?: string; onChange: (m: string | undefined) => void }) {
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
      <option value="">{models ? t("new.defaultModel") : t("new.loadingModels")}</option>
      {models?.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
    </select>
  );
}

export function NewRun({ onCreated }: { onCreated: (runId: string) => void }) {
  const { t } = useI18n();
  const [agents, setAgents] = useState<AgentView[]>([]);
  const [goal, setGoal] = useState("");
  const [repo, setRepo] = useState<string | undefined>();
  const [repoError, setRepoError] = useState<string>();
  const [lead, setLead] = useState("claude-code");
  const [leadModel, setLeadModel] = useState<string>();
  const [workers, setWorkers] = useState<WorkerInput[]>([
    { id: "builder", adapter: "claude-code" },
    { id: "tester", adapter: "antigravity" },
  ]);
  const [review, setReview] = useState(true);
  const [concurrency, setConcurrency] = useState(3);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    window.orho.listAgents().then(setAgents);
  }, []);
  const installed = agents.filter((a) => a.installed);
  const leadCapable = installed.filter((a) => a.key === "claude-code" || a.key === "antigravity");
  const update = (i: number, patch: Partial<WorkerInput>) => setWorkers(workers.map((x, k) => (k === i ? { ...x, ...patch } : x)));

  const pick = async () => {
    const r = await window.orho.pickRepo();
    if (r.error) setRepoError(r.error);
    else if (r.path) {
      setRepo(r.path);
      setRepoError(undefined);
    }
  };

  const start = async () => {
    setStarting(true);
    setError(undefined);
    try {
      const ids = workers.map((w) => w.id.trim().toLowerCase().replace(/[^a-z0-9-]/g, "-"));
      if (new Set(ids).size !== ids.length) throw new Error(t("new.uniqueNames"));
      const runId = await window.orho.createRun({
        goal: goal.trim(),
        repo,
        lead,
        leadModel,
        workers: workers.map((w, i) => ({ ...w, id: ids[i]! })),
        review,
        concurrency,
      });
      onCreated(runId);
    } catch (e) {
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
      setStarting(false);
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
          {repo && <button className="chip ghost" onClick={() => setRepo(undefined)}>{t("new.useSandbox")}</button>}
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
          <button key={k} className="example" onClick={() => setGoal(t(k))}>{t(k)}</button>
        ))}
      </div>

      <div className="team card">
        <div className="team-head">
          <h3>{t("new.team")}</h3>
          <span className="muted small">{t("new.teamNote")}</span>
        </div>
        <div className="team-grid">
          <label className="field">
            <span>{t("new.lead")}</span>
            <select value={lead} onChange={(e) => { setLead(e.target.value); setLeadModel(undefined); }}>
              {leadCapable.map((a) => <option key={a.key} value={a.key}>{a.displayName}</option>)}
            </select>
          </label>
          <label className="field wide">
            <span>{t("new.leadModel")}</span>
            <ModelSelect agent={lead} value={leadModel} onChange={setLeadModel} />
          </label>
          <label className="field">
            <span>{t("new.parallel")}</span>
            <select value={concurrency} onChange={(e) => setConcurrency(Number(e.target.value))}>
              {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n === 1 ? t("new.task") : t("new.tasks", { n })}</option>)}
            </select>
          </label>
          <label className="field check">
            <input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} />
            <span>{t("new.review")}</span>
          </label>
        </div>
        <div className="workers">
          {workers.map((w, i) => (
            <div className="worker-row" key={i}>
              <span className="swatch" style={{ background: agentColor(i) }} />
              <input value={w.id} onChange={(e) => update(i, { id: e.target.value })} />
              <select value={w.adapter} onChange={(e) => update(i, { adapter: e.target.value, model: undefined })}>
                {installed.map((a) => <option key={a.key} value={a.key}>{a.displayName}</option>)}
              </select>
              <ModelSelect agent={w.adapter} value={w.model} onChange={(model) => update(i, { model })} />
              <button className="icon-btn" disabled={workers.length === 1} onClick={() => setWorkers(workers.filter((_, k) => k !== i))} title={t("new.removeWorker")}>
                <IconTrash />
              </button>
            </div>
          ))}
          <button className="btn ghost small" onClick={() => setWorkers([...workers, { id: `worker${workers.length + 1}`, adapter: installed[0]?.key ?? "claude-code" }])}>
            <IconPlus /> {t("new.addWorker")}
          </button>
        </div>
      </div>
    </div>
  );
}
