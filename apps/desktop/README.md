# @orhoai/desktop

The Electron app: new runs, planning chat with the lead agent, the live control room,
and agents & accounts. English and Turkish UI.

```bash
npx pnpm@9 app        # from the repo root: build everything and open the app
npx pnpm@9 app:dev    # with hot reload
```

**Docs screenshots.** `ORHOAI_CAPTURE=<dir>` drives one real run through the UI in English
and saves `new-run.png`, `plan.png`, `running.png` and `finished.png`, then quits. Use a
fresh `ORHOAI_HOME` so only that run appears in the sidebar:

```bash
ORHOAI_HOME=$(mktemp -d) ORHOAI_CAPTURE=../../docs/images npx pnpm@9 start
```
