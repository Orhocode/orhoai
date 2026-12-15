import { useState } from "react";
import type { RunState } from "@orhoai/core/projection";
import { useI18n } from "./i18n";
import { IconPlus } from "./icons";

interface Draft {
  id: string;
  title: string;
  brief: string;
  scope: string;
  acceptance: string;
  dependsOn: string[];
  assignee: string;
  outputs: string;
  /** Kept as planned (looping checks are set by the lead). */
  loop?: { fixer: string; maxRounds: number };
}

const lines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/** Edit the proposed plan by hand before approving it. */
export function PlanEditor({
  runId,
  state,
  workers,
  onClose,
}: {
  runId: string;
  state: RunState;
  workers: string[];
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [tasks, setTasks] = useState<Draft[]>(() =>
    (state.plan?.tasks ?? []).map((x) => ({
      id: x.id,
      title: x.title,
      brief: x.brief,
      scope: x.scope.join("\n"),
      acceptance: x.acceptance.join("\n"),
      dependsOn: [...x.dependsOn],
      assignee: x.assignee ?? workers[0] ?? "",
      outputs: (x.outputs ?? []).join("\n"),
      loop: x.loop,
    })),
  );
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const patch = (i: number, p: Partial<Draft>) => setTasks((ts) => ts.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const remove = (i: number) =>
    setTasks((ts) => {
      const gone = ts[i]!.id;
      return ts.filter((_, j) => j !== i).map((x) => ({ ...x, dependsOn: x.dependsOn.filter((d) => d !== gone) }));
    });
  const add = () =>
    setTasks((ts) => {
      let n = ts.length + 1;
      while (ts.some((x) => x.id === `task-${n}`)) n++;
      return [
        ...ts,
        {
          id: `task-${n}`,
          title: "",
          brief: "",
          scope: "",
          acceptance: "",
          dependsOn: [],
          assignee: workers[0] ?? "",
          outputs: "",
        },
      ];
    });
  const save = async () => {
    setSaving(true);
    const r = await window.orho.editPlan(runId, {
      goal: state.plan?.goal ?? "",
      tasks: tasks.map((x) => ({
        id: x.id.trim(),
        title: x.title.trim() || x.id,
        brief: x.brief.trim(),
        scope: lines(x.scope),
        acceptance: lines(x.acceptance),
        dependsOn: x.dependsOn,
        assignee: x.assignee,
        outputs: lines(x.outputs),
        loop: x.loop ?? null,
      })),
    });
    setSaving(false);
    setErrors(r.errors);
    if (!r.errors.length) onClose();
  };

  return (
    <div className="plan-editor">
      <div className="pe-head">
        <strong>{t("pe.title")}</strong>
        <span className="muted small">{t("pe.lede")}</span>
      </div>
      {tasks.map((x, i) => (
        <div className="pe-task card" key={i}>
          <div className="pe-row">
            <label className="field">
              <span>{t("pe.id")}</span>
              <input
                type="text"
                value={x.id}
                onChange={(e) => {
                  const next = e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-");
                  // Keep other tasks' dependencies pointing at the renamed task.
                  setTasks((ts) =>
                    ts.map((y, j) =>
                      j === i
                        ? { ...y, id: next }
                        : { ...y, dependsOn: y.dependsOn.map((d) => (d === x.id ? next : d)) },
                    ),
                  );
                }}
              />
            </label>
            <label className="field grow-field">
              <span>{t("pe.taskTitle")}</span>
              <input type="text" value={x.title} onChange={(e) => patch(i, { title: e.target.value })} />
            </label>
            <label className="field">
              <span>{t("pe.assignee")}</span>
              <select value={x.assignee} onChange={(e) => patch(i, { assignee: e.target.value })}>
                {workers.map((w) => (
                  <option key={w} value={w}>
                    {w}
                  </option>
                ))}
              </select>
            </label>
            <button className="btn ghost small pe-remove" onClick={() => remove(i)} title={t("pe.remove")}>
              ✕
            </button>
          </div>
          <label className="field">
            <span>{t("pe.brief")}</span>
            <textarea rows={4} value={x.brief} onChange={(e) => patch(i, { brief: e.target.value })} />
          </label>
          <div className="pe-row">
            <label className="field grow-field">
              <span>{t("pe.acceptance")}</span>
              <textarea
                rows={2}
                placeholder="npm test"
                value={x.acceptance}
                onChange={(e) => patch(i, { acceptance: e.target.value })}
              />
            </label>
            <label className="field grow-field">
              <span>{t("pe.scope")}</span>
              <textarea
                rows={2}
                placeholder="src/**"
                value={x.scope}
                onChange={(e) => patch(i, { scope: e.target.value })}
              />
            </label>
          </div>
          <label className="field">
            <span>{t("pe.outputs")}</span>
            <textarea
              rows={1}
              placeholder="renders/*.mp4"
              value={x.outputs}
              onChange={(e) => patch(i, { outputs: e.target.value })}
            />
          </label>
          {tasks.length > 1 && (
            <div className="pe-deps">
              <span className="muted small">{t("pe.after")}</span>
              {tasks
                .filter((y) => y.id !== x.id)
                .map((y) => (
                  <label key={y.id} className="chip">
                    <input
                      type="checkbox"
                      checked={x.dependsOn.includes(y.id)}
                      onChange={(e) =>
                        patch(i, {
                          dependsOn: e.target.checked ? [...x.dependsOn, y.id] : x.dependsOn.filter((d) => d !== y.id),
                        })
                      }
                    />
                    {y.id}
                  </label>
                ))}
            </div>
          )}
        </div>
      ))}
      <button className="btn ghost" onClick={add}>
        <IconPlus /> {t("pe.add")}
      </button>
      {errors.length > 0 && (
        <div className="alert small">
          {errors.map((e) => (
            <div key={e}>{e}</div>
          ))}
        </div>
      )}
      <div className="pe-actions">
        <button className="btn ghost" onClick={onClose}>
          {t("pe.cancel")}
        </button>
        <button className="btn primary" disabled={saving} onClick={save}>
          {t("pe.save")}
        </button>
      </div>
    </div>
  );
}
