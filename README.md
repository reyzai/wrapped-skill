<div align="center">

# Reyz Wrapped

*Turn your Claude and Codex history into a story that you can share.*

[![CI](https://img.shields.io/github/actions/workflow/status/reyzai/wrapped-skill/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/reyzai/wrapped-skill/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/reyzai/wrapped-skill?style=flat-square)](https://github.com/reyzai/wrapped-skill/releases)
![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-555?style=flat-square&logo=nodedotjs)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)

[Get your Wrapped](#get-your-wrapped) • [What it reads](#what-it-reads) • [What it uploads](#what-it-uploads) • [Delete your story](#delete-your-story) • [FAQ](#faq)

</div>

<p align="center"><a href="https://wrapped.reyz.ai"><img src="assets/sample-story.png" width="720" alt="Three scenes of a sample Reyz Wrapped story"></a></p>

Reyz Wrapped is an agent skill. Your agent runs it on your machine. The skill reads your local Claude and Codex history and counts what you did. Then it shares the result as a story at [wrapped.reyz.ai](https://wrapped.reyz.ai). The story shows your numbers, your most used tools and models, a persona, and your ranks against other stories.

> [!NOTE]
> The skill asks for your consent before it reads or uploads anything. It shows you the full list of what it reads and uploads. It goes on only after a clear yes.

## Get your Wrapped

Install the skill in a terminal:

```sh
npx skills add reyzai/wrapped-skill -g
```

The [skills CLI](https://github.com/vercel-labs/skills) installs it for Claude Code, Codex and the other agents that you pick. With `-g`, it goes to your home folder, so every project and the desktop apps find it: the Code tab of Claude Desktop and the Codex app. Without `-g`, only the current folder has it.

To pin a release, add its tag:

```sh
npx skills add reyzai/wrapped-skill@v1.4.2 --skill wrapped -g
```

Then ask your agent for your Wrapped, in the terminal or in the desktop app. You can also start the skill by its name: `/wrapped` in Claude Code, `$wrapped` in Codex.

1. **Consent.** The agent shows what the skill reads and uploads, and waits for your answer.
2. **Chat exports.** The agent asks for the zip file of a claude.ai or ChatGPT data export. This step is optional. An export can take a long time to come, so you can go on without it and run the skill again later.
3. **Quotes.** The script lists your repeated prompts and every prompt you typed once as candidate quotes, in pages, and masks them. Subagents of your agent read every page and return only numbers, so the agent that uploads never reads a prompt. They group the prompts that mean the same, such as `ok` and `okay`, and pick at most 5 repeated prompts and at most 5 prompts where you sound frustrated. They skip each one with code, a name or anything private. Only the picked quotes upload.
4. **Upload.** The script counts your history and uploads the profile. Just before this run, the agent unzips each chat export into a temporary folder. It deletes that folder after the last run, or at any stop before it.
5. **Story.** The agent shows the link to your story. Run the skill again later to update the story at the same link.

### Requirements

- Node.js 22.20 or newer for `npx skills add`. The skills CLI needs it.
- Node.js 20 or newer to run the skill. Node.js 22.15 or newer, but not 23.0 to 23.7, also reads the compressed Codex session files. Another version skips them.
- Claude or Codex history on the machine. With no history from either one, the script uploads nothing. A chat export alone makes no story.
- macOS, Linux or Windows. Claude Desktop has no Linux build, so the Cowork history comes from macOS and Windows only.

## What it reads

| Source | Files |
| --- | --- |
| Claude Code, in the CLI and in the Code tab of Claude Desktop | `~/.claude/history.jsonl` and `~/.claude/projects/` |
| Cowork in Claude Desktop | `~/Library/Application Support/Claude/local-agent-mode-sessions/` on macOS, `%APPDATA%\Claude\local-agent-mode-sessions\` on Windows |
| Codex, in the CLI, the IDE extension and the Codex app | `~/.codex/history.jsonl`, `~/.codex/sessions/` and `~/.codex/archived_sessions/` |
| A claude.ai or ChatGPT data export, only when you give one | `conversations.json`, or its numbered parts such as `conversations-000.json` |
| git | Your global user name, `git config --global --includes user.name` |

The script reads no other file of these folders or of the export. To get a data export, ask for it in the app. It comes by email. claude.ai can send a list of download links: download only the `conversations` files, while you are signed in.

- claude.ai: **Settings > Privacy > Export data**.
- ChatGPT: **Settings > Data controls > Export data**.

## What it uploads

- Your global git user name, or a name that you type when git has none. The story shows it.
- Counts for each agent, such as sessions, prompts, active days, prompts by hour and weekday, tokens and active hours.
- For each agent, the first and the last day of its history.
- Prompt counts for each chat export, with its first and last day, and an estimate of its reply tokens.
- For a claude.ai export, the ten most used names that you typed as a slash command, such as `/grilling`, with their counts.
- The number of days with a prompt to any agent or chat app.
- Over all agents, the ten shell commands you typed most after a `!`, and the ten most used edited file names and models, with their counts. A shell command that the agent ran on its own does not count.
- Over all agents, the ten most used skills, slash commands, MCP tools, MCP servers and words, with their counts. Any word that the agent does not mark as a filler word can upload, also a name.
- Over all agents, counts of repeated prompts, and of prompts with a word that the agent marks as "please", "thanks" or a swear word.
- For each agent, counts of stops, denied approvals, "You're absolutely right" and apologies, and the day with the most stops.
- At most ten quotes of your own Claude or Codex prompts, each one line long.

[wrapped.reyz.ai/how-it-works](https://wrapped.reyz.ai/how-it-works) is the full list, with each limit. The end of [`SKILL.md`](skills/wrapped/SKILL.md#what-the-skill-reads-and-uploads) holds the same list.

### What stays on your machine

- Your history files. The script reads them on your machine.
- Your prompt text, code, file paths and project names. Only the quotes, the top words, the file names and the names of your skills, commands, MCP tools and models are exceptions.
- The text of your chat exports. Only their counts and the slash command names of a claude.ai export upload.
- The upload token of your story. The script saves it in `reyz-wrapped/uploads.json` in your config folder, and never prints it.

The script masks emails, paths, URLs, IP addresses and long numbers in each quote. It drops a prompt with a key shape, a password word, code or a paste. It keeps only a quote of at most 200 characters made of plain words, so a prompt with a digit, a symbol or a word that mixes capitals drops. Thus a key, a token or a random password does not reach the agent. A secret of plain words only, such as a passphrase, can still pass, so the agent skips a quote that looks like a secret. A shell command counts only when it is a well-known public tool, and it uploads with no argument. A file name uploads with no folder, and a name that looks like a secret file, such as `.env`, never uploads. A skill, command, model or MCP name that looks like a key, an IP address or a host never uploads. A top word that is a password word or looks like a key never uploads.

Anyone with the link of your story can see it. No page lists the stories, and the site asks search engines not to index them.

### See the numbers before you upload

Run the script from a clone of this repository with no flag. It prints the profile as JSON and uploads nothing. The quotes and the owner name join the profile only at upload.

```sh
node skills/wrapped/scripts/build-profile.mjs
```

| Flag | What it does |
| --- | --- |
| *(none)* | Prints the profile as JSON. Uploads nothing. |
| `--output <path>` | Writes the profile to a file. |
| `--sample` | Saves the numbered candidate quotes for the pick. Prints the most used words and the numbers on each page of candidate quotes. |
| `--sample --page 1` | Prints a page of the saved candidate quotes. It reads no history. |
| `--upload` | Builds the profile and uploads it. |
| `--group 1,4,9` | With `--upload`: candidate quotes that mean the same. The script adds up their uses. Give one flag for each group. |
| `--pick 2,5,11` | With `--upload`: the candidate quotes to upload, at most 5 repeated and 5 frustrated. |
| `--claude-chat-export <folder>` | Adds the prompts of an unzipped claude.ai export. |
| `--chatgpt-export <folder>` | Adds the prompts of an unzipped ChatGPT export. |

| Variable | What it does |
| --- | --- |
| `CLAUDE_CONFIG_DIR` | Reads the Claude Code history from another folder, as Claude Code does. |
| `CODEX_HOME` | Reads the Codex history from another folder, as Codex does. |
| `REYZ_WRAPPED_ORIGIN` | Uploads to another site, such as a staging site. It must use HTTPS, except on a local host such as `localhost`. |

## Delete your story

- Email the link of your story to [privacy@reyz.ai](mailto:privacy@reyz.ai). We delete the story and its numbers within 30 days.
- After a deletion, our backups keep the story for up to 30 more days.
- With no request, we delete a story 12 months after its last upload.
- After a deletion, the next run of the skill shares a new story at a new link.

The [privacy notice](https://wrapped.reyz.ai/privacy) gives the full rules.

## Uninstall

Remove the skill:

```sh
npx skills remove wrapped -g
```

Leave out `-g` when you installed it without `-g`. Then delete the `reyz-wrapped` folder in your config folder:

- macOS and Linux: `~/.config/reyz-wrapped`, or `$XDG_CONFIG_HOME/reyz-wrapped` when you set that variable.
- Windows: `%APPDATA%\reyz-wrapped`.

The folder holds the upload token of your story. Without the token, the next run shares a new story at a new link. The old story stays until we delete it.

## FAQ

### Does my code leave my machine?

No. Apart from the quotes, the top words, the file names and the names of your skills, commands, MCP tools and models, the skill uploads no prompt text, no code, no file path and no project name.

### Why do my Claude Code sessions cover only about 30 days?

Claude Code deletes old transcripts after the number of days in its `cleanupPeriodDays` setting. The default is 30. Sessions, tokens and skills from before then are gone.

### A sandbox blocked the script. What now?

The agent asks you for the permission that the sandbox blocked. After a yes, it runs the same command once more.

### Does it count my use of the desktop apps?

Yes. The Code tab and Cowork of Claude Desktop and the Codex app write history that the script reads. The script reads no local history of the claude.ai and ChatGPT chat apps, so give a data export for them.

### Can I run it in Cowork?

No. Cowork loads only the skills of your claude.ai account, not the skills folder on your machine. Run it in the Code tab of Claude Desktop. It counts your Cowork history there too.

## How it works

[docs/how-it-works.md](docs/how-it-works.md) gives the rules of each number, the quote scrub and the upload. [`schema/profile.schema.json`](schema/profile.schema.json) defines the profile that the site accepts.

## Contributing

Bug reports and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. To report a security problem, read [SECURITY.md](SECURITY.md). Do not open a public issue for it.

## License

[MIT](LICENSE). The key prefixes of the quote scrub come from another project, under its own licence. [`THIRD_PARTY_NOTICES`](skills/wrapped/THIRD_PARTY_NOTICES) holds it.
