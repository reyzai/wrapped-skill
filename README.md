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
- `schema/profile.schema.json` defines the payload. Its `$id` and the `schemaVersion` field hold the same version.
- The script reads each file line by line. It skips a line longer than 32 MiB.

### How far back the history goes

On the first machine we measured, the history held 2.1 GB and went back 31 days. The oldest prompt was 31 days old, and the oldest transcript record was 30 days old.

Claude Code deletes transcripts in `~/.claude/projects/` after the number of days in its `cleanupPeriodDays` setting. The default is 30. The Claude Code docs do not say if `history.jsonl` has a limit.

### Numbers the history cannot give

- Sessions, tokens and skills from before the cleanup period. Claude Code deleted those transcripts.
- Tokens of a prompt whose transcript is gone. `history.jsonl` holds no token counts.
- The time zone of each prompt. The records hold UTC times only. The script puts each prompt in the current time zone of the machine.
- Time spent. The records hold timestamps, not active time.
- Use on another machine, or in the Claude apps outside Claude Code.

## Develop

You need Node.js 26 (LTS) and pnpm.

```sh
pnpm install
pnpm lint
pnpm test
```

`pnpm lint` runs oxlint and `oxfmt --check`. `pnpm test` runs `node --test`.
