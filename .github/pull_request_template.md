## What and why

<!-- What changes for users, and what problem does it solve? Link the issue if there is one. -->

## Checklist

- [ ] `npm run typecheck`, `npm run lint`, and `npm test` pass
- [ ] `node dist/bin/onesetup.js check --scope workspace` and `audit --scope workspace` pass
- [ ] Safety invariants hold (`Plan`-only writes in `src/adapters/`, untrusted `.agents/` validation, paths in `src/core/paths.ts`)
- [ ] A test fails without this change
- [ ] Docs and `CHANGELOG.md` are updated if behavior changed
- [ ] For client formats: linked the client's official documentation for the paths or fields used
