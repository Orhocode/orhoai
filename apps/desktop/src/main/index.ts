import { app, BrowserWindow, clipboard, dialog, ipcMain, Notification, shell } from "electron";
import { join } from "node:path";
import { builtinAdapters, type AgentAdapter } from "@orhoai/adapters";
import { DEFAULT_ACCOUNT, RunManager, writeProjectConfig, type DraftPlan, type TeamConfig } from "@orhoai/core";
import type { ReviewComment } from "@orhoai/shared";
import type { AccountView, AgentView } from "../preload/api";
import { captureDocs } from "./capture";
import { openTerminal } from "./terminal";
import { Terminals } from "./pty";

let win: BrowserWindow | undefined;
const send = (channel: string, ...args: unknown[]) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
};
const runs = new RunManager({ onBusy: (runId, busy) => send("run:busy", runId, busy) });
const accounts = runs.accounts;
const terminals = new Terminals(
  (id, data) => send("pty:data", id, data),
  (id, code) => send("pty:exit", id, code),
);
runs.store.subscribe((e) => {
  send("run:event", e);
  // An approval blocks a task until the user answers: tell them even if the window is in the background.
  if (e.event.type === "approval.requested" && Notification.isSupported() && !win?.isFocused()) {
    const n = new Notification({ title: "OrhoAI: approval needed", body: e.event.action });
    n.on("click", () => {
      win?.show();
      win?.focus();
      send("run:open", e.runId);
    });
    n.show();
  }
});

function adapter(key: string): AgentAdapter {
  const a = builtinAdapters.find((x) => x.key === key);
  if (!a) throw new Error(`Unknown agent ${key}`);
  return a;
}

function accountViews(a: AgentAdapter): AccountView[] {
  const def: AccountView = { id: DEFAULT_ACCOUNT, label: "Default sign-in", isDefault: true };
  return [def, ...accounts.list(a.key).map((p) => ({ id: p.id, label: p.label, model: p.model, isDefault: false }))];
}

function createWindow() {
  win = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1100,
    minHeight: 680,
    title: "OrhoAI",
    backgroundColor: "#0b0c10",
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: false,
    },
  });
  if (process.env.ORHOAI_CAPTURE) {
    const out = process.env.ORHOAI_CAPTURE;
    win.webContents.once("did-finish-load", () => {
      captureDocs(win!, out).catch((e) => {
        console.error(e);
        app.exit(1);
      });
    });
  }
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else win.loadFile(join(__dirname, "../renderer/index.html"));
}

ipcMain.handle("agents:list", async (): Promise<AgentView[]> =>
  Promise.all(
    builtinAdapters.map(async (a) => {
      const d = await a.detect();
      return {
        key: a.key,
        displayName: a.displayName,
        installed: d.installed,
        version: d.version,
        accountMode: a.accounts.mode,
        activeAccountId: accounts.activeId(a.key),
        accounts: accountViews(a),
      };
    }),
  ),
);

ipcMain.handle("accounts:status", (_e, agent: string, id: string) => {
  const a = adapter(agent);
  return a.authStatus(accounts.env(a, id));
});

ipcMain.handle("accounts:add", (_e, agent: string, label: string, model?: string): AccountView => {
  const p = accounts.add(adapter(agent), label, model);
  return { id: p.id, label: p.label, model: p.model, isDefault: false };
});

ipcMain.handle("accounts:update", (_e, id: string, patch: { label?: string; model?: string }) => {
  accounts.update(id, patch);
});

