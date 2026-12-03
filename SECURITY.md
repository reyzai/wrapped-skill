# Security policy

The Reyz Wrapped skill reads your local coding agent history and uploads a profile to wrapped.reyz.ai. A problem on that path is worth a report.

## Report a vulnerability

Do not open a public issue. Report it privately through [GitHub's private vulnerability reporting](https://github.com/reyzai/wrapped-skill/security/advisories/new). Only the maintainers see the report.

Include what you found, how to reproduce it, and the release or the commit of the skill. We answer in the advisory.

[docs/how-it-works.md](docs/how-it-works.md) lists the known gaps of the quote scrub, the file names and the shell commands. A bypass outside those gaps is in scope.

## Supported versions

Only the latest version of the skill gets fixes. Run `npx skills update wrapped` to install it.

## What the skill touches

- **It reads** the history folders and the export files that the [README](README.md#what-it-reads) lists. It reads no other file there.
- **It writes** `sample.json` and `uploads.json` in the `reyz-wrapped` folder of your user config folder. On macOS and Linux, each file has mode 0600 and the folder has mode 0700.
- **It runs** `git config --global --includes user.name` to read your git user name.
- **It connects** to wrapped.reyz.ai over HTTPS, or to the site in `REYZ_WRAPPED_ORIGIN`. The upload follows no redirect.
- **It unzips** each chat export that you give into a new temporary folder, just before the run that reads it. The agent deletes that folder after the last run, and also at any stop before that run.
- **It keeps** the upload token of your story in `uploads.json`. The script never prints the token.
