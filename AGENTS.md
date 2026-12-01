# Instructions

## Language

Write in Simplified Technical English (ASD-STE100) in chat and files.

- State one idea per sentence.
- Use active voice, simple words and consistent terms.
- Use the imperative for steps.
- Do not use em dashes.

## Layout

- `skills/wrapped/SKILL.md` is the skill. `npx skills add reyzai/wrapped-skill` installs the `skills/wrapped/` folder only.
- `skills/wrapped/scripts/` holds the script that the skill ships.
- `skills/wrapped/words/` holds the word lists that the script reads. `THIRD_PARTY_NOTICES` names their sources and licences.
- `schema/` holds the JSON Schema of the payload. The Reyz Wrapped site reads the same schema.
- `docs/how-it-works.md` holds the rules of each number, the quote scrub and the upload. Change it in the same pull request as the script.
- `README.md` is for the people who install the skill. Keep the rules out of it.
- `assets/` holds the images of the README.
- `test/` holds the tests. `test/fixtures/` holds the fixture history.

## The shipped script

- Import only `node:` modules. The skill installs no dependencies.
- Stream every file that the script reads. Never read a whole history file into memory.

## Data

- Never commit real Claude Code history. Fixtures hold made-up data only.

## Checks

Run `pnpm lint` and `pnpm test` before you push. CI runs both on each push and pull request.