ipcMain.handle("accounts:remove", async (_e, id: string) => {
  const p = accounts.get(id);
  if (!p) return false;
  const { response } = await dialog.showMessageBox(win!, {
    type: "warning",
    buttons: ["Remove", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    title: "Remove account",
    message: `Remove the account "${p.label}"?`,
    detail:
      "Its saved sign-in on this computer is deleted. The account itself is not affected; you can add it again later.",
  });
  if (response !== 0) return false;
  accounts.remove(id);
  return true;
});

ipcMain.handle("accounts:setActive", (_e, agent: string, id: string) => accounts.setActive(agent, id));

ipcMain.handle("accounts:signIn", (_e, agent: string, id: string) => {
  const a = adapter(agent);
  const label = id === DEFAULT_ACCOUNT ? "default" : (accounts.get(id)?.label ?? id);
  openTerminal(`OrhoAI sign-in: ${a.displayName} (${label})`, [a.accounts.loginCommand], accounts.env(a, id));
});

ipcMain.handle("accounts:switchSignIn", (_e, agent: string) => {
  const a = adapter(agent);
  openTerminal(`OrhoAI switch account: ${a.displayName}`, [a.accounts.logoutCommand, a.accounts.loginCommand], {});
});

// Models the active account of an agent can use; cached per agent+account for the session.
const modelCache = new Map<string, Promise<{ id: string; label: string }[]>>();
ipcMain.handle("usage:limits", () => runs.limits());

ipcMain.handle("models:list", (_e, agent: string) => {
  const a = adapter(agent);
  const key = `${agent}:${accounts.activeId(agent)}`;
  if (!modelCache.has(key))
    modelCache.set(
      key,
      a.models(accounts.env(a)).catch(() => []),
    );
  return modelCache.get(key);
});

ipcMain.handle("runs:list", () => runs.list());
ipcMain.handle("runs:events", (_e, runId: string) => runs.events(runId));
ipcMain.handle("runs:config", (_e, runId: string) => runs.config(runId));
ipcMain.handle("runs:busy", (_e, runId: string) => runs.isBusy(runId));
ipcMain.handle("runs:create", (_e, input) => runs.create(input));
ipcMain.handle("team:for", (_e, repo?: string) => {
  try {
    return { ...runs.teamFor(repo), leadCapable: runs.leadCapable() };
  } catch (e) {
    return { team: runs.lastTeam(), source: "last", leadCapable: runs.leadCapable(), error: (e as Error).message };
  }
});
ipcMain.handle("team:saveProject", async (_e, repo: string, input: Partial<TeamConfig>) => {
  const { team, errors } = runs.checkTeam(input);
  if (!team) return { error: errors.join(" ") };
  const { response } = await dialog.showMessageBox(win!, {
    type: "question",
    buttons: ["Save", "Cancel"],
    defaultId: 0,
    cancelId: 1,
    title: "Save team",
    message: "Save this team as the project's default?",
    detail: `OrhoAI writes orhoai.config.json to:\n${repo}\n\nCommit it to share the team with everyone working on the project.`,
  });
  if (response !== 0) return { cancelled: true };
  return { file: writeProjectConfig(repo, team) };
});
ipcMain.handle("runs:applyStatus", (_e, runId: string) => {
  try {
    return runs.applyStatus(runId);
  } catch (err) {
    return { error: (err as Error).message };
  }
});
/** Merging changes the user's checked-out branch and pushing publishes code: confirm both natively. */
ipcMain.handle("runs:apply", async (_e, runId: string, kind: "merge" | "pr") => {
  try {
    const st = runs.applyStatus(runId);
    const repo = runs.config(runId).repo;
    const { response } = await dialog.showMessageBox(win!, {
      type: "question",
      buttons: [kind === "merge" ? "Merge" : "Push and open PR", "Cancel"],
      defaultId: 0,
      cancelId: 1,
      title: kind === "merge" ? "Merge the result" : "Open a pull request",
      message:
        kind === "merge"
          ? `Merge this run's result into ${st.branch}?`
          : `Push this run as orhoai/${runId} and open a pull request into ${st.branch}?`,
      detail:
        kind === "merge"
          ? `${st.ahead} commit(s) from ${st.integration} go into ${st.branch} in:\n${repo}\n\nOne merge commit; undo it with git revert -m 1 if needed.`
          : `The branch is pushed to ${st.remote} and a pull request is opened with the GitHub CLI.`,
    });
    if (response !== 0) return { cancelled: true };
    return kind === "merge" ? runs.applyMerge(runId) : runs.applyPullRequest(runId);
  } catch (err) {
    return { error: (err as Error).message };
  }
});
ipcMain.handle("runs:send", (_e, runId: string, text: string) => runs.send(runId, text));
ipcMain.handle("runs:editPlan", (_e, runId: string, draft: DraftPlan) => runs.editPlan(runId, draft));
ipcMain.handle("runs:interrupted", (_e, runId: string) => runs.isInterrupted(runId));
ipcMain.handle("runs:resume", (_e, runId: string) => {
  try {
    runs.resume(runId);
    return {};
  } catch (err) {
    return { error: (err as Error).message };
  }
});
ipcMain.handle("runs:approve", (_e, runId: string) => runs.approve(runId));
ipcMain.handle("memory:get", (_e, repo: string) => ({
  notes: runs.memory.read(repo),
  shared: runs.memory.shared(repo),
}));
ipcMain.handle("memory:set", (_e, repo: string, text: string) => runs.memory.write(repo, text));
ipcMain.handle("runs:resolveApproval", (_e, runId: string, id: string, approved: boolean, note?: string) => {
  try {
    runs.resolveApproval(runId, id, approved, note);
    return {};
  } catch (err) {
    return { error: (err as Error).message };
  }
});
ipcMain.handle("runs:diff", (_e, runId: string, taskId: string) => runs.diff(runId, taskId));
ipcMain.handle("runs:revise", (_e, runId: string, taskId: string, comments: ReviewComment[]) => {
  try {
    runs.revise(runId, taskId, comments);
    return {};
  } catch (err) {
    return { error: (err as Error).message };
  }
});
ipcMain.handle("runs:cancel", (_e, runId: string) => runs.cancel(runId));
ipcMain.handle("repo:pick", async () => {
  const r = await dialog.showOpenDialog(win!, { title: "Choose a git repository", properties: ["openDirectory"] });
  const path = r.filePaths[0];
  if (r.canceled || !path) return {};
  const error = runs.validateRepo(path);
  return error ? { error } : { path };
});
ipcMain.handle("shell:open", (_e, path: string) =>
  // Web links (e.g. a pull request) go to the browser; files and folders to their app.
  /^https:\/\//.test(path) ? shell.openExternal(path) : shell.openPath(path),
);
ipcMain.handle("clipboard:write", (_e, text: string) => clipboard.writeText(text));

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});
app.on("window-all-closed", () => {
  terminals.killAll();
  if (process.platform !== "darwin") app.quit();
});

