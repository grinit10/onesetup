---
name: add-client-adapter
description: Step-by-step workflow for adding or updating a supported AI coding client adapter in Onesetup.
---

# Adding or Updating a Client Adapter

Follow these steps whenever adding a new AI coding client or updating an existing client's config format in Onesetup:

1. **Gather official documentation:** Confirm the client's official docs for global and workspace config paths, rules format, skills directory, MCP server schema, hooks, and subagents.
2. **Register types & paths:**
   - Add the new `ClientId` and path shape in `src/types.ts`.
   - Implement global & workspace path resolution across `win32`, `darwin`, and `linux` in `src/core/paths.ts` (use `envDir` for any env-var overrides so test isolation holds).
3. **Add detection & MCP dialect:**
   - Add installation markers in `src/core/detect.ts`.
   - Add the client's MCP formatting rules to `DIALECTS` in `src/core/mcp.ts`.
4. **Implement the adapter:**
   - Create `src/adapters/<client>.ts` using `ctx.io` and helpers from `src/adapters/_helpers.ts` (never raw `fs` writes).
   - Register it in `ALL_ADAPTERS` in `src/adapters/index.ts`.
5. **Add tests & documentation:**
   - Extend `test/integration/lossless.test.ts` and `test/integration/client-sync-paths.test.ts`.
   - Update `README.md`, `docs/clients.md`, and `CHANGELOG.md`.
6. **Verify:**
   - Run `npm run typecheck`, `npm run lint`, `npm run build`, and `npm test`.
