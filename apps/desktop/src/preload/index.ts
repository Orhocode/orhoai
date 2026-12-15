import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { OrhoApi, StoredEvent } from "./api";

const api: OrhoApi = {
  listModels: (agent) => ipcRenderer.invoke("models:list", agent),
  listRuns: () => ipcRenderer.invoke("runs:list"),
  runEvents: (runId) => ipcRenderer.invoke("runs:events", runId),
  runConfig: (runId) => ipcRenderer.invoke("runs:config", runId),
  teamFor: (repo) => ipcRenderer.invoke("team:for", repo),
  saveProjectTeam: (repo, team) => ipcRenderer.invoke("team:saveProject", repo, team),
  isBusy: (runId) => ipcRenderer.invoke("runs:busy", runId),
  createRun: (input) => ipcRenderer.invoke("runs:create", input),
  sendMessage: (runId, text) => ipcRenderer.invoke("runs:send", runId, text),
  approveRun: (runId) => ipcRenderer.invoke("runs:approve", runId),
  getMemory: (repo) => ipcRenderer.invoke("memory:get", repo),
  setMemory: (repo, text) => ipcRenderer.invoke("memory:set", repo, text),
  resolveApproval: (runId, id, approved, note) => ipcRenderer.invoke("runs:resolveApproval", runId, id, approved, note),
  onOpenRun: (listener) => {
    const h = (_e: unknown, runId: string) => listener(runId);
    ipcRenderer.on("run:open", h);
    return () => ipcRenderer.removeListener("run:open", h);
  },
  openTerminal: (o) => ipcRenderer.invoke("pty:open", o),
  writeTerminal: (id, data) => ipcRenderer.send("pty:write", id, data),
  resizeTerminal: (id, cols, rows) => ipcRenderer.send("pty:resize", id, cols, rows),
  killTerminal: (id) => ipcRenderer.send("pty:kill", id),
  onTerminalData: (listener) => {
    const h = (_e: unknown, id: string, data: string) => listener(id, data);
    ipcRenderer.on("pty:data", h);
    return () => ipcRenderer.removeListener("pty:data", h);
  },
  onTerminalExit: (listener) => {
    const h = (_e: unknown, id: string, code: number) => listener(id, code);
    ipcRenderer.on("pty:exit", h);
    return () => ipcRenderer.removeListener("pty:exit", h);
  },
  applyStatus: (runId) => ipcRenderer.invoke("runs:applyStatus", runId),
  applyResult: (runId, kind) => ipcRenderer.invoke("runs:apply", runId, kind),
  isInterrupted: (runId) => ipcRenderer.invoke("runs:interrupted", runId),
  resumeRun: (runId) => ipcRenderer.invoke("runs:resume", runId),
  editPlan: (runId, draft) => ipcRenderer.invoke("runs:editPlan", runId, draft),
  taskDiff: (runId, taskId) => ipcRenderer.invoke("runs:diff", runId, taskId),
  reviseTask: (runId, taskId, comments) => ipcRenderer.invoke("runs:revise", runId, taskId, comments),
  cancelRun: (runId) => ipcRenderer.invoke("runs:cancel", runId),
  pickRepo: () => ipcRenderer.invoke("repo:pick"),
  openPath: (path) => ipcRenderer.invoke("shell:open", path),
  copyText: (text) => ipcRenderer.invoke("clipboard:write", text),
  onEvent: (listener) => {
    const h = (_e: IpcRendererEvent, ev: StoredEvent) => listener(ev);
    ipcRenderer.on("run:event", h);
    return () => ipcRenderer.removeListener("run:event", h);
  },
  onBusy: (listener) => {
    const h = (_e: IpcRendererEvent, runId: string, busy: boolean) => listener(runId, busy);
    ipcRenderer.on("run:busy", h);
    return () => ipcRenderer.removeListener("run:busy", h);
  },
  limits: () => ipcRenderer.invoke("usage:limits"),
  listAgents: () => ipcRenderer.invoke("agents:list"),
  authStatus: (agent, accountId) => ipcRenderer.invoke("accounts:status", agent, accountId),
  addAccount: (agent, label, model) => ipcRenderer.invoke("accounts:add", agent, label, model),
  updateAccount: (accountId, patch) => ipcRenderer.invoke("accounts:update", accountId, patch),
  removeAccount: (accountId) => ipcRenderer.invoke("accounts:remove", accountId),
  setActiveAccount: (agent, accountId) => ipcRenderer.invoke("accounts:setActive", agent, accountId),
  signIn: (agent, accountId) => ipcRenderer.invoke("accounts:signIn", agent, accountId),
  switchSignIn: (agent) => ipcRenderer.invoke("accounts:switchSignIn", agent),
};

contextBridge.exposeInMainWorld("orho", api);
