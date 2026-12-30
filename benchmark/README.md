# Benchmarks

**In short:** these tests check how well Onesetup and similar tools (1) leave your existing agent config files alone and (2) pass an unfinished task from one agent to another. They run each tool the way its own documentation says, in throwaway folders, and compare the results side by side.

**Just want the answers?** Read [RESULTS.md](./RESULTS.md) and [EXISTING.md](./EXISTING.md). You only need the rest of this page to rerun the tests or understand how they work.

There are four tests. The first two use small made-up examples, where every result is a yes or a no. The other two use real repositories and real agents.

| Test | What it asks | Results |
| :--- | :--- | :--- |
| Keeping your configuration | Does the tool damage or lose config files you already had? | [RESULTS.md](./RESULTS.md) |
| Handing over a session | How much of an unfinished session reaches the next agent? | [RESULTS.md](./RESULTS.md) |
| Adopting a tool in existing repositories | What happens to real, public repositories' agent setups? | [EXISTING.md](./EXISTING.md) |
| Finishing an interrupted task | Can the next agent actually finish the work? | Not run yet |
## Scenarios

- **Keeping your configuration.** What happens to the files you already have when a sync tool runs? Nine scenarios: hand-written instructions, MCP servers the tool does not know about, comments, a broken file, previews, and undo.
- **Handing over a session.** How much of an unfinished session reaches the next agent? Eleven scenarios: requests, answers, to-do items, changed files, credentials, and the original session.

For a list of features instead, see the [comparison](../docs/comparison.md).

### Run it yourself

From a clone of this repository, after `npm install`. Each scenario runs in new temporary folders, away from your own setup (see [How it works](#how-it-works) for the limits of that).

```bash
npm run benchmark                         # Onesetup only, from this checkout
npm run benchmark -- all --write          # every tool, and save the result as RESULTS.md
npm run benchmark -- onesetup ruler@0.3.47 continues   # pick tools and versions
```

Every tool other than Onesetup is downloaded from npm.

| Name | Package | Configuration | Sessions |
| :--- | :--- | :---: | :---: |
| `onesetup` | this checkout | ✓ | ✓ |
| `ruler` | [@intellectronica/ruler](https://github.com/intellectronica/ruler) | ✓ | |
| `rulesync` | [rulesync](https://github.com/dyoshikawa/rulesync) | ✓ | |
| `ai-rulez` | [ai-rulez](https://github.com/Goldziher/ai-rulez) | ✓ | |
| `agents` | [@agents-dev/cli](https://github.com/amtiYo/agents) | ✓ | |
| `agentsync` | [@dallay/agentsync](https://github.com/dallay/agentsync) | ✓ | |
| `dotagents` | [@sentry/dotagents](https://github.com/getsentry/dotagents) | ✓ | |
| `continues` | [continues](https://github.com/yigitkonur/cli-continues) | | ✓ |

### How it works

Every scenario gets a new temporary repository and home folder. The other tools are installed into a temporary folder without running their install scripts. They run with a new, nearly empty environment, so they get none of your environment variables and cannot find the agents you have installed. This keeps them away from your setup by accident. It is not a security sandbox.

- **Configuration:** the repository has a `CLAUDE.md`, a `.mcp.json`, a `.cursor/mcp.json`, and a `.codex/config.toml` with comments and a setting. Each tool is adopted the way its documentation describes, with default options, for Claude Code, Codex, and Cursor.
- **Sessions:** the repository has a made-up Claude Code session of three requests. Each tool prepares the handoff to Codex without starting it. Everything the tool would give the next agent counts: its note and its prompt.

| Result | Meaning |
| :--- | :--- |
| ✅ | It did what the scenario asks |
| ❌ | It did not |
| ⚠️ | Something in between, with the reason |
| could not be tested | The scenario itself failed to run. This says nothing about the tool |

## Existing repositories

```bash
npm run benchmark:existing -- onesetup ruler@0.3.47 rulesync@58.0.0 rulesync-keep@58.0.0 --write
```

Each tool is adopted in public repositories that already configure both Claude Code and Codex, by following its documentation. Then one MCP server is added, the tool syncs, and everything is undone. `rulesync-keep` is Rulesync with its option `preserveUnownedMcpServers` turned on.

**Which repositories.** The list was made by a rule, not picked by hand: up to 1,000 results of a GitHub code search for `.codex/config.toml` files with MCP servers, leaving out forks, archived repositories, and repositories without their own `CLAUDE.md` and `.mcp.json` or that already use one of these tools. The ones with the most stars are in [repositories.json](./repositories.json), at fixed commits. Only their agent configuration is downloaded, and nothing in it is run.

| Row | Meaning |
| :--- | :--- |
| Original bytes still in place | Lines that are still in the same file. A rule that moved to another file counts as gone here, but not in the next two rows |
| Settings lost or changed | Values in `.mcp.json`, `.cursor/mcp.json`, `.codex/config.toml`, and `.claude/settings.json` |
| Lines of instructions an agent no longer gets | Compares everything Claude Code and Codex load, including imported files |
| Existing servers added to another agent | What these tools are for, but a server can also be missing from an agent on purpose |
| Conflicts reported | Places where a tool found two versions and asked you, instead of choosing one |

The results are from Linux. On Windows, git often checks out links as small text files. There, Onesetup stops before changing a repository whose agent files are links, until links are turned on.

## Interrupted tasks

```bash
node benchmark/recovery.mjs login claude     # once
node benchmark/recovery.mjs login codex      # once
node benchmark/recovery.mjs continues@4.1.1 --casr <path to casr> --runs 3 --write
```

> [!WARNING]
> This starts the real agents and uses your plan or credit. With three runs and four kinds of handoff, that is 48 sessions, plus four recordings.

One agent works on a [task](./tasks) over three messages and is stopped in the middle of the last one. The other agent then continues from that same recording, once for each kind of handoff: none, Onesetup, continues, and the session converted by [casr](https://github.com/Dicklesworthstone/cross_agent_session_resumer). Both directions are tested. The receiving agent always has the same model and permissions.

| Column | Meaning |
| :--- | :--- |
| Time to the correct next action | Until the agent creates one of the files that were still missing |
| Earlier rules kept | Rules from before the interruption, such as "do not change this file", checked in the finished work |
| Finished work rewritten | How much of what the first agent had finished was changed |
| Tests | Acceptance tests that the agent never sees |

The agents use their own folder, `~/.onesetup-benchmark`, so you sign in separately and your own sessions and settings are not read.

## Limits

- The scenarios were chosen by the Onesetup project and mostly test what Onesetup was built for. The other tools support more clients and features, and may offer options that change a result.
- The scenarios use one repository layout, one session, and the default options.
- Existing repositories are tested with instructions and MCP servers only, and for two or three agents. Onesetup also adds its own skill, hooks, and subagent, which is why it creates more files.
- The interrupted tasks are small, and agents do not give the same result twice. Small differences between a few runs mean nothing.
- The steps for each tool were written from its documentation. Check surprising results by hand before relying on them, and please open an issue if a tool is set up unfairly.
- While building these tests we also fixed Onesetup where it did badly, and the results are from after that. Its note used to cut off rules in longer messages, and it failed in 3 of the 12 existing repositories because of links. The other tools did not get that chance.
