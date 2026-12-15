import { useEffect, useState } from "react";
import type { RunSummary } from "../../preload/api";
import { Agents } from "./Agents";
import { Usage } from "./Usage";
import { useI18n, type Lang } from "./i18n";
import { IconAgents, IconGauge, IconPlus, Logo } from "./icons";
import { NewRun } from "./NewRun";
import { RunView } from "./RunView";
import { money, timeAgo } from "./format";

type View = { kind: "new" } | { kind: "run"; runId: string } | { kind: "agents" } | { kind: "usage" };

export function App() {
  const { t, lang, setLang } = useI18n();
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [view, setView] = useState<View>({ kind: "new" });

  const refresh = () => window.orho.listRuns().then(setRuns);
  useEffect(() => {
    refresh();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = window.orho.onEvent(() => {
      clearTimeout(timer);
      timer = setTimeout(refresh, 400);
    });
    const offOpen = window.orho.onOpenRun((runId) => setView({ kind: "run", runId }));
    return () => {
      off();
      offOpen();
      clearTimeout(timer);
    };
  }, []);

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <Logo />
          <div>
            <div className="brand-name">OrhoAI</div>
            <div className="brand-sub">{t("brand.sub")}</div>
          </div>
        </div>
        <button className={`new-run ${view.kind === "new" ? "active" : ""}`} onClick={() => setView({ kind: "new" })}>
          <IconPlus /> {t("nav.newRun")}
        </button>
        <div className="side-label">{t("nav.runs")}</div>
        <div className="run-list">
          {runs.length === 0 && <div className="muted small pad">{t("nav.noRuns")}</div>}
          {runs.map((r) => (
            <button
              key={r.runId}
              className={`run-item ${view.kind === "run" && view.runId === r.runId ? "active" : ""}`}
              onClick={() => setView({ kind: "run", runId: r.runId })}
            >
              <span className={`dot ${r.phase} ${r.failed ? "failed" : ""}`} />
              <span className="run-item-body">
                <span className="run-goal">{r.goal || t("nav.newRun")}</span>
                <span className="run-meta">
                  {t(`phase.${r.phase}`)}
                  {r.tasksTotal ? ` · ${r.tasksDone}/${r.tasksTotal}` : ""} · {timeAgo(r.createdAt, t, lang)}
                  {r.costUsd ? ` · ${money(r.costUsd)}` : ""}
                </span>
                {r.interrupted && <span className="badge-approval">{t("resume.badge")}</span>}
                {r.approvals > 0 && <span className="badge-approval">{t("approvals.count", { n: r.approvals })}</span>}
              </span>
            </button>
          ))}
        </div>
        <button
          className={`side-nav ${view.kind === "usage" ? "active" : ""}`}
          onClick={() => setView({ kind: "usage" })}
        >
          <IconGauge /> {t("nav.usage")}
        </button>
        <button
          className={`side-nav ${view.kind === "agents" ? "active" : ""}`}
          onClick={() => setView({ kind: "agents" })}
        >
          <IconAgents /> {t("nav.agents")}
        </button>
        <div className="lang-switch" role="group" aria-label={t("lang.label")}>
          {(["en", "tr"] as Lang[]).map((l) => (
            <button key={l} className={lang === l ? "on" : ""} onClick={() => setLang(l)}>
              {l === "en" ? "English" : "Türkçe"}
            </button>
          ))}
        </div>
      </aside>
      <main className="main">
        {view.kind === "new" && (
          <NewRun
            onCreated={(runId) => {
              refresh();
              setView({ kind: "run", runId });
            }}
          />
        )}
        {view.kind === "run" && <RunView key={view.runId} runId={view.runId} />}
        {view.kind === "usage" && (
          <div className="page">
            <Usage />
          </div>
        )}
        {view.kind === "agents" && (
          <div className="page">
            <Agents />
          </div>
        )}
      </main>
    </div>
  );
}
