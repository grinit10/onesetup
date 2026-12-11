# Adopting a sync tool in existing repositories

Run on 2026-12-11 with Node.js v24.24.0 on linux. The [repositories](./repositories.json) are public, at fixed commits. See [how it works and its limits](./README.md).

| Total for 12 repositories | onesetup (this checkout) | ruler 0.3.46 | rulesync 46.0.0 | rulesync 46.0.0 with `preserveUnownedMcpServers` |
| :--- | ---: | ---: | ---: | ---: |
| Adopted and synced without an error | 12 of 12 | 10 of 12 | 12 of 12 | 12 of 12 |
| Stopped halfway, with files already changed | 0 | 2 | 0 | 0 |
| Steps to adopt | 1 | 3 | 2 | 3 |
| Original bytes still in place | 99% | 99.9% | 99.9% | 99.9% |
| Settings lost or changed | 0 | 0 | 7 | 5 |
| Lines of instructions an agent no longer gets | 0 | 0 | 0 | 0 |
| Existing servers added to another agent | 4 | 0 | 4 | 4 |
| Conflicts reported | 8 | 0 | 0 | 0 |
| New files outside its own folder, also through links | 153 | 80 | 6 | 6 |
| Existing files identical after undo | 12 of 12 | 9 of 10 | no command | no command |

## onesetup (this checkout)

1. Run `onesetup init`

| Repository | Bytes in place | Settings lost or changed | Instruction lines lost | Servers added | Conflicts | Undo restores |
| :--- | ---: | :--- | ---: | :--- | ---: | :--- |
| hexlet-codebattle/codebattle | 60.1% | 0 | 0 | claude: postgres<br>codex: tidewave | 0 | everything |
| jordanhubbard/nanolang | 86.7% | 0 | 0 | 0 | 0 | everything |
| iusztinpaul/designing-real-world-ai-agents-workshop | 99.9% | 0 | 0 | 0 | 0 | everything |
| SepineTam/mcp-for-stata | 88.1% | 0 | 0 | codex: mineru<br>codex: codex-mcp | 0 | everything |
| divinevideo/divine-mobile | 99.9% | 0 | 0 | 0 | 7 | everything |
| zigflow/zigflow | 95.9% | 0 | 0 | 0 | 0 | everything |
| rust-dd/stochastic-rs | 97.2% | 0 | 0 | 0 | 0 | everything |
| brandtnewlabs/react-native-livechart | 89.7% | 0 | 0 | 0 | 0 | everything |
| AgentEvalHQ/AgentEval | 86.5% | 0 | 0 | 0 | 0 | everything |
| serpro69/agentstakk | 100% | 0 | 0 | 0 | 1 | everything |
| gdarko/laravel-vue-starter | 98.7% | 0 | 0 | 0 | 0 | everything |
| webflow/webflow-skills | 100% | 0 | 0 | 0 | 0 | everything |

## ruler 0.3.46

1. Run `ruler init`
2. Copy the instructions to `.ruler/AGENTS.md` by hand
3. Choose the agents in `.ruler/ruler.toml`

| Repository | Bytes in place | Settings lost or changed | Instruction lines lost | Servers added | Conflicts | Undo restores |
| :--- | ---: | :--- | ---: | :--- | ---: | :--- |
| hexlet-codebattle/codebattle | 100% | 0 | 0 | 0 | 0 | everything |
| jordanhubbard/nanolang | 99.7% | 0 | 0 | 0 | 0 | everything |
| iusztinpaul/designing-real-world-ai-agents-workshop | Stopped, after changing .cursor/mcp.json, .mcp.json, AGENTS.md, CLAUDE.md. sync: [ruler] Applying rules for Claude Code... [ruler] Applying rules for OpenAI Codex CLI... [ruler] Refusing to write generated file outside project: ~/repo/AGENTS.md | | | | | |
| SepineTam/mcp-for-stata | 100% | 0 | 0 | 0 | 0 | everything |
| divinevideo/divine-mobile | 99.9% | 0 | 0 | 0 | 0 | everything |
| zigflow/zigflow | 99.6% | 0 | 0 | 0 | 0 | everything |
| rust-dd/stochastic-rs | 99.9% | 0 | 0 | 0 | 0 | everything |
| brandtnewlabs/react-native-livechart | 99.9% | 0 | 0 | 0 | 0 | everything |
| AgentEvalHQ/AgentEval | 99.6% | 0 | 0 | 0 | 0 | everything |
| serpro69/agentstakk | 99.5% | 0 | 0 | 0 | 0 | everything |
| gdarko/laravel-vue-starter | 99.8% | 0 | 0 | 0 | 0 | not AGENTS.md (deleted) |
| webflow/webflow-skills | Stopped, after changing .mcp.json, AGENTS.md, CLAUDE.md. sync: [ruler] Applying rules for Claude Code... [ruler] Applying rules for OpenAI Codex CLI... [ruler] Refusing to write generated file outside project: ~/repo/AGENTS.md | | | | | |

