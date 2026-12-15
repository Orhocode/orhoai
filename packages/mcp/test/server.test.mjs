import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { RunManager } from "@orhoai/core";
import { createServer } from "../dist/server.js";

const base = {
  displayName: "Fake",
  command: "x",
  accounts: { mode: "single", loginCommand: [], logoutCommand: [] },
  detect: async () => ({ installed: true }),
  authStatus: async () => ({ loggedIn: true }),
  models: async () => [],
};
// The lead first asks a question, then plans once it has an answer; it approves every review.
const lead = {
  ...base,
  key: "fake-lead",
  run: async () => ({ exitCode: 0 }),
  ask: async (req) => {
    if (req.prompt.includes("reviewing a worker's change"))
      return { data: { verdict: "approve", summary: "ok", comments: [] } };
    if (!req.prompt.includes("**User:** CommonJS")) return { data: { reply: "ESM or CommonJS?", plan: null } };
    return {
      data: {
        reply: "Plan ready",
        plan: {
          goal: "hello",
          tasks: [
            {
              id: "hello",
              title: "Write hello",
              brief: "write hello.txt",
              scope: [],
              acceptance: [`node -e "process.exit(require('fs').existsSync('hello.txt')?0:1)"`],
              dependsOn: [],
              assignee: "builder",
            },
          ],
        },
      },
    };
  },
};
const worker = {
  ...base,
  key: "fake-worker",
  run: async (req, out) => {
    out("writing hello.txt\n");
    writeFileSync(join(req.cwd, "hello.txt"), "hi\n");
    return { exitCode: 0 };
  },
};

async function connect() {
  const runs = new RunManager({ home: mkdtempSync(join(tmpdir(), "orhoai-mcp-")), adapters: [lead, worker] });
  // Make the fake team the default for new runs.
  writeFileSync(
    join(runs.home, "team.json"),
    JSON.stringify({ lead: "fake-lead", workers: [{ id: "builder", adapter: "fake-worker" }] }),
  );
  const server = createServer(runs);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { text: r.content.map((c) => c.text).join("\n"), isError: !!r.isError };
  };
  return { client, call };
}

test("lists the orchestration tools", async () => {
  const { client } = await connect();
  const names = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    "apply_result",
    "approve_run",
    "cancel_run",
    "get_diff",
    "get_run",
    "get_task_output",
    "list_runs",
    "resolve_approval",
    "resume_run",
    "revise_task",
    "send_message",
    "start_run",
  ]);
});

test("a whole run over MCP: start, answer, approve, follow, diff", async () => {
  const { call } = await connect();
  assert.match((await call("list_runs")).text, /No runs yet/);

  const started = await call("start_run", { goal: "Say hello" });
  assert.match(started.text, /ESM or CommonJS\?/);
  const runId = started.text.match(/Run (run-\S+)/)[1];

  assert.equal((await call("approve_run", { runId })).isError, true); // no plan yet
  const planned = await call("send_message", { runId, text: "CommonJS" });
  assert.match(planned.text, /Plan: hello[\s\S]*- hello → builder[\s\S]*approve_run/);

  const done = await call("approve_run", { runId, wait: true });
  assert.match(done.text, /Phase: finished/);
  assert.match(done.text, /hello \[done\]/);
  assert.match(done.text, /all checks pass on the merged result/);

  assert.match((await call("get_task_output", { runId, taskId: "hello" })).text, /writing hello\.txt/);
  assert.match((await call("get_diff", { runId, taskId: "_integration" })).text, /\+hi/);
  assert.match((await call("list_runs")).text, new RegExp(`${runId} \\[finished\\] 1/1`));
  assert.equal((await call("send_message", { runId, text: "more" })).isError, true);
});

test("unknown runs and bad input fail politely", async () => {
  const { call } = await connect();
  const r = await call("get_run", { runId: "run-nope" });
  assert.equal(r.isError, true);
  assert.match(r.text, /No run run-nope/);
  assert.equal((await call("start_run", { goal: "x", repo: tmpdir() })).isError, true); // not a git repo
});
