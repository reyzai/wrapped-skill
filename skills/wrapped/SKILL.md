---
name: wrapped
description: Turn your local Claude Code and Codex CLI history into a Reyz Wrapped story at wrapped.reyz.ai. Asks for consent before it reads or uploads anything.
---

# Reyz Wrapped

Follow these steps in order. Do not skip the consent step.

## 1. Ask for consent

Run no command and read no file before the developer answers. Show this text as written:

> Reyz Wrapped makes a story of your Claude Code and Codex CLI use at wrapped.reyz.ai.
>
> A script on this machine reads:
>
> - Claude Code: `~/.claude/history.jsonl` and the transcripts in `~/.claude/projects/`.
> - Codex CLI: `~/.codex/history.jsonl` and the session files in `~/.codex/sessions/`.
> - Your global git user name.
>
> It uploads only:
>
> - Your global git user name (`git config --global user.name`). The story shows it.
> - For each agent, counts: sessions, prompts, active days, prompts in each hour of the day, and tokens by kind.
> - For each agent, the active hours of all sessions and of the longest session.
> - The number of days with a prompt to any agent.
> - For each agent, the first and the last day of its history.
> - The names of your ten most used Claude Code skills and slash commands, as you typed them, with their counts.
> - For each agent, the ten shell commands it ran most, with their counts. Only well-known public tools count, such as `git push` or `pnpm test`. No path, argument, value or URL uploads.
> - For each agent, the names of the ten files it edited most, with their counts. A file name uploads with no folder. A name that looks like a secret file, such as `.env` or `server.pem`, does not upload. A file name can hold a project name. You see the top file names only in the story, after the upload.
> - For each agent, the names of its ten most used models, with their counts. A model name uploads only when it starts with `claude-`, `gpt-`, `chatgpt-`, `codex-` or `o` and a digit. Every other model name uploads as `other`.
> - For Claude Code, counts of repeated prompts, and of prompts that say "please", "thanks" or a swear word.
> - For Claude Code, the ten words you typed most often in prompts, with their counts. A word uploads only when it is in a fixed list of about 11 000 common English words. Common words that are also names, such as "bill" or "atlas", can upload.
> - For Claude Code, counts of the times you stopped the agent or denied a tool, and the day with the most stops.
> - For Claude Code, counts of the times the agent said "You're absolutely right" or apologized.
> - At most ten short quotes of your own Claude Code prompts, each at most 80 characters.
>   - The script picks at most 20 short candidates. This agent reads only those.
>   - The script masks emails, paths, URLs, IP addresses and long digit runs.
>   - The script drops a candidate with a key shape, a password word, code or a paste.
>   - This agent picks only quotes with no code and no names of people, places, companies, projects or addresses.
>
> Apart from the quotes, the common words and the file names, it uploads no prompt text, no code, no file path and no project name. The quotes reach the site before you see the story.
>
> Anyone with the story link can see the story. No page lists stories.
>
> Your story stays until you ask for its deletion. Read what we store and how to ask for deletion: https://wrapped.reyz.ai/privacy
>
> Do you want to go on? (yes/no)

Then stop and wait for the answer.

- Go on only when the answer is a clear yes.
- For any other answer, say that nothing was read and nothing uploaded. Then stop.

## 2. Get the sample

Run the script from this skill folder with Node.js:

```sh
node <this skill folder>/scripts/build-profile.mjs --sample
```

The sample comes from the Claude Code prompt history only. The script prints at most 20 numbered candidates under two headings: `Repeated prompts` and `Frustrated prompts`. It already masked each one. When no prompt is safe to quote, it prints `No candidate quotes.`

- Read only this output. Do not read the history files or the sample file yourself.

## 3. Pick the quotes

Pick by number only. Never rewrite, shorten or join a candidate.

- Pick at most 5 repeated prompts and at most 5 frustrated prompts.
- Skip a candidate that holds code or a command.
- Skip a candidate that names a person, a place, a company, a product, a project or an address.
- Skip a candidate that holds anything private.
- Skip a candidate that you are not sure about.
- You may pick none.

## 4. Make and upload the profile

Run the script with the numbers that you picked, separated by commas:

```sh
node <this skill folder>/scripts/build-profile.mjs --upload --pick 2,5,11
```

When you picked none, run it with no `--pick`:

```sh
node <this skill folder>/scripts/build-profile.mjs --upload
```

- The script computes every number. Do not compute, change or add a number.
- The script reads the history again. It uploads a picked quote only when the quote is still in the sample.
- Do not read or show `uploads.json` in the user config folder. It holds the upload token of the story.

## 5. Show the result

- When the script succeeds, show its two output lines as written: the story link and the owner name.
- A second run on the same machine updates the story at the same link.
- When we delete a story on its owner's request, the next run shares a new story at a new link.
- When the script fails, show its error line. Do not retry.
- When the script finds no Claude Code and no Codex CLI history, it uploads nothing. Show its error line, say that nothing was uploaded, and stop. Do not upload by another way.
