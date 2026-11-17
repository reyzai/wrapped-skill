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
> - The number of days with a prompt to any agent.
> - For each agent, the first and the last day of its history.
> - The names of your ten most used Claude Code skills and slash commands, as you typed them, with their counts.
> - For each agent, the names of its ten most used models, with their counts. A model name uploads only when it starts with `claude-`, `gpt-`, `chatgpt-`, `codex-` or `o` and a digit. Every other model name uploads as `other`.
>
> It uploads no prompt text, no code, no file path and no project name.
>
> Anyone with the story link can see the story. No page lists stories.
>
> Do you want to go on? (yes/no)

Then stop and wait for the answer.

- Go on only when the answer is a clear yes.
- For any other answer, say that nothing was read and nothing uploaded. Then stop.

## 2. Make and upload the profile

Run the script from this skill folder with Node.js:

```sh
node <this skill folder>/scripts/build-profile.mjs --upload
```

- The script computes every number. Do not compute, change or add a number.
- Do not read or show `uploads.json` in the user config folder. It holds the upload token of the story.

## 3. Show the result

- When the script succeeds, show its two output lines as written: the story link and the owner name.
- A second run on the same machine updates the story at the same link.
- When the script fails, show its error line. Do not retry.
- When the script finds no Claude Code and no Codex CLI history, it uploads nothing. Show its error line, say that nothing was uploaded, and stop. Do not upload by another way.
