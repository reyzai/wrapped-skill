# wrapped-skill

The agent skill for Reyz Wrapped. The skill reads your local Claude Code history and makes a profile.

This repository is private until launch.

## Install

```sh
npx skills add reyzai/wrapped-skill
```

## Build the profile

`skills/wrapped/scripts/build-profile.mjs` reads the Claude Code history and writes one profile payload. It imports only `node:` modules.

```sh
node skills/wrapped/scripts/build-profile.mjs
node skills/wrapped/scripts/build-profile.mjs --output profile.json
```

- The script reads `~/.claude`. Set `CLAUDE_CONFIG_DIR` to read another folder, as Claude Code does.
- The script prints the payload to stdout. `--output <path>` writes it to a file.
- The script reads each file line by line. It skips a line longer than 32 MiB.
- Skill and command names upload as the developer or the agent typed them. A name that does not match the schema pattern never uploads.

### What the numbers count

- Two sources feed the payload. Each group of numbers carries the period of its source.
- `history.jsonl` gives `prompts`, `activeDays`, `promptsByHour` and `commands`. `promptHistoryPeriod` covers them.
- The transcripts give `sessions`, `tokens` and `skills`. `transcriptPeriod` covers them.
- A prompt is a typed line. A slash command with text after it counts as a command and as a prompt. A bare slash command, such as `/clear`, counts as a command only. Bash mode input (`!`) counts as neither.
- A skill use is a Skill tool call or a slash command that starts a skill. A transcript shows a typed skill as a command record followed by a meta record that starts with `Base directory for this skill`.
- A slash command whose name the transcripts show as a skill never counts as a command.

### Schema versions

`schema/profile.schema.json` defines the payload. Its `$id` and the `schemaVersion` field hold the same version.

- Each new field needs a new version in the `$id`, such as `1.1.0`.
- A new field in a minor version is optional, so an older payload stays valid.
- In the new schema, the `schemaVersion` `const` becomes an `enum` of every accepted version.
- A field that changes meaning or goes away needs a new major version.

### How far back the history goes

On the first machine we measured, the history held 2.1 GB and went back 31 days. The oldest prompt was 31 days old, and the oldest transcript record was 30 days old.

Claude Code deletes transcripts in `~/.claude/projects/` after the number of days in its `cleanupPeriodDays` setting. The default is 30. The Claude Code docs do not say if `history.jsonl` has a limit.

### Numbers the history cannot give

- Sessions, tokens and skills from before the cleanup period. Claude Code deleted those transcripts.
- Tokens of a prompt whose transcript is gone. `history.jsonl` holds no token counts.
- The time zone of each prompt. The records hold UTC times only. The script puts each prompt in the current time zone of the machine.
- Time spent. The records hold timestamps, not active time.
- Use on another machine, or in the Claude apps outside Claude Code.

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
