import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { useI18n } from "./i18n";

interface Session {
  key: string;
  ptyId?: string;
  term: Terminal;
  fit: FitAddon;
  /** The xterm DOM, moved between containers when the pane remounts. */
  host: HTMLDivElement;
  cwd?: string;
  worktree?: boolean;
  exited: boolean;
}

/**
 * Terminals live outside React: switching tabs or tasks must not kill a shell or lose its
 * scrollback. A pane looks its session up by key and re-attaches the same xterm.
 */
const sessions = new Map<string, Session>();
const byPty = new Map<string, Session>();
let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  window.orho.onTerminalData((id, data) => byPty.get(id)?.term.write(data));
  window.orho.onTerminalExit((id, code) => {
    const s = byPty.get(id);
    if (!s) return;
    s.exited = true;
    s.term.write(`\r\n\x1b[2m[exited with code ${code}]\x1b[0m\r\n`);
    byPty.delete(id);
  });
}

function create(key: string): Session {
  const term = new Terminal({
    fontFamily: '"Cascadia Code", Consolas, ui-monospace, monospace',
    fontSize: 13,
    cursorBlink: true,
    scrollback: 5000,
    theme: { background: "#101218", foreground: "#e8eaf2", cursor: "#8f7dff", selectionBackground: "#8f7dff55" },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const host = document.createElement("div");
  host.className = "xterm-host";
  term.open(host);
  const s: Session = { key, term, fit, host, exited: false };
  term.onData((d) => s.ptyId && window.orho.writeTerminal(s.ptyId, d));
  term.onResize(({ cols, rows }) => s.ptyId && window.orho.resizeTerminal(s.ptyId, cols, rows));
  sessions.set(key, s);
  return s;
}

export function TerminalPane({ runId, taskId, agent }: { runId: string; taskId?: string; agent?: string }) {
  const { t } = useI18n();
  const key = `${runId}:${taskId ?? ""}`;
  const box = useRef<HTMLDivElement>(null);
  const [session, setSession] = useState<Session | undefined>(() => sessions.get(key));
  const [error, setError] = useState<string>();
  const [, setTick] = useState(0);

  useEffect(() => {
    wire();
    setSession(sessions.get(key));
    setError(undefined);
  }, [key]);

  // Attach the session's xterm to this pane and keep it sized to it.
  useEffect(() => {
    const el = box.current;
    if (!session || !el) return;
    el.appendChild(session.host);
    const fit = () => {
      try {
        session.fit.fit();
      } catch {
        // Not visible yet.
      }
    };
    fit();
    session.term.focus();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (session.host.parentElement === el) el.removeChild(session.host);
    };
  }, [session]);

  const open = async (resume: boolean) => {
    setError(undefined);
    const old = sessions.get(key);
    if (old) {
      if (old.ptyId) window.orho.killTerminal(old.ptyId);
      old.term.dispose();
      sessions.delete(key);
    }
    const s = create(key);
    const r = await window.orho.openTerminal({ runId, taskId, resume, cols: 100, rows: 30 });
    if (r.error || !r.id) {
      s.term.dispose();
      sessions.delete(key);
      setSession(undefined);
      return setError(r.error);
    }
    s.ptyId = r.id;
    s.cwd = r.cwd;
    s.worktree = r.worktree;
    byPty.set(r.id, s);
    setSession(s);
    setTick((n) => n + 1);
  };

  const close = () => {
    if (!session) return;
    if (session.ptyId) window.orho.killTerminal(session.ptyId);
    session.term.dispose();
    sessions.delete(key);
    setSession(undefined);
  };

  if (!session)
    return (
      <div className="term-start">
        <p className="muted small">{taskId ? t("term.ledeTask") : t("term.ledeRepo")}</p>
        <div className="term-actions">
          <button className="btn ghost" onClick={() => open(false)}>
            {t("term.open")}
          </button>
          {taskId && agent && (
            <button className="btn primary" onClick={() => open(true)}>
              {t("term.resume", { agent })}
            </button>
          )}
        </div>
        {error && <p className="alert small">{error}</p>}
      </div>
    );

  return (
    <div className="term-pane">
      <div className="term-bar">
        <span className="muted small" title={session.cwd}>
          {session.worktree ? t("term.inWorktree") : t("term.inRepo")} ·{" "}
          {session.cwd?.split(/[\\/]/).slice(-2).join("/")}
        </span>
        <span className="grow" />
        {session.exited && (
          <button className="btn ghost small" onClick={() => open(false)}>
            {t("term.reopen")}
          </button>
        )}
        <button className="btn ghost small" onClick={close}>
          {t("term.close")}
        </button>
      </div>
      <div className="term-box" ref={box} />
    </div>
  );
}
