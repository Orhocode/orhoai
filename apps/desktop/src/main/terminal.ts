import { spawn } from "node:child_process";

/**
 * Open a visible terminal window that runs `commands` one after another with `env`.
 * Used for agent sign-in: the user types credentials into the CLI itself, never into OrhoAI.
 */
export function openTerminal(title: string, commands: string[][], env: Record<string, string>): void {
  const fullEnv = { ...process.env, ...env };
  const line = (sep: string) => commands.map((c) => c.join(" ")).join(sep);

  if (process.platform === "win32") {
    spawn("cmd.exe", ["/c", "start", title, "cmd", "/k", line(" && ")], {
      env: fullEnv,
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    }).unref();
    return;
  }

  const exports = Object.entries(env)
    .map(([k, v]) => `export ${k}='${v.replace(/'/g, "'\\''")}'`)
    .join("; ");
  const script = [exports, line(" && ")].filter(Boolean).join("; ");

  if (process.platform === "darwin") {
    const escaped = script.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    spawn(
      "osascript",
      ["-e", `tell application "Terminal" to do script "${escaped}"`, "-e", 'tell application "Terminal" to activate'],
      {
        detached: true,
        stdio: "ignore",
      },
    ).unref();
    return;
  }

  spawn("x-terminal-emulator", ["-e", "sh", "-c", `${script}; exec $SHELL`], {
    env: fullEnv,
    detached: true,
    stdio: "ignore",
  }).unref();
}
