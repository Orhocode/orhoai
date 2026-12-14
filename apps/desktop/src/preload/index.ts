import { contextBridge, ipcRenderer } from "electron";
import type { OrhoApi } from "./api";

const api: OrhoApi = {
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
