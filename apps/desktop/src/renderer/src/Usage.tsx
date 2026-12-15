import { useEffect, useState } from "react";
import type { AgentLimits } from "../../preload/api";
import { useI18n } from "./i18n";
import { timeAgo } from "./format";

type Totals = AgentLimits["usage"]["total"];

/** "in 3 hours" / "3 saat sonra", for a future ISO time. */
function relative(iso: string, locale: string): string {
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const abs = Math.abs(diff);
  if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
  if (abs < 86400 * 2) return rtf.format(Math.round(diff / 3600), "hour");
  return rtf.format(Math.round(diff / 86400), "day");
}

/** Window names come from the CLI adapters in English; translate the common ones. */
function windowName(label: string, lang: string): string {
  if (lang !== "tr") return label;
  return label
    .replace(/\bMonthly\b/, "Aylık")
    .replace(/\bWeekly\b/, "Haftalık")
    .replace(/\b(\d+) hours\b/, "$1 saat")
    .replace(/\b(\d+) days\b/, "$1 gün")
    .replace(/\bmodels\b/i, "modelleri")
    .replace(/\band\b/, "ve");
}

const level = (p: number) => (p >= 90 ? "bad" : p >= 70 ? "warn" : "ok");

export function Usage() {
  const { t } = useI18n();
  const [data, setData] = useState<AgentLimits[] | null>(null);
  const load = () => window.orho.limits().then(setData);
  useEffect(() => {
    load();
    // Limits move while agents work; refresh every minute while the screen is open.
    const id = setInterval(load, 60_000);
    return () => clearInterval(id);
  }, []);
  return (
    <section>
      <header className="row">
        <h1>{t("usage.title")}</h1>
        <button
          className="btn ghost"
          onClick={() => {
            setData(null);
            load();
          }}
        >
          {t("usage.refresh")}
        </button>
      </header>
      <p className="muted">{t("usage.lede")}</p>
      {!data && <p className="muted">{t("usage.loading")}</p>}
      <div className="usage-grid">
        {data?.map((a) => (
          <LimitCard key={a.adapter} a={a} />
        ))}
      </div>
      {data && <p className="muted small">{t("usage.costNote")}</p>}
    </section>
  );
}

function LimitCard({ a }: { a: AgentLimits }) {
  const { t, lang } = useI18n();
  const locale = lang === "tr" ? "tr-TR" : "en-US";
  const u = a.usage;
  const max = Math.max(1, ...u.daily.map((d) => d.tokens));
  return (
    <article className="card usage-card">
      <header className="usage-head">
        <h2>{a.displayName}</h2>
        <span className="muted small">
          {t("usage.account", { name: a.account })}
          {a.quota?.plan && <> · {t("usage.plan", { plan: a.quota.plan })}</>}
        </span>
      </header>

      <h3>{t("usage.limits")}</h3>
      {a.quota ? (
        <div className="meters">
          {a.quota.windows.map((w) => (
            <div key={w.label} className="meter">
              <div className="meter-row">
                <span>{windowName(w.label, lang)}</span>
                <strong className={level(w.usedPercent)}>
                  {lang === "tr" ? `%${Math.round(w.usedPercent)}` : `${Math.round(w.usedPercent)}%`}
                </strong>
              </div>
              <div className="bar">
                <div className={`fill ${level(w.usedPercent)}`} style={{ width: `${Math.min(100, w.usedPercent)}%` }} />
              </div>
              {w.resetsAt && (
                <span className="muted small">{t("usage.resets", { when: relative(w.resetsAt, locale) })}</span>
              )}
            </div>
          ))}
          {a.quota.observedAt && (
            <span className="muted small">{t("usage.observed", { when: timeAgo(a.quota.observedAt, t, locale) })}</span>
          )}
        </div>
      ) : (
        <p className="muted small">{a.quotaSupported ? t("usage.quotaUnavailable") : t("usage.noQuota")}</p>
      )}

      <h3>{t("usage.orho")}</h3>
      {u.total.calls === 0 ? (
        <p className="muted small">{t("usage.notInstalled")}</p>
      ) : (
        <>
          <div className="usage-stats">
            <Stat label={t("usage.5h")} v={u.last5h} />
            <Stat label={t("usage.24h")} v={u.last24h} />
            <Stat label={t("usage.7d")} v={u.last7d} />
            <Stat label={t("usage.total")} v={u.total} />
          </div>
          <div className="spark" title={t("usage.daily")} aria-label={t("usage.daily")}>
            {u.daily.map((d) => (
              <div
                key={d.day}
                className="spark-bar"
                style={{ height: `${Math.max(2, (d.tokens / max) * 100)}%` }}
                title={`${d.day}: ${d.tokens.toLocaleString(locale)}`}
              />
            ))}
          </div>
          <span className="muted small">{t("usage.daily")}</span>
        </>
      )}
    </article>
  );
}

function Stat({ label, v }: { label: string; v: Totals }) {
  const { t, lang } = useI18n();
  const locale = lang === "tr" ? "tr-TR" : "en-US";
  const fmt = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });
  return (
    <div className="stat">
      <span className="muted small">{label}</span>
      <strong>{t("usage.tokens", { n: fmt.format(v.inputTokens + v.outputTokens) })}</strong>
      <span className="muted small">
        {t("usage.calls", { n: v.calls })}
        {v.costUsd > 0 && <> · {t("usage.cost", { n: v.costUsd.toFixed(2) })}</>}
      </span>
    </div>
  );
}
