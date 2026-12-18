# How Onesetup compares

Several good tools solve part of the same problem, and for many people one of them is the better choice. This page lists what each one documents, checked on 11 December 2026. How they behave on a repository that already has configuration is a separate question, which the [benchmark](../benchmark/README.md) tests.

In short, when adopted in [12 public repositories](../benchmark/EXISTING.md):
- Onesetup changed no existing setting, lost no instructions, and undid everything. It also adds the most files, and moves instructions from `CLAUDE.md` to `AGENTS.md`.
- Ruler changed no existing setting either, and leaves files closest to how they were. It stopped halfway in two repositories that use links, and its undo deleted one `AGENTS.md`.
- Rulesync worked in all 12, but replaced some servers that were set up differently for Codex. It has no undo.

How well agents finish real interrupted tasks has not been measured yet.

## Which one to pick

| You want to | Look at |
| :--- | :--- |
| Continue a session in another agent **and** give it the same setup | Onesetup |
| Pick up sessions from the most agents | [continues](https://github.com/yigitkonur/cli-continues), or [casr](https://github.com/Dicklesworthstone/cross_agent_session_resumer) for a native session in the other agent |
| Support as many agents as possible, with the widest range of settings | [rulesync](https://github.com/dyoshikawa/rulesync) or [ai-rulez](https://github.com/Goldziher/ai-rulez) |
| Share rules within a team, with little to learn | [ruler](https://github.com/intellectronica/ruler) |
| Install skills, plugins, and subagents from other repositories | [dotagents](https://github.com/getsentry/dotagents) |
| Use links instead of copies | [agentsync](https://github.com/dallay/agentsync) |
| Switch API providers, and track usage, in a desktop app | [CC Switch](https://github.com/farion1231/cc-switch) |
| Only install skills, or only MCP servers | [skills](https://github.com/vercel-labs/skills), or [add-mcp](https://github.com/neon-solutions/add-mcp) |

## Continuing work in another agent

| | Onesetup | continues | casr |
| :--- | :--- | :--- | :--- |
| Reads sessions from | Claude Code, Codex, Copilot CLI, Gemini CLI, Cursor | 16 agents | 17 agents |
| Continues in | 8 agents | 16 agents | 16 agents |
| What the next agent gets | A short note | A longer document with recent messages and tool activity. The length can be set | The converted session itself |
| Pick any earlier session | ✓ | ✓ | ✓ |
| Edit the handoff and see the setup changes before launch | ✓ (desktop app) | — | — |
| Updates by itself while you work | ✓ (Claude Code, Codex) | — | — |
| Removes known credential formats | ✓ | — | — |
| Also syncs the next agent's setup | ✓ | — | — |

CC Switch shows and searches earlier sessions, and resumes them in the same agent.

## Keeping one setup for every agent

| | Onesetup | [ruler](https://github.com/intellectronica/ruler) | [rulesync](https://github.com/dyoshikawa/rulesync) | [ai-rulez](https://github.com/Goldziher/ai-rulez) | [agents](https://github.com/amtiYo/agents) | [agentsync](https://github.com/dallay/agentsync) | [dotagents](https://github.com/getsentry/dotagents) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Supported agents | 12 | 30+ | 50+ | 52 | 18 | 30+, MCP for 10 | 10 |
| Instructions | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| Skills | ✓ | ✓ (experimental) | ✓ | ✓ | ✓ | ✓ | ✓ |
| MCP servers | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Hooks | ✓ | — | ✓ | ✓ | — | — | ✓ |
| Subagents | ✓ | ✓ (opt-in) | ✓ | ✓ | — | — | ✓ |
| Slash commands | ✓ | — | ✓ | ✓ | — | ✓ | — |
| Permissions | ✓ | — | ✓ | ✓ | — | — | — |
| Personal setup for all repositories | ✓ | — | ✓ | ✓ | ✓ | Claude Desktop only | ✓ |
| Imports what you already have | ✓ | — | ✓ | ✓ | MCP servers | ✓ (wizard) | Skills |
| Preview | ✓ | ✓ | ✓ | ✓ | ✓ (which files) | ✓ | — |
| Check for CI | ✓ | — | ✓ | ✓ | ✓ | ✓ | ✓ (`doctor`) |
| Undo | ✓ | ✓ | — | Removes its files | Removes its files | ✓ | — |
| Looks for risks and leaked keys | ✓ | — | — | ✓ | Leaked keys | ✓ | — |
| Skills or rules from other repositories | Skills only | — | ✓ | ✓ | — | ✓ | ✓ |
| Desktop app | Experimental | — | — | — | — | — | — |
| Install from npm | Not yet | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

"—" means that we did not find it in the tool's documentation or command help.

CC Switch is a desktop app that also syncs skills and MCP servers to more than ten agents. It keeps a separate set of instructions for each one.

## Where Onesetup is behind

- It supports far fewer agents, and picks up sessions from only five of them.
- A handoff note only has short excerpts of the first request and the last few. The middle of a long session is left out. continues and casr pass on more of the conversation.
- It is new, has few users, and is not on npm yet. The others have had more time to find problems.

## How the tools were chosen

We included tools that sync both instructions or skills and MCP servers, or that move sessions between agents, and that had at least 100 stars on GitHub or 10,000 npm downloads a month. Tools that cover one part are named at the top. [ai-rules](https://github.com/block/ai-rules) also qualifies, but is not compared here yet.

These projects change quickly. If something is wrong or out of date, please open an issue or a pull request.
