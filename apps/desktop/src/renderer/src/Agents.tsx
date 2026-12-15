import { useEffect, useState } from "react";
import type { AccountView, AgentView, AuthStatusView } from "../../preload/api";
import { useI18n } from "./i18n";

export function Agents() {
  const { t } = useI18n();
  const [agents, setAgents] = useState<AgentView[] | null>(null);
  const load = () => window.orho.listAgents().then(setAgents);
  useEffect(() => {
    load();
  }, []);
  return (
    <section>
      <header className="row">
        <h1>{t("agents.title")}</h1>
        <button
          className="btn ghost"
          onClick={() => {
            setAgents(null);
            load();
          }}
        >
          {t("agents.refresh")}
        </button>
      </header>
      <p className="muted">{t("agents.lede")}</p>
      {!agents && <p className="muted">{t("agents.detecting")}</p>}
      <div className="stack">
        {agents?.map((a) => (
          <AgentCard key={a.key} agent={a} reload={load} />
        ))}
      </div>
    </section>
  );
}

function AgentCard({ agent, reload }: { agent: AgentView; reload: () => void }) {
  const { t } = useI18n();
  const [adding, setAdding] = useState(false);
  return (
    <div className="card">
      <div className="row">
        <div>
          <strong>{agent.displayName}</strong> <code>{agent.key}</code>
          <div className="muted small">{agent.version ?? "—"}</div>
        </div>
        <span className={agent.installed ? "pill ok" : "pill off"}>
          {agent.installed ? t("agents.installed") : t("agents.notFound")}
        </span>
      </div>
      {agent.installed && (
        <>
          {agent.accountMode === "single" && <p className="muted small">{t("agents.single")}</p>}
          <div className="accounts">
            {agent.accounts.map((acc) => (
              <AccountRow key={acc.id} agent={agent} account={acc} reload={reload} />
            ))}
          </div>
          <div className="row left">
            {agent.accountMode === "isolated" && !adding && (
              <button className="btn ghost" onClick={() => setAdding(true)}>
                {t("agents.add")}
              </button>
            )}
            {agent.accountMode === "single" && (
              <button className="btn ghost" onClick={() => window.orho.switchSignIn(agent.key)}>
                {t("agents.switch")}
              </button>
            )}
          </div>
          {adding && (
            <AddAccount
              agent={agent}
              done={() => {
                setAdding(false);
                reload();
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

function AccountRow({ agent, account, reload }: { agent: AgentView; account: AccountView; reload: () => void }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<AuthStatusView | null>(null);
  const [checking, setChecking] = useState(false);
  const active = agent.activeAccountId === account.id;
  const check = () => {
    setChecking(true);
    window.orho.authStatus(agent.key, account.id).then((s) => {
      setStatus(s);
      setChecking(false);
    });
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
          <strong>{account.isDefault ? t("agents.defaultSignIn") : account.label}</strong>
          {account.model && (
            <span className="muted small">
              {" "}
              · {t("agents.model")} {account.model}
            </span>
          )}
          <div className="muted small">
            {checking
              ? t("agents.checking")
              : status
                ? status.loggedIn
                  ? `${t("agents.signedIn")}${status.detail ? ` · ${status.detail}` : ""}`
                  : t("agents.notSignedIn")
                : ""}
          </div>
        </span>
      </label>
      <div className="row right">
        {status && !status.loggedIn && agent.accountMode === "isolated" && (
          <button className="btn" onClick={() => window.orho.signIn(agent.key, account.id)}>
            {t("agents.signIn")}
          </button>
        )}
        <button className="btn ghost" onClick={check}>
          {t("agents.check")}
        </button>
        {!account.isDefault && (
          <button
            className="btn ghost danger"
            onClick={() => window.orho.removeAccount(account.id).then((ok) => ok && reload())}
          >
            {t("agents.remove")}
          </button>
        )}
      </div>
    </div>
  );
}

function AddAccount({ agent, done }: { agent: AgentView; done: () => void }) {
  const { t } = useI18n();
  const [label, setLabel] = useState("");
  const [model, setModel] = useState("");
  const add = async () => {
    const acc = await window.orho.addAccount(agent.key, label, model || undefined);
    await window.orho.signIn(agent.key, acc.id);
    done();
  };
  return (
    <div className="add">
      <input placeholder={t("agents.name")} value={label} onChange={(e) => setLabel(e.target.value)} />
      <input placeholder={t("agents.defaultModel")} value={model} onChange={(e) => setModel(e.target.value)} />
      <button className="btn" disabled={!label.trim()} onClick={add}>
        {t("agents.addSignIn")}
      </button>
      <button className="btn ghost" onClick={done}>
        {t("agents.cancel")}
      </button>
    </div>
  );
}
