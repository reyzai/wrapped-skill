# Contributing to Reyz Wrapped

Bug reports and pull requests are welcome.

## Report a problem

- **A bug or a wrong number:** open an [issue](https://github.com/reyzai/wrapped-skill/issues/new/choose).
- **A security problem:** do not open an issue. Read [SECURITY.md](SECURITY.md).
- **A story to delete or report:** email the story link to [privacy@reyz.ai](mailto:privacy@reyz.ai). The [privacy notice](https://wrapped.reyz.ai/privacy) gives the rules.

Never paste your history, your prompts, the profile JSON or `uploads.json` in an issue. They can hold private data and the upload token of your story.

## Development setup

You need Node.js 26 (LTS) and pnpm. CI runs the tests on Node.js 20, 22, 24 and 26, because the skill runs on Node.js 20 or newer.

```sh
git clone https://github.com/reyzai/wrapped-skill.git && cd wrapped-skill
pnpm install
pnpm lint
pnpm test
```

`pnpm lint` runs oxlint and `oxfmt --check`. `pnpm test` runs `node --test` on the `*.test.js` files in `test/`. The shell expands the pattern, because `node --test` reads a glob only from Node.js 21 on, and CI also tests Node.js 20. `test/harness.js` holds the setup that the test files share, so it runs as no test file.

## Rules

[AGENTS.md](AGENTS.md) holds the rules. These are the main ones:

- Write in Simplified Technical English (ASD-STE100). State one idea per sentence. Do not use em dashes.
- The shipped script imports only `node:` modules. The skill installs no dependencies.
- The script streams every file that it reads. It never reads a whole history file into memory.
- Fixtures hold made-up data only. Never commit real history.
- A new field of the profile needs a new schema version. [Schema versions](docs/how-it-works.md#schema-versions) gives the rules.
- [docs/how-it-works.md](docs/how-it-works.md) holds the rules of each number. Change it in the same pull request as the script.

## Pull requests

- Keep a pull request to one change. Say in its description what it changes and why.
- We squash-merge, so the title of the pull request becomes the commit message on `main`. Write it as a [Conventional Commit](https://www.conventionalcommits.org), such as `fix(wrapped): count no bare exit or quit as a prompt`.
- CI runs `pnpm lint`, and `pnpm test` on Node.js 20, 22, 24 and 26.

## Releases

1. Tag the release on `main` as `vX.Y.Z`, and publish it on the [Releases](https://github.com/reyzai/wrapped-skill/releases) page.
2. Open a pull request that sets the pinned tag in the install example of `README.md` to the new tag.

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
