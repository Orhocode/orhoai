import { useEffect, useMemo, useState } from "react";
import type { ReviewComment, Task } from "@orhoai/shared";
import { useI18n } from "./i18n";

interface DiffLine {
  kind: "add" | "del" | "ctx" | "hunk";
  text: string;
  /** Line number in the new file (add / ctx). */
  line?: number;
  oldLine?: number;
}
interface DiffFile {
  path: string;
  lines: DiffLine[];
}

/** Parse `git diff` output into files and numbered lines. */
export function parseDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | undefined;
  let oldN = 0;
  let newN = 0;
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      const m = / b\/(.+)$/.exec(raw);
      file = { path: m?.[1] ?? raw, lines: [] };
      files.push(file);
      continue;
    }
    if (!file) continue;
    if (raw.startsWith("+++ ")) {
      if (raw !== "+++ /dev/null") file.path = raw.slice(4).replace(/^b\//, "");
      continue;
    }
    if (raw.startsWith("--- ") || raw.startsWith("index ") || /^(new|deleted) file mode/.test(raw)) continue;
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (h) {
      oldN = Number(h[1]);
      newN = Number(h[2]);
      file.lines.push({ kind: "hunk", text: raw });
      continue;
    }
    if (raw.startsWith("+")) file.lines.push({ kind: "add", text: raw.slice(1), line: newN++ });
    else if (raw.startsWith("-")) file.lines.push({ kind: "del", text: raw.slice(1), oldLine: oldN++ });
    else if (raw.startsWith(" ")) file.lines.push({ kind: "ctx", text: raw.slice(1), line: newN++, oldLine: oldN++ });
  }
  return files;
}

const key = (file: string, line: number) => `${file}:${line}`;

export function DiffReview({ runId, task, canRevise }: { runId: string; task: Task; canRevise: boolean }) {
  const { t } = useI18n();
  const [diff, setDiff] = useState<string | null>(null);
  const [comments, setComments] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string>();
  const [general, setGeneral] = useState("");
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);

  // Reload when the task changes or finishes another round.
  useEffect(() => {
    setDiff(null);
    window.orho.taskDiff(runId, task.id).then(setDiff);
  }, [runId, task.id, task.status, task.attempts]);

  const files = useMemo(() => (diff ? parseDiff(diff) : []), [diff]);
  const filled = Object.entries(comments).filter(([, v]) => v.trim());
  const count = filled.length + (general.trim() ? 1 : 0);

  const send = async () => {
    const list: ReviewComment[] = filled.map(([k, text]) => {
      const i = k.lastIndexOf(":");
      return { file: k.slice(0, i), line: Number(k.slice(i + 1)), text };
    });
    if (general.trim()) list.push({ text: general });
    setSending(true);
    setError(undefined);
    const r = await window.orho.reviseTask(runId, task.id, list);
    setSending(false);
    if (r.error) return setError(r.error);
    setComments({});
    setGeneral("");
    setOpen(undefined);
  };

  if (diff === null) return <p className="muted pad">{t("diff.loading")}</p>;
  return (
    <div className="diff-review">
      {task.feedback?.length ? (
        <div className="diff-sent">
          <span className="muted small">{t("diff.lastSent")}</span>
          {task.feedback.map((c, i) => (
            <div key={i} className="small">
              {c.file && <code>{`${c.file}${c.line ? `:${c.line}` : ""}`}</code>} {c.text}
            </div>
          ))}
        </div>
      ) : null}
      {!files.length && <p className="muted pad">{t("diff.empty")}</p>}
      {files.map((f) => (
        <div key={f.path} className="diff-file">
          <div className="diff-path">{f.path}</div>
          <table className="diff-table">
            <colgroup>
              <col className="ln-col" />
              <col className="ln-col" />
              <col />
            </colgroup>
            <tbody>
              {f.lines.map((l, i) => {
                const k = l.line !== undefined && l.kind !== "del" ? key(f.path, l.line) : undefined;
                const has = k && comments[k] !== undefined;
                return [
                  <tr
                    key={i}
                    className={`dl dl-${l.kind} ${k && canRevise ? "commentable" : ""}`}
                    title={k && canRevise ? t("diff.clickToComment") : undefined}
                    onClick={() => {
                      if (!k || !canRevise) return;
                      setComments((c) => (c[k] === undefined ? { ...c, [k]: "" } : c));
                      setOpen(k);
                    }}
                  >
                    <td className="ln">{l.kind === "hunk" ? "" : (l.oldLine ?? "")}</td>
                    <td className="ln">{l.kind === "hunk" ? "" : (l.line ?? "")}</td>
                    <td className="code">
                      {l.kind === "add" ? "+" : l.kind === "del" ? "-" : l.kind === "ctx" ? " " : ""}
                      {l.text}
                    </td>
                  </tr>,
                  has ? (
                    <tr key={`${i}-c`} className="dl-comment">
                      <td colSpan={3}>
                        <div className="dl-comment-box">
                          <textarea
                            autoFocus={open === k}
                            rows={2}
                            placeholder={t("diff.commentPlaceholder")}
                            value={comments[k!]}
                            onChange={(e) => setComments((c) => ({ ...c, [k!]: e.target.value }))}
                          />
                          <button
                            className="btn ghost small"
                            onClick={() =>
                              setComments((c) => {
                                const n = { ...c };
                                delete n[k!];
                                return n;
                              })
                            }
                          >
                            {t("diff.remove")}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ) : null,
                ];
              })}
            </tbody>
          </table>
        </div>
      ))}
      {canRevise ? (
        <div className="diff-send">
          <textarea
            rows={2}
            placeholder={t("diff.generalPlaceholder")}
            value={general}
            onChange={(e) => setGeneral(e.target.value)}
          />
          {error && <p className="alert small">{error}</p>}
          <button className="btn primary" disabled={!count || sending} onClick={send}>
            {t("diff.send", { n: count })}
          </button>
        </div>
      ) : (
        files.length > 0 && <p className="muted small pad">{t("diff.notYet")}</p>
      )}
    </div>
  );
}
