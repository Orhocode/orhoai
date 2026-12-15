import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, type BrowserWindow } from "electron";

/**
 * Screenshot mode for the docs (ORHOAI_CAPTURE=<output dir>): drives one real run through
 * the UI in English and saves a PNG at each stage, then quits. Use it with a fresh
 * ORHOAI_HOME so only that run shows in the sidebar.
 */
export async function captureDocs(win: BrowserWindow, outDir: string): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (code: string, timeoutMs: number) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await js<boolean>(code)) return;
      await sleep(1000);
    }
    throw new Error(`capture: timed out waiting for ${code}`);
  };
  const shot = async (name: string) => {
    // Force a fresh frame: a background window may otherwise hand back the previous one.
    win.webContents.invalidate();
    await sleep(1500);
    await js("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
    const img = await win.webContents.capturePage();
    writeFileSync(join(outDir, name), img.toPNG());
    console.log(`capture: ${name}`);
  };
  const click = (selector: string) => js(`document.querySelector(${JSON.stringify(selector)})?.click()`);

  win.webContents.setBackgroundThrottling(false);
  win.setContentSize(1480, 900);
  if ((await js("localStorage.getItem('orhoai.lang')")) !== "en") {
    await js("localStorage.setItem('orhoai.lang','en')");
    win.webContents.reload();
    await new Promise<void>((r) => win.webContents.once("did-finish-load", () => r()));
  }
  await waitFor("!!document.querySelector('.example')", 20_000);
  await click(".example");
  await shot("new-run.png");

  await click(".composer .btn.primary");
  await waitFor("!!document.querySelector('.approve-bar')", 10 * 60_000);
  await shot("plan.png");

  await click(".approve-bar .btn.primary");
  await waitFor("!!document.querySelector('.task.running, .task.verifying, .task.reviewing')", 5 * 60_000);
  await sleep(25_000);
  await shot("running.png");

  await waitFor(
    "!!document.querySelector('.integration') || document.querySelectorAll('.task.failed').length > 0",
    30 * 60_000,
  );
  await shot("finished.png");
  app.quit();
}
