import { useEffect, useState } from "react";
import type { DetectedAgent } from "../../preload/api";

type View = "plan" | "control" | "agents";

const NAV: { id: View; label: string; hint: string }[] = [
  { id: "plan", label: "Planning", hint: "Talk with the lead agent" },
  { id: "control", label: "Control room", hint: "Watch the run live" },
  { id: "agents", label: "Agents", hint: "Installed coding agents" },
];

export function App() {
  const [view, setView] = useState<View>("agents");
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">OrhoAI</div>
        <nav>
          {NAV.map((n) => (
            <button key={n.id} className={view === n.id ? "nav active" : "nav"} onClick={() => setView(n.id)}>
              <span>{n.label}</span>
              <small>{n.hint}</small>
            </button>
          ))}
        </nav>
      </aside>
      <main className="main">
        {view === "plan" && <Placeholder title="Planning" text="Chat with the lead agent and approve a plan. Coming in issue #9." />}
        {view === "control" && <Placeholder title="Control room" text="Live task graph, agent output and decisions. Coming in issue #10." />}
        {view === "agents" && <Agents />}
      </main>
    </div>
  );
}

function Placeholder({ title, text }: { title: string; text: string }) {
  return (
    <section>
      <h1>{title}</h1>
      <p className="muted">{text}</p>
    </section>
  );
}

function Agents() {
  const [agents, setAgents] = useState<DetectedAgent[] | null>(null);
  const load = () => {
    setAgents(null);
    window.orho.detectAgents().then(setAgents);
  };
  useEffect(load, []);
  return (
    <section>
      <header className="row">
        <h1>Agents</h1>
        <button className="btn" onClick={load}>Refresh</button>
      </header>
      <p className="muted">Coding agent CLIs found on this computer. Each one uses its own sign-in.</p>
      {!agents && <p className="muted">Detecting…</p>}
      <div className="grid">
        {agents?.map((a) => (
          <div key={a.key} className="card">
            <div className="row">
              <strong>{a.displayName}</strong>
              <span className={a.installed ? "pill ok" : "pill off"}>{a.installed ? "Installed" : "Not found"}</span>
            </div>
            <code>{a.key}</code>
            <div className="muted">{a.version ?? "—"}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