## rulesync 46.0.0

1. Run `rulesync import --targets claudecode --features rules,mcp`
2. Run `rulesync import --targets codexcli --features rules`

| Repository | Bytes in place | Settings lost or changed | Instruction lines lost | Servers added | Conflicts | Undo restores |
| :--- | ---: | :--- | ---: | :--- | ---: | :--- |
| hexlet-codebattle/codebattle | 98% | `.codex/config.toml: mcp_servers > postgres > command`<br>`.codex/config.toml: mcp_servers > postgres > args` | 0 | codex: tidewave | 0 | no command |
| jordanhubbard/nanolang | 99.7% | 0 | 0 | 0 | 0 | no command |
| iusztinpaul/designing-real-world-ai-agents-workshop | 99.9% | 0 | 0 | 0 | 0 | no command |
| SepineTam/mcp-for-stata | 99.7% | `.codex/config.toml: mcp_servers > context7 > url` | 0 | codex: github<br>codex: mineru<br>codex: codex-mcp | 0 | no command |
| divinevideo/divine-mobile | 99.9% | 0 | 0 | 0 | 0 | no command |
| zigflow/zigflow | 99.6% | 0 | 0 | 0 | 0 | no command |
| rust-dd/stochastic-rs | 99.9% | 0 | 0 | 0 | 0 | no command |
| brandtnewlabs/react-native-livechart | 99.9% | 0 | 0 | 0 | 0 | no command |
| AgentEvalHQ/AgentEval | 100% | 0 | 0 | 0 | 0 | no command |
| serpro69/agentstakk | 99.4% | `.codex/config.toml: mcp_servers > capy > command`<br>`.codex/config.toml: mcp_servers > capy > args`<br>`.codex/config.toml: mcp_servers > capy > env_vars` | 0 | 0 | 0 | no command |
| gdarko/laravel-vue-starter | 99.8% | `.codex/config.toml: mcp_servers > laravel-boost > cwd` | 0 | 0 | 0 | no command |
| webflow/webflow-skills | 100% | 0 | 0 | 0 | 0 | no command |

## rulesync 46.0.0 with `preserveUnownedMcpServers`

1. Run `rulesync import --targets claudecode --features rules,mcp`
2. Run `rulesync import --targets codexcli --features rules`
3. Turn on `preserveUnownedMcpServers` in `rulesync.jsonc`

| Repository | Bytes in place | Settings lost or changed | Instruction lines lost | Servers added | Conflicts | Undo restores |
| :--- | ---: | :--- | ---: | :--- | ---: | :--- |
| hexlet-codebattle/codebattle | 98.5% | 0 | 0 | codex: tidewave | 0 | no command |
| jordanhubbard/nanolang | 99.7% | 0 | 0 | 0 | 0 | no command |
| iusztinpaul/designing-real-world-ai-agents-workshop | 99.9% | 0 | 0 | 0 | 0 | no command |
| SepineTam/mcp-for-stata | 99.7% | `.codex/config.toml: mcp_servers > context7 > url` | 0 | codex: github<br>codex: mineru<br>codex: codex-mcp | 0 | no command |
| divinevideo/divine-mobile | 99.9% | 0 | 0 | 0 | 0 | no command |
| zigflow/zigflow | 99.6% | 0 | 0 | 0 | 0 | no command |
| rust-dd/stochastic-rs | 99.9% | 0 | 0 | 0 | 0 | no command |
| brandtnewlabs/react-native-livechart | 99.9% | 0 | 0 | 0 | 0 | no command |
| AgentEvalHQ/AgentEval | 100% | 0 | 0 | 0 | 0 | no command |
| serpro69/agentstakk | 99.4% | `.codex/config.toml: mcp_servers > capy > command`<br>`.codex/config.toml: mcp_servers > capy > args`<br>`.codex/config.toml: mcp_servers > capy > env_vars` | 0 | 0 | 0 | no command |
| gdarko/laravel-vue-starter | 99.8% | `.codex/config.toml: mcp_servers > laravel-boost > cwd` | 0 | 0 | 0 | no command |
| webflow/webflow-skills | 100% | 0 | 0 | 0 | 0 | no command |
