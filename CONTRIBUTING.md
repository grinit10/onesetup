# Contributing to Onesetup

Thank you for helping. Bug reports with a small reproduction and corrections to client formats are especially useful.

## Setup

You need Node.js 22 or later for development. Onesetup itself supports Node.js 20 and later.

```bash
npm install
npm run typecheck
npm run lint
npm test
```

`npm run test:unit` and `npm run test:integration` each run part of the suite. The tests use temporary folders and never touch your real configuration.

To try a change on your own setup, run `npm run build` and then `node dist/bin/onesetup.js sync --diff`, which only previews.

## Rules the code must keep

1. **Never lose user content.** Onesetup may only change or delete what it created. Anything else is a conflict unless the user passes `--adopt`.
2. **Write only through the plan.** Adapters use `ctx.io` or the helpers, never `fs`. This is what makes previews, rollback, and restore work.
3. **Treat a repository as untrusted.** Validate every name and path that comes from `.agents/`.
4. **Keep paths in `src/core/paths.ts`**, with `home`, `platform`, `env`, and `workspace` passed in, so tests can cover every operating system.
5. **Avoid new dependencies.** The two parsers are there because hand-written ones lost data. A new runtime dependency needs a similarly strong reason.

A bug fix needs a test that fails without it. [How Onesetup works](./docs/how-it-works.md) explains the design.

## Adding a client

1. Find the client's official documentation for its paths and formats, and link it in the pull request.
2. Add the client ID and its paths to `src/types.ts` and `src/core/paths.ts`, and its installation markers to `src/core/detect.ts`.
3. Describe its MCP fields in `DIALECTS` in `src/core/mcp.ts`.
4. Create `src/adapters/<client>.ts` and register it in `src/adapters/index.ts`.
5. Extend the round-trip tests in `test/integration/lossless.test.ts`.
6. Update the table in `README.md`, `docs/clients.md`, and `CHANGELOG.md`.

## Pull requests

Keep each pull request to one change, and describe what it changes for users. Report security problems privately, as described in [SECURITY.md](./SECURITY.md).
