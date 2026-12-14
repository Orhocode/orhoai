import { useEffect, useState } from "react";
import type { AccountView, AgentView, AuthStatusView } from "../../preload/api";

type View = "plan" | "control" | "agents";

const NAV: { id: View; label: string; hint: string }[] = [
  { id: "plan", label: "Planning", hint: "Talk with the lead agent" },
  { id: "control", label: "Control room", hint: "Watch the run live" },
  { id: "agents", label: "Agents", hint: "Coding agents and accounts" },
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
  const [agents, setAgents] = useState<AgentView[] | null>(null);
  const load = () => window.orho.listAgents().then(setAgents);
  useEffect(() => {
    load();
  }, []);
  return (
    <section>
      <header className="row">
        <h1>Agents &amp; accounts</h1>
        <button className="btn ghost" onClick={() => { setAgents(null); load(); }}>Refresh</button>
      </header>
      <p className="muted">
        Coding agent CLIs on this computer and the accounts they use. You sign in inside the CLI itself;
        OrhoAI never sees your password or tokens.
      </p>
      {!agents && <p className="muted">Detecting…</p>}
      <div className="stack">
        {agents?.map((a) => <AgentCard key={a.key} agent={a} reload={load} />)}
      </div>
    </section>
  );
}

function AgentCard({ agent, reload }: { agent: AgentView; reload: () => void }) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="card">
      <div className="row">
        <div>
          <strong>{agent.displayName}</strong> <code>{agent.key}</code>
          <div className="muted small">{agent.version ?? "—"}</div>
        </div>
        <span className={agent.installed ? "pill ok" : "pill off"}>{agent.installed ? "Installed" : "Not found"}</span>
      </div>
      {agent.installed && (
        <>
          {agent.accountMode === "single" && (
            <p className="muted small">
              This CLI keeps one sign-in per computer. To use another account, switch the sign-in.
            </p>
          )}
          <div className="accounts">
            {agent.accounts.map((acc) => (
              <AccountRow key={acc.id} agent={agent} account={acc} reload={reload} />
            ))}
          </div>
          <div className="row left">
            {agent.accountMode === "isolated" && !adding && (
              <button className="btn ghost" onClick={() => setAdding(true)}>+ Add account</button>
            )}
            {agent.accountMode === "single" && (
              <button className="btn ghost" onClick={() => window.orho.switchSignIn(agent.key)}>Switch account…</button>
            )}
          </div>
          {adding && <AddAccount agent={agent} done={() => { setAdding(false); reload(); }} />}
        </>
      )}
    </div>
  );
}

function AccountRow({ agent, account, reload }: { agent: AgentView; account: AccountView; reload: () => void }) {
  const [status, setStatus] = useState<AuthStatusView | null>(null);
  const [checking, setChecking] = useState(false);
  const active = agent.activeAccountId === account.id;
  const check = () => {
    setChecking(true);
    window.orho.authStatus(agent.key, account.id).then((s) => { setStatus(s); setChecking(false); });
  };
  useEffect(check, [agent.key, account.id]);
  return (
    <div className={active ? "account active" : "account"}>
      <label className="radio">
        <input
          type="radio"
          name={`active-${agent.key}`}
          checked={active}
          disabled={agent.accountMode === "single"}
          onChange={() => window.orho.setActiveAccount(agent.key, account.id).then(reload)}
        />
        <span>
          <strong>{account.label}</strong>
          {account.model && <span className="muted small"> · model {account.model}</span>}
          <div className="muted small">
            {checking ? "Checking sign-in…" : status ? (status.loggedIn ? `Signed in${status.detail ? ` · ${status.detail}` : ""}` : "Not signed in") : ""}
          </div>
        </span>
      </label>
      <div className="row right">
        {status && !status.loggedIn && agent.accountMode === "isolated" && (
          <button className="btn" onClick={() => window.orho.signIn(agent.key, account.id)}>Sign in</button>
        )}
        <button className="btn ghost" onClick={check}>Check</button>
        {!account.isDefault && (
          <button className="btn ghost danger" onClick={() => window.orho.removeAccount(account.id).then((ok) => ok && reload())}>
            Remove
          </button>
        )}
      </div>
    </div>
  );
}

function AddAccount({ agent, done }: { agent: AgentView; done: () => void }) {
  const [label, setLabel] = useState("");
  const [model, setModel] = useState("");
  const add = async () => {
    const acc = await window.orho.addAccount(agent.key, label, model || undefined);
    await window.orho.signIn(agent.key, acc.id);
    done();
  };
  return (
    <div className="add">
      <input placeholder="Name, e.g. work or free plan" value={label} onChange={(e) => setLabel(e.target.value)} />
      <input placeholder="Default model (optional)" value={model} onChange={(e) => setModel(e.target.value)} />
      <button className="btn" disabled={!label.trim()} onClick={add}>Add and sign in</button>
      <button className="btn ghost" onClick={done}>Cancel</button>
    </div>
  );
}
