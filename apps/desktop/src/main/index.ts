import { app, BrowserWindow, ipcMain } from "electron";
import { join } from "node:path";
import { builtinAdapters } from "@orhoai/adapters";
import type { DetectedAgent } from "../preload/api";

function createWindow() {
  const win = new BrowserWindow({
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

ipcMain.handle("agents:detect", async (): Promise<DetectedAgent[]> =>
  Promise.all(
    builtinAdapters.map(async (a) => {
      const d = await a.detect();
      return { key: a.key, displayName: a.displayName, installed: d.installed, version: d.version };
    }),
  ),
);

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});
app.on("window-all-closed", () => process.platform !== "darwin" && app.quit());
