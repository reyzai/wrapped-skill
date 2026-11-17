# wrapped-skill

The agent skill for Reyz Wrapped. The skill reads your local Claude Code history and makes a profile.

This repository is private until launch.

## Install

```sh
npx skills add reyzai/wrapped-skill
```

## Develop

You need Node.js 26 (LTS) and pnpm.

```sh
pnpm install
pnpm lint
pnpm test
```

`pnpm lint` runs oxlint and `oxfmt --check`. `pnpm test` runs `node --test`.
