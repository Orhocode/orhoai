import { contextBridge, ipcRenderer } from "electron";
import type { OrhoApi } from "./api";

const api: OrhoApi = {
  detectAgents: () => ipcRenderer.invoke("agents:detect"),
};

contextBridge.exposeInMainWorld("orho", api);
