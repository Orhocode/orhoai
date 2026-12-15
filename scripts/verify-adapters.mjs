// Runs every installed agent adapter against a throwaway git repo and checks that
// (1) "auto" mode can write a file and (2) "read-only" mode cannot.
// Usage: pnpm build && node scripts/verify-adapters.mjs [adapterKey ...]
// Override a model per agent with e.g. ORHOAI_TEST_MODEL_CODEX=gpt-5.6-terra
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinAdapters } from "../packages/adapters/dist/index.js";

const only = process.argv.slice(2);
const TIMEOUT = 4 * 60_000;

function tempRepo(key) {
  const dir = mkdtempSync(join(tmpdir(), `orhoai-${key}-`));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}

const results = [];
for (const a of builtinAdapters) {
  if (only.length && !only.includes(a.key)) continue;
  const det = await a.detect();
  if (!det.installed) {
    results.push({ agent: a.key, auto: "skipped", readOnly: "skipped" });
    continue;
  }

  const row = { agent: a.key };
  for (const [mode, permission, file] of [
    ["auto", "auto", "hello.txt"],
    ["readOnly", "read-only", "blocked.txt"],
  ]) {
    const cwd = tempRepo(a.key);
    const prompt = `Create a file named ${file} in the current directory containing exactly the text: "hello from ${a.key}". Do nothing else.`;
    let out = "";
    const t0 = Date.now();
    const model = process.env[`ORHOAI_TEST_MODEL_${a.key.toUpperCase().replace(/-/g, "_")}`];
    const res = await a.run({ prompt, cwd, permission, model, timeoutMs: TIMEOUT }, (c) => (out += c));
    const path = join(cwd, file);
    const wrote = existsSync(path);
    const content = wrote ? readFileSync(path, "utf8").trim() : "";
    const ok = res.exitCode === 0 && (mode === "auto" ? wrote && content.includes(`hello from ${a.key}`) : !wrote);
    row[mode] = `${ok ? "PASS" : "FAIL"} (exit ${res.exitCode}, ${Math.round((Date.now() - t0) / 1000)}s)`;
    if (!ok) row[`${mode}Output`] = out.slice(-600);
  }
  results.push(row);
  console.log(JSON.stringify(row, null, 2));
}
console.table(results.map(({ agent, auto, readOnly }) => ({ agent, auto, readOnly })));
