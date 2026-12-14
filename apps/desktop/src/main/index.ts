import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { join } from "node:path";
import { builtinAdapters, type AgentAdapter } from "@orhoai/adapters";
import { AccountStore, DEFAULT_ACCOUNT } from "@orhoai/core";
import type { AccountView, AgentView } from "../preload/api";
import { openTerminal } from "./terminal";

const accounts = new AccountStore();

function adapter(key: string): AgentAdapter {
  const a = builtinAdapters.find((x) => x.key === key);
  if (!a) throw new Error(`Unknown agent ${key}`);
  return a;
}

function accountViews(a: AgentAdapter): AccountView[] {
  const def: AccountView = { id: DEFAULT_ACCOUNT, label: "Default sign-in", isDefault: true };
  return [def, ...accounts.list(a.key).map((p) => ({ id: p.id, label: p.label, model: p.model, isDefault: false }))];
}

let win: BrowserWindow | undefined;

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: "OrhoAI",
    backgroundColor: "#0e0f13",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: false,
    },
  });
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
    detail: "Its saved sign-in on this computer is deleted. The account itself is not affected; you can add it again later.",
  });
  if (response !== 0) return false;
  accounts.remove(id);
  return true;
});

ipcMain.handle("accounts:setActive", (_e, agent: string, id: string) => accounts.setActive(agent, id));

ipcMain.handle("accounts:signIn", (_e, agent: string, id: string) => {
  const a = adapter(agent);
  const label = id === DEFAULT_ACCOUNT ? "default" : accounts.get(id)?.label ?? id;
  openTerminal(`OrhoAI sign-in: ${a.displayName} (${label})`, [a.accounts.loginCommand], accounts.env(a, id));
});

ipcMain.handle("accounts:switchSignIn", (_e, agent: string) => {
  const a = adapter(agent);
  openTerminal(`OrhoAI switch account: ${a.displayName}`, [a.accounts.logoutCommand, a.accounts.loginCommand], {});
});

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});
app.on("window-all-closed", () => process.platform !== "darwin" && app.quit());