/**
 * A terminal in a task's worktree (or the run's repository). With `resume`, it starts the
 * task agent's own session there, signed in to the same account OrhoAI used.
 */
ipcMain.handle(
  "pty:open",
  async (_e, o: { runId: string; taskId?: string; resume?: boolean; cols?: number; rows?: number }) => {
    try {
      const target = runs.terminalTarget(o.runId, o.taskId);
      const env = target.adapter ? accounts.env(target.adapter) : {};
      let command: string | undefined;
      if (o.resume) {
        const cmd = target.worktree ? await target.adapter?.resume?.(target.cwd, env) : undefined;
        if (!cmd) return { error: "No earlier session of this task's agent was found in its worktree." };
        command = cmd.join(" ");
      }
      const id = terminals.open({ cwd: target.cwd, env, command, cols: o.cols, rows: o.rows });
      return { id, cwd: target.cwd, worktree: target.worktree };
    } catch (err) {
      return { error: (err as Error).message };
    }
  },
);
ipcMain.on("pty:write", (_e, id: string, data: string) => terminals.write(id, data));
ipcMain.on("pty:resize", (_e, id: string, cols: number, rows: number) => terminals.resize(id, cols, rows));
ipcMain.on("pty:kill", (_e, id: string) => terminals.kill(id));
