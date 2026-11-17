# wrapped-skill

The agent skill for Reyz Wrapped. The skill reads your local Claude Code and Codex CLI history and makes a profile.

This repository is private until launch.

## Install

```sh
npx skills add reyzai/wrapped-skill
```

## Build the profile

`skills/wrapped/scripts/build-profile.mjs` reads the Claude Code and Codex CLI history and writes one profile payload. It imports only `node:` modules.

```sh
node skills/wrapped/scripts/build-profile.mjs
node skills/wrapped/scripts/build-profile.mjs --output profile.json
```

- The script reads `~/.claude`. Set `CLAUDE_CONFIG_DIR` to read another folder, as Claude Code does.
- The script reads `~/.codex/history.jsonl` and `~/.codex/sessions/`. Set `CODEX_HOME` to read another folder, as Codex CLI does. It reads no other file in that folder.
- The script prints the payload to stdout. `--output <path>` writes it to a file.
- On a machine with no Claude Code and no Codex CLI history, the script prints an error, exits with code 1 and writes no payload.
- The script reads each file line by line. It skips a line longer than 32 MiB.
- The script holds one entry for each active day and at most 1000 names for each name list. For a Claude Code project, it holds the paths of its transcripts. For a Claude Code session, it holds one entry for each assistant message and skill call. It walks the Codex CLI session folders one folder at a time, so it never holds the paths of the whole history.
- Skill and command names upload as the developer or the agent typed them. A name that does not match the schema pattern never uploads.
- A model name uploads only when it starts with the prefix of a known vendor: `claude-` (Anthropic), or `gpt-`, `chatgpt-`, `codex-` or `o` and a digit, such as `o3` (OpenAI). Every other name, such as a custom deployment, counts under the one name `other`. The schema holds the same rule.

### What the numbers count

Each agent has its own block in the payload: `claudeCode` and `codex`. The block is the mark of the agent, so each model, skill and command name belongs to the agent of its block.

- A block is in the payload when its agent has at least one record. The schema needs at least one block.
- The top-level `activeDays` counts the local days with a prompt to any agent. A day with prompts to both agents counts once.

#### Claude Code

- Two sources feed the block. Each group of numbers carries the period of its source.
- `history.jsonl` gives `prompts`, `activeDays`, `promptsByHour` and `commands`. `promptHistoryPeriod` covers them.
- The transcripts give `sessions`, `tokens` and `skills`. `transcriptPeriod` covers them.
- A prompt is a typed line. A slash command with text after it counts as a command and as a prompt. A bare slash command, such as `/clear`, counts as a command only. Bash mode input (`!`) counts as neither.
- A skill use is a Skill tool call or a slash command that starts a skill. A transcript shows a typed skill as a command record followed by a meta record that starts with `Base directory for this skill`.
- A slash command whose name the transcripts show as a skill never counts as a command.
- A model use is one assistant message. The ranking holds the `model` of each message, counted once.

#### Codex CLI

The Codex numbers have the Claude Code definitions. Only the records differ.

- `history.jsonl` gives `prompts`, `activeDays` and `promptsByHour`. `promptHistoryPeriod` covers them. Each record holds `text` and `ts`, in seconds. The rules for a prompt are the Claude Code rules.
- The session files, `sessions/YYYY/MM/DD/rollout-*.jsonl`, give `sessions`, `tokens` and `models`. `transcriptPeriod` covers them.
- A session is a root thread with at least one model response of its own. A subagent thread, such as a spawned agent or a guardian review, has its own file. So has an internal thread, such as a memory consolidation. Its first `session_meta` record names a `subagent` or an `internal` source. Its tokens and models count, but it is no session of its own.
- Sessions from the terminal, from the IDE extension and from `codex exec` all count. They share the `sessions/` folder.
- A model response is a `token_count` record whose running total of the thread grew. Codex CLI sometimes writes the same total twice. The model of a response is the `model` of the last `turn_context` record before it.
- The tokens of a thread are its last running total, `total_token_usage`, minus the total it started from. A new thread starts from zero.
- A fork starts from the last total of its parent. Codex CLI copies the records of the parent into the fork file first, and a `thread_settings_applied` record with the fork's own thread id ends the copy. The script counts only the token counts after that record. The start is `total_token_usage` minus `last_token_usage` of the fork's first own response. A fork that the developer makes, with `/fork` or by going back in the conversation, gets its own session id, so it is a session of its own. A fork from an older Codex CLI has no such end record, so the script counts its whole file.
- On a context overflow, Codex CLI writes a context fill: a `token_count` record with the size of the context window as its total, and no input and no output. The running total then starts again from that record. The script skips the fill, keeps the tokens before it, and adds the tokens after it.
- OpenAI counts the cache reads and the cache writes in `input_tokens`. The script maps `cached_input_tokens` to `cacheReadInput`, `cache_write_input_tokens` to `cacheCreationInput`, and the rest of `input_tokens` to `input`. `output` is `output_tokens`, with the reasoning tokens in it, as Claude Code counts its thinking tokens.

