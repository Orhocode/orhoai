# Contributing to OrhoAI

Thanks for helping! OrhoAI is early, so discussion is as valuable as code.

## Getting started

```bash
git clone https://github.com/Orhocode/orhoai
cd orhoai
pnpm install
pnpm typecheck
```

## How to contribute

1. Look for issues labelled `good first issue` or `help wanted`, or open an issue to
   discuss your idea first for anything large.
2. Fork, create a branch (`feat/...`, `fix/...`, `docs/...`).
3. Keep PRs focused; include tests for logic in `packages/core`.
4. Make sure `pnpm typecheck`, `pnpm test`, `pnpm lint` and `pnpm format:check` pass
   (`pnpm format` fixes formatting).
5. Open a PR using the template.

## Adding an agent adapter

Adapters live in `packages/adapters/src/`. Implement `AgentAdapter` (see `types.ts`):
`detect()` checks the CLI is installed, `run()` runs one headless turn in the given
working directory and streams output. Add it to `builtinAdapters` in `index.ts` and
document the headless command and permission mapping in `docs/ARCHITECTURE.md`.

## Commit messages

We use [Conventional Commits](https://www.conventionalcommits.org/):
`feat(adapters): add aider adapter`, `fix(core): ...`, `docs: ...`.

## Code of conduct

By participating you agree to follow our [Code of Conduct](CODE_OF_CONDUCT.md).