### Schema versions

`schema/profile.schema.json` defines the payload. Its `$id` and the `schemaVersion` field hold the same version.

- Each new field needs a new version in the `$id`, such as `1.1.0`.
- A new field in a minor version is optional, so an older payload stays valid.
- Until launch, our own site is the only reader. So a field that becomes optional, such as `claudeCode` in `1.2.0`, is a minor version. After launch, it needs a new major version.
- In the new schema, the `schemaVersion` `const` becomes an `enum` of every accepted version.
- A field that changes meaning or goes away needs a new major version.

### How far back the history goes

On the first machine we measured, the history held 2.1 GB and went back 31 days. The oldest prompt was 31 days old, and the oldest transcript record was 30 days old.

Claude Code deletes transcripts in `~/.claude/projects/` after the number of days in its `cleanupPeriodDays` setting. The default is 30. The Claude Code docs do not say if `history.jsonl` has a limit.

On the same machine, the Codex CLI history held 91 MB of session files and went back 24 days, to the first use of Codex CLI there. The oldest prompt and the oldest session file had the same day. We did not confirm if Codex CLI deletes old session files.

### Numbers the history cannot give

#### Claude Code

- Sessions, tokens and skills from before the cleanup period. Claude Code deleted those transcripts.
- Tokens of a prompt whose transcript is gone. `history.jsonl` holds no token counts.
- The time zone of each prompt. The records hold UTC times only. The script puts each prompt in the current time zone of the machine.
- Time spent. The records hold timestamps, not active time.
- Use on another machine, or in the Claude apps outside Claude Code.

#### Codex CLI

- Commands. Codex CLI keeps typed slash commands in memory only, so `history.jsonl` holds none. The Codex block has no `commands`.
- Skills. The session files mark no skill use that the model starts. An explicit `$skill` mention injects the skill text, but no real history has shown that record yet. The Codex block has no `skills`.
- Cache writes on a ChatGPT sign-in. Codex CLI writes `cache_write_input_tokens`, but the server reports it as 0 for ChatGPT accounts. Older versions of Codex CLI do not write the field at all. The script then reports 0 cache writes.
- Prompts of `codex exec`. A non-interactive run writes no `history.jsonl` record. Its session still counts.
- Archived sessions. Codex CLI moves an archived session to `archived_sessions/`, and the script does not read that folder.
- Exact tokens of each response. Newer versions of Codex CLI also write a `token_usage_record` for each response. On the first machine we measured, the sum of those records was at most 1.3 % more than the last running total of a thread. The script reads only the running total, because each version of Codex CLI writes it.

## Upload the profile

The skill asks for consent first. After a yes, it runs the script in upload mode:

```sh
node skills/wrapped/scripts/build-profile.mjs --upload
```

- The script adds the global git user name (`git config --global user.name`) to the payload as `ownerName`. A machine with no name uploads none.
- The first upload sends `POST /api/profiles`. The site answers a slug and an upload token.
- The script saves the slug and the token in `reyz-wrapped/uploads.json` in the user config folder: `$XDG_CONFIG_HOME` or `~/.config`, and `%APPDATA%` on Windows. Only the owner can read the file.
- A later upload sends `PUT /api/profiles/<slug>` with the saved token, so the same link updates. When the site no longer holds the profile, the script makes a new one.
- The script prints the story link, `https://wrapped.reyz.ai/s/<slug>`, and the owner name. It never prints the upload token, so the token stays out of the agent transcript.
- Set `REYZ_WRAPPED_ORIGIN` to upload to another site, such as staging. The file keeps one profile for each origin.

## Develop

You need Node.js 26 (LTS) and pnpm.

```sh
pnpm install
pnpm lint
pnpm test
```

`pnpm lint` runs oxlint and `oxfmt --check`. `pnpm test` runs `node --test`.
