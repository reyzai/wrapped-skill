# How the script works

This page holds the rules of each number that the script counts, the quote scrub and the upload. The [README](../README.md) tells you how to get your story.

## Build the profile

`skills/wrapped/scripts/build-profile.mjs` reads the Claude Code and Codex history and writes one profile payload. It imports only `node:` modules and runs on Node.js 20 or newer. It reads compressed Codex session files only on Node.js 22.15 or newer, but not on 23.0 to 23.7.

On an older Node.js, the result depends on the version:

- Node.js 18.3 to 19, and 16.17 or newer on the 16 line: the script prints an error and exits with code 1.
- An older Node.js, Node.js 17, and 18.0 to 18.2: Node.js stops on the `parseArgs` import from `node:util` with its own error, before the check runs. That import came in Node.js 18.3 and 16.17.

No file of the script uses syntax that Node.js 16.17 cannot parse.

```sh
node skills/wrapped/scripts/build-profile.mjs
node skills/wrapped/scripts/build-profile.mjs --output profile.json
```

- The script reads `~/.claude/history.jsonl` and `~/.claude/projects/`. The CLI and the Code tab of Claude Desktop write there. Set `CLAUDE_CONFIG_DIR` to read another folder, as Claude Code does.
- The script reads the Cowork transcripts of Claude Desktop in `~/Library/Application Support/Claude/local-agent-mode-sessions/` on macOS, and in `%APPDATA%\Claude\local-agent-mode-sessions\` on Windows. Claude Desktop has no Linux build. Each Cowork session, and the Dispatch agent in `agent/`, keeps a Claude Code config folder there. A person types the Dispatch prompts too, so they count. The script reads only the `.claude/projects/` transcripts of each one, with the Claude Code reader. It never reads `audit.jsonl`, which repeats the transcript, or any other file there.
- The script reads `~/.codex/history.jsonl`, `~/.codex/sessions/` and `~/.codex/archived_sessions/`. The CLI, the IDE extension and the Codex app write there. Set `CODEX_HOME` to read another folder, as Codex does. It reads no other file in that folder.
- `--claude-chat-export <folder>` and `--chatgpt-export <folder>` add the prompts of a chat data export. Each flag takes the folder of the unzipped export. The script reads only its `conversations.json`, or when that is missing, its numbered parts `conversations-000.json`, `conversations-001.json` and so on. It never reads `export_manifest.json`, `users.json`, the memories or any other file of the export. A folder with no conversations file stops the run with an error. "Chat exports" below gives the rules.
- On a Node.js older than 22.15, or on 23.0 to 23.7, the script skips the compressed Codex session files. It prints their count on stderr, and the rest of the run goes on.
- The script prints the payload to stdout. `--output <path>` writes it to a file.
- On a machine with no Claude Code and no Codex history, the script prints an error, exits with code 1 and writes no payload.
- The script reads each file line by line, and a compressed file as a stream. It skips a line longer than 32 MiB, and the rest of a broken compressed file.
- The script skips a file or a folder that it cannot read, and a record with a time outside the years 2000 to 9998. The site refuses a day with a year of more than four digits, and a time zone can move a day into the next year. A linked file or folder counts as its target.
- Every failure prints one line on stderr and exits with code 1. A line never quotes a saved file, because `uploads.json` holds upload tokens.
- The script holds one entry for each active day, at most 1000 names for each name list and one count for each word of the common word list. For a Claude Code project, it holds the paths of its transcripts. For a Claude Code session, it holds one entry for each assistant message and each tool call, and one run of activity for each idle gap and each transcript file. For a Codex thread, it holds one run of activity for each idle gap. It holds one id for each session in each `history.jsonl`, one path for each archived Codex thread, one path for each Cowork session, and one count for each distinct slash command name of `history.jsonl`, at most 1000. It walks the Codex session folders one folder at a time, so it never holds the paths of the whole Codex history. It reads a chat export as a stream and holds one conversation at a time, at most 64 MiB of it, as bytes, as text and as parsed JSON.
- Skill and command names upload as the developer typed them. A name that does not match the schema pattern never uploads.
- A command of `history.jsonl` counts only when it is a built-in command of Claude Code or a transcript shows it as a typed command. A name with a key prefix or a long hex run never counts. Thus a stray slash before a value, as in `/hunter2`, never uploads.
- Shell command names and file names follow the rules in "Shell commands and edited files" below.
- A model name uploads only when it starts with the prefix of a known vendor: `claude-` (Anthropic), or `gpt-`, `chatgpt-`, `codex-` or `o` and a digit, such as `o3` (OpenAI). Every other name, such as a custom deployment, counts under the one name `other`. The schema holds the same rule.

### What the numbers count

Each agent has its own block in the payload: `claudeCode` and `codex`. The block is the mark of the agent, so each model, skill, command, shell command and file name belongs to the agent of its block. Each chat export has its own block too: `claudeChat` for claude.ai and `chatGpt` for ChatGPT.

- An agent block is in the payload when its agent has at least one record. The schema needs at least one agent block. A chat export alone makes no profile.
- A chat block is in the payload when its flag is set and the export holds at least one user message.
- Every session counts toward `sessions`, `tokens` and the other transcript numbers. A prompt counts only when a person typed it. A programmatic session, which a program such as an SDK or another agent started, gives no prompts from its transcript. Two markers name it:
  - Claude Code: an `entrypoint` that starts with `sdk-`, which the Agent SDK and print mode (`claude -p`) write.
  - Codex: the `originator` of the first `session_meta` record is `codex_exec`, `codex_mcp_server`, `codex_sdk_…`, `codex-app-server-sdk` or `Claude Code`. Every app-server client writes the same source, `vscode`. So only the originator marks a programmatic session. Every other originator is a person's, such as `codex-tui`, `Codex Desktop`, `codex_vscode`, `codex_work_desktop` or the `codex_cli_rs` of an old CLI.
- The top-level `activeDays` counts the local days with a prompt to any agent or chat app. A day with prompts to more than one counts once.

#### Claude Code

- Two sources feed the block. Each group of numbers carries the period of its source.
- `history.jsonl` gives `prompts`, `activeDays`, `promptsByHour`, `promptsByWeekday`, `commands`, `typedShellCommands`, `repeatedPrompts`, the `promptsWith…` counts and `topWords`. `promptHistoryPeriod` covers them.
- The CLI writes each prompt in `history.jsonl`, with its `sessionId`. The Code tab and Cowork of Claude Desktop write none there. So a session that `history.jsonl` does not hold gives its prompts from its transcript, and they feed the same numbers. No prompt counts twice.
- A transcript prompt is a user record of the main thread with typed text. A meta record, a tool result, a compact summary and an interrupt are none. The script drops the injected tags before the text, such as bash mode output or a task notification. A slash command keeps its arguments, so the prompt rules below judge it as a line of `history.jsonl`. A bash mode record starts with `<bash-input>`. It reads as its line of `history.jsonl`: a `!` and the command.
- `promptsByHour` and `promptsByWeekday` use the local time zone of the machine. A local day starts at midnight. `promptsByWeekday` holds seven counts, Monday first.
- The transcripts give `sessions`, `activeHours`, `longestSessionHours`, `tokens`, `skills`, `models`, `editedFiles`, `stops` and `agentPhrases`. `transcriptPeriod` covers them.
- A prompt is a typed line. A slash command with text after it counts as a command and as a prompt. A bare slash command, such as `/clear`, counts as a command only. Bash mode input (`!`) and a bare `exit` or `quit`, in any case, count as neither. The commands of bash mode input count toward `typedShellCommands`.
- A skill use is a slash command that the developer typed and that starts a skill. A transcript shows it as a command record in the main thread, followed by a meta record that starts with `Base directory for this skill`.
- A skill that the agent starts through its Skill tool does not count. Its meta record follows the tool result, not a command record. Before schema `1.5.0`, the script counted it too.
- A slash command whose name the transcripts show as a skill, typed or started by the agent, never counts as a command.
- A model use is one assistant message. The ranking holds the `model` of each message, counted once.
- A repeated prompt is a prompt that repeats an earlier prompt word for word. Case and runs of white space do not count as a difference. The script remembers 100 000 distinct prompts, as hashes.
- The `uses` of a repeated quote count the same prompts as `repeatedPrompts` does.
- The phrase counts below cover each language of the Reyz landing page: English, Turkish, German, French, Italian and Portuguese. `skills/wrapped/scripts/phrases.mjs` holds the phrases. To add a language, add its phrases to each list there.
- `promptsWithPlease` counts prompts that hold "please", "pls" or "plz", or the same word in another language, such as "bitte", "s'il te plaît", "per favore", "por favor" or "lütfen". `promptsWithThanks` counts prompts that hold "thanks", "thank you" or "thx", or "danke", "merci", "grazie", "obrigado" or "teşekkürler".
- `promptsWithSwearWord` counts prompts that hold a word of a fixed list. The English list starts from George Carlin's seven words (1972), with their common inflections. The appendix to FCC v. Pacifica Foundation (1978) lists them. It adds common words such as "bullshit", "crap", "damn", "asshole", "bitch" and "bastard", and short forms such as "wtf", "ffs" and "stfu".
- Turkish is the best supported language after English, because we expect the most users there after English. Its list is the largest after English. It holds the stems with their endings, such as `siktir`, `siktiğimin`, `sikeyim` and `amına koyayım`. It holds the spellings without Turkish letters, such as `amina` and `sktr`, and short forms such as `amk` and `aq`. A stem needs one of its endings, so a word such as `sikke` does not count. The stem `sik` takes only the dotted `i`, because `sık` (often) and `sıktı` (it bored me) are common words. The script folds `I` to `ı` for the Turkish words, so `SIK SIK` in capitals stays `sık sık`. In capitals, only the dotted `İ` marks `sik`, as a Turkish keyboard writes it.
- Each other language has a short list of its common swear words and short forms, such as "Scheiße", "Hurensohn", "putain", "ptn", "cazzo", "porco dio", "porra" and "pqp".
- A list leaves out a word that is also a common word, such as `con`, `Mist`, `got`, `pic`, `amin`, `mk` or `dick`. It also leaves out slurs and mild insults, such as `salak` or `aptal`.
- A phrase matches only as whole words, in any case. The script first joins each accent to its letter (NFC) and lowers the case. It maps the Turkish `İ` to `i`, and a phrase accepts `i` for `ı`, so `ANANI SİKEYİM` counts.
- `topWords` holds the ten words that the developer typed most often in prompts, by uses and then by word. "Top words" below gives the rules.
- An interrupt is a user stop of a running turn. Claude Code writes it as the text `[Request interrupted by user]`, with ` for tool use` when the stop ends a tool call.
- A rejection is a tool call that the user denied. Claude Code answers it with an error result. The result starts with `The user doesn't want to proceed with this tool use` or `The user doesn't want to take this action`.
- A denial by the auto mode classifier or a safety check starts with `Permission for this`. It is not a rejection.
- A rejection ends the turn with an interrupt record too. That record counts as the rejection only, so one denial counts once.
- `stops.worstDay` is the local day with the most interrupts and rejections. A tie gives the earliest day.
- `agentPhrases.absolutelyRight` counts assistant messages that hold "You're absolutely right" or "You are absolutely right", or the same phrase in another language, such as "Du hast völlig recht", "Vous avez tout à fait raison", "Hai perfettamente ragione", "Você tem toda a razão" or "Kesinlikle haklısınız". The agent writes in the language of the developer.
- `agentPhrases.apologies` counts assistant messages that hold "I apologize", "I apologise", "my apologies" or "sorry", or an apology in another language, such as "Entschuldigung", "désolé", "mi dispiace", "desculpe" or "özür dilerim".
- Each assistant message counts once for each phrase.
- Stops and agent phrases come from the main thread only. Subagent records do not count. A copied record counts once.

#### Codex

The Codex numbers have the Claude Code definitions. Only the records differ.

- `history.jsonl` gives `prompts`, `activeDays`, `promptsByHour`, `promptsByWeekday` and `typedShellCommands`. `promptHistoryPeriod` covers them. Each record holds `text` and `ts`, in seconds. The rules for a prompt are the Claude Code rules.
- The session files, `sessions/YYYY/MM/DD/rollout-*.jsonl`, give `sessions`, `activeHours`, `longestSessionHours`, `tokens`, `models` and `editedFiles`. `transcriptPeriod` covers them.
- Codex compresses a session file that is idle for 7 days to `rollout-*.jsonl.zst`, one zstd frame. While it changes the form, both files can exist. The script then reads the plain file only, as Codex does.
- The Codex app archives a thread. It moves the session file, with no day folders, to `archived_sessions/`. A thread that shows in both folders counts once, by its plain file name. A plain file wins over a compressed one, in either folder, so a Node.js with no zstd reader still reads it.
- The CLI writes each prompt in `history.jsonl`, with its `session_id`. The Codex app writes few prompts there. So a thread that `history.jsonl` does not hold gives its prompts from its `user_message` records, and its `!` commands from its `user_shell` command items. "Shell commands and edited files" below gives the rule. A fork gives only the records after the end of its copy, and a subagent thread gives none. The script drops the injected tags before the text, as for Claude Code.
- A session is a root thread with at least one model response of its own. A subagent thread, such as a spawned agent or a guardian review, has its own file. So has an internal thread, such as a memory consolidation. Its first `session_meta` record names a `subagent` or an `internal` source. Its tokens and models count, but it is no session of its own.
- A model response is a `token_count` record whose running total of the thread grew. Codex CLI sometimes writes the same total twice. The model of a response is the `model` of the last `turn_context` record before it.
- The tokens of a thread are its last running total, `total_token_usage`, minus the total it started from. A new thread starts from zero.
- A fork starts from the last total of its parent. Codex CLI copies the records of the parent into the fork file first, and a `thread_settings_applied` record with the fork's own thread id ends the copy. The script counts only the token counts after that record. The start is `total_token_usage` minus `last_token_usage` of the fork's first own response. A fork that the developer makes, with `/fork` or by going back in the conversation, gets its own session id, so it is a session of its own. A fork from an older Codex CLI has no such end record, so the script counts its whole file.
- On a context overflow, Codex CLI writes a context fill: a `token_count` record with the size of the context window as its total, and no input and no output. The running total then starts again from that record. The script skips the fill, keeps the tokens before it, and adds the tokens after it.
- OpenAI counts the cache reads and the cache writes in `input_tokens`. The script maps `cached_input_tokens` to `cacheReadInput`, `cache_write_input_tokens` to `cacheCreationInput`, and the rest of `input_tokens` to `input`. `output` is `output_tokens`, with the reasoning tokens in it, as Claude Code counts its thinking tokens.

#### Chat exports

A chat block holds the prompt numbers: `promptHistoryPeriod`, `prompts`, `activeDays`, `promptsByHour` and `promptsByWeekday`. It also holds the reply token estimate, `estimatedOutputTokens`. A claude.ai block can also hold `skills`. An export gives no token counts, and a conversation is no coding session, so the block has no `sessions` and no `tokens`.

- `conversations.json` holds one array of conversations. A large ChatGPT export splits it into numbered parts of the same shape, such as `conversations-000.json`, as the OpenAI Help Center says. The script reads each part in name order. It never parses a whole file. It scans the top-level array as bytes, tracks each string and its escapes, and parses one conversation at a time. It skips a UTF-8 byte order mark at the start of a file.
- A conversation over 64 MiB is skipped. One conversation of that size holds far more text than a person types. Its prompts, skills and replies add nothing.
- A conversation that holds no valid JSON is skipped.
- The script prints the count of each kind of skipped conversation on stderr.
- A conversations file that the script cannot read stops the run with an error. The error line names the file and the error code, such as `EACCES` or `EPERM`. A history file that the script cannot read is skipped instead, because the developer named no history file.
- A conversations file that holds no top-level array, such as an empty file, stops the run with an error. A file that ends before its array closes, such as a file from a cut-off unzip, stops the run too.
- claude.ai: each `chat_messages` item with the `sender` `human` is a user message. Its `text` is the prompt, and `created_at` is its time.
- ChatGPT: each node of `mapping` whose `message` has the `author.role` `user` and the `content.content_type` `text` or `multimodal_text` is a user message. A typed prompt with an image or a file attached is `multimodal_text`. Its string `parts` are the prompt. Its image and file parts do not count. `create_time`, in seconds, is its time. A message with `metadata.is_visually_hidden_from_conversation` or `metadata.is_user_system_message` holds the custom instructions or other context, so it is no prompt. A message of the content type `user_editable_context` is the custom instructions too.
- A ChatGPT conversation keeps each edited and each regenerated branch. Each user message of each branch was sent, so each one counts.
- The rules for a prompt are the Claude Code rules. A message with no text, such as a bare file upload, is no prompt.
- `skills`, claude.ai only: a user message whose text starts with `/` and a name, then white space or the end, is a skill use of that name. A bare `/grilling` counts as a skill use too, but not as a prompt. The name must match the schema pattern, so a path such as `/Users/dev/notes.md` never counts. A name with a key prefix or a long hex run never counts. The ranking is the one of the Claude Code `skills`: all uses, the distinct names, and the top ten by uses and then by name. The block has no `skills` when no message matches. ChatGPT runs no skill from a slash command, so its block never has `skills`, and the schema refuses them there.
- `estimatedOutputTokens`: the characters (Unicode code points) of the visible text of every assistant reply, divided by 4 and rounded once, at the end. Four characters to a token is the common estimate for English. Code, other languages and the tokenizer of each model make the real count differ.
  - claude.ai: each `chat_messages` item with the `sender` `assistant` is a reply. When it has `content`, the `text` items of `content` are its text, and its `text` field, which repeats them, does not count. A thinking item or a tool call does not count. A reply with no `content` gives its `text`.
  - ChatGPT: each node of `mapping` whose `message` has the `author.role` `assistant`, the `recipient` `all` and the `content.content_type` `text` is a reply. The characters of its string `parts` count, with nothing between them. A message with `metadata.is_visually_hidden_from_conversation` does not count. A tool call does not count: a text message to a tool, such as `bio`, names that tool as its `recipient`. A tool result, with the role `tool`, and code that the model runs, of another content type, do not count either. Each reply of each branch counts, as the prompts do.

### Schema versions

`schema/profile.schema.json` defines the payload. Its `$id` and the `schemaVersion` field hold the same version.

- Each new field needs a new version in the `$id`, such as `1.1.0`. The quotes and the counts of stops, phrases and words came in `1.3.0`. The top words and the active hours came in `1.4.0`. The count of typed skills only, the shell commands and the edited files came in `1.5.0`. The Turkish letters in a top word, and the phrase counts in six languages, came in `1.6.0`. The prompts on each weekday, `promptsByWeekday`, came in `1.7.0`. The chat blocks, `claudeChat` and `chatGpt`, came in `1.8.0`. The typed shell commands, `typedShellCommands`, came in `1.9.0`. From `1.9.0`, the script no longer writes `shellCommands`, the commands that the agent ran. The reply token estimate, `estimatedOutputTokens`, and the claude.ai `skills` came in `1.9.0`.
- A new field in a minor version is optional, so an older payload stays valid.
- Until launch, our own site is the only reader. So a field that becomes optional, such as `claudeCode` in `1.2.0`, is a minor version. So is a field that changes meaning, such as `skills` in `1.5.0`. After launch, each of them needs a new major version.
- In the new schema, the `schemaVersion` `const` becomes an `enum` of every accepted version.
- After launch, a field that changes meaning or goes away needs a new major version.

### How far back the history goes

On the first machine we measured, the history held 2.1 GB and went back 31 days. The oldest prompt was 31 days old, and the oldest transcript record was 30 days old.

Claude Code deletes transcripts in `~/.claude/projects/` after the number of days in its `cleanupPeriodDays` setting. The default is 30. The Claude Code docs do not say if `history.jsonl` has a limit.

On the same machine, the Codex CLI history held 91 MB of session files and went back 24 days, to the first use of Codex CLI there. The oldest prompt and the oldest session file had the same day. We did not confirm if Codex CLI deletes old session files.

### Numbers the history cannot give

#### Claude Code

- Sessions, tokens and skills from before the cleanup period. Claude Code deleted those transcripts.
- Tokens of a prompt whose transcript is gone. `history.jsonl` holds no token counts.
- The time zone of each prompt. The records hold UTC times only. The script puts each prompt in the current time zone of the machine.
- Exact time spent. The records hold timestamps, not active time. "Active hours" below gives the estimate.
- Use on another machine, or in the Claude apps outside Claude Code, the Code tab and Cowork of Claude Desktop. A claude.ai data export gives the chat prompts.

#### Codex

- Commands. Codex CLI keeps typed slash commands in memory only, so `history.jsonl` holds none. The Codex block has no `commands`.
- Skills. The agent loads a skill when it reads the `SKILL.md` file with a shell command, so the session files mark no skill use. A typed `$skill` mention is prompt text, and no record that marks a typed skill has been seen in real history yet. The Codex block has no `skills`.
- Cache writes on a ChatGPT sign-in. Codex CLI writes `cache_write_input_tokens`, but the server reports it as 0 for ChatGPT accounts. Older versions of Codex CLI do not write the field at all. The script then reports 0 cache writes.
- Prompts of `codex exec`, an SDK or another agent. A program wrote them, so they do not count. Their sessions and tokens count.
- File changes and typed `!` commands in another record. The script reads the `item_completed` records of a file change and of a `user_shell` command. A version that writes them in another record gives no edited file, and no typed command from a session file.
- Compressed session files on a Node.js older than 22.15, or on 23.0 to 23.7. That Node.js has no zstd reader.
- Exact tokens of each response. Newer versions of Codex CLI also write a `token_usage_record` for each response. On the first machine we measured, the sum of those records was at most 1.3 % more than the last running total of a thread. The script reads only the running total, because each version of Codex CLI writes it.

## Pick the quotes

The story quotes a few Claude Code prompts. The Codex CLI history gives no quotes yet. The quotes reach the site before the developer sees the story. Thus the scrub in the script is the only safeguard. The flow has two steps.

1. `--sample` reads the Claude Code `history.jsonl` only. It prints at most 20 numbered candidates. They are the 10 most repeated prompts and the 10 newest frustrated prompts.
2. `--sample` also saves the candidates in `reyz-wrapped/sample.json` in the user config folder. Only the owner can read the file.
3. The agent picks candidates by number, as in `--upload --pick 2,5,11`.
4. The upload reads the history again and makes a new sample. A pick uploads only when its text is in the new sample. Its kind and its `uses` come from the new sample.
5. The upload sends at most 5 quotes of each kind. Then it deletes the sample file.

```sh
node skills/wrapped/scripts/build-profile.mjs --sample
node skills/wrapped/scripts/build-profile.mjs --upload --pick 2,5,11
```

- The saved sample only maps each number to the text that the agent saw. The script trusts nothing else in it. Thus an edited sample file uploads nothing new.
- A pick whose text is not in the new sample does not upload. The script names it on stderr.
- `--pick` takes numbers only. The script refuses a number past the sample, a number picked twice and more than 5 quotes of a kind.
- A frustrated prompt holds a swear word, a run of `!` or `?`, or at least four capital letters and no lower-case letter.
- A candidate is a typed prompt. A slash command, bash mode input, a bare `exit` or `quit` and a prompt with pasted contents never become a candidate.

### The scrub

`skills/wrapped/scripts/scrub-quote.mjs` holds the scrub. When in doubt, it drops the prompt. It never cuts a prompt to fit, because a cut key no longer matches its pattern.

1. Drop a prompt of more than 1 000 characters before any pattern runs. Three masks take quadratic time on a long prompt.
2. Apply NFKC, so fullwidth and look-alike forms become plain ones. Then remove format characters, such as zero-width spaces and bidi overrides, and C1 controls.
3. Drop a prompt of more than one line, or with a paste marker such as `[Pasted text #1]`.
4. Drop a prompt that holds a key prefix from the [gitleaks](https://github.com/gitleaks/gitleaks) rule set. The prefixes cover AWS, GitHub, GitLab, Slack, Stripe, OpenAI, Anthropic, Google, npm, PyPI, SendGrid, Shopify, DigitalOcean, Twilio, Hugging Face and JSON Web Tokens.
   gitleaks also fixes the length after each prefix. The script drops on the prefix alone, so a cut key drops too.
5. Drop a prompt with a password word in any form, with or without a value. The words are `password`, `pass`, `pw`, `pwd`, `passphrase`, `secret`, `token`, `api key`, `otp`, `pin` and `credentials`. They also include the password, secret and key words of each language of the landing page, and Spanish, such as `Kennwort`, `mdp`, `mot de passe`, `chiave`, `senha`, `şifre`, `parola`, `anahtar` and `contraseña`. A word for a key drops a prompt in these languages, although the English word `key` alone does not. Turkish `parola` means password, but Italian `parola` means word. Turkish comes first, so an Italian prompt with `parola` drops.
6. Drop a prompt with an assignment to a key word of the gitleaks `generic-api-key` rule, a `Bearer` token or a PEM block.
7. Drop a prompt with a pair such as `admin:hunter2`, an ARN or a webhook.
8. Drop a prompt with a host or an email address in words (`db dot internal`), or an IP address in words (`10 0 0 5`).
9. Drop a prompt with four or more short groups of capitals and digits in a row, as in a split key (`AKIA IOSF ODNN 7EXA`).
10. Mask URLs as `[url]`, emails as `[email]` and IP addresses as `[ip]`. Mask paths and file names as `[path]`, and runs of 7 or more digits as `[number]`.
   A path is a POSIX path, a `~` path, a Windows path or a relative path. A bare file name such as `cart.ts` and a host name count too.
11. Drop the result when a mask has a letter, a digit or a sign beside it, as in `DE[number]`. Also drop it when a mask is present and any other digit remains, as in `card [number] exp 12 27`.
12. Drop the result when it is longer than 80 code points. Also drop it when it holds code punctuation, a word directly before `(`, a control character, an `@`, a slash or a backslash.
13. Drop the result when it holds a token of 20 or more characters, or a hex run of 16 or more.
14. Drop the result when it holds a token of 6 or more characters that mixes letters and digits. Also drop it for a token of 16 or more characters with a symbol or an inner capital.

The schema refuses a quote over 80 code points. It also refuses a control or format character, and an `@`, a slash, a backslash or their fullwidth forms. Thus the site refuses an unmasked email, URL or path too.

`skills/wrapped/THIRD_PARTY_NOTICES` holds the gitleaks MIT licence.

### Gaps of the scrub

| Gap | Mitigation |
| --- | --- |
| The script holds 18 key prefixes. gitleaks holds over 200 rules. | The other drop steps catch most secrets with no known prefix. |
| A secret of letters only, shorter than 20 characters and with no password word beside it, passes. | The agent skips anything private. A quote is at most 80 code points. |
| The code check is a heuristic. Code with no punctuation that it knows passes. | The agent skips quotes with code. A quote is one line. |
| A name of a person, a place, a company, a project or an address passes. | The agent skips quotes with names. File names and host names are masked. |
| A secret split over two prompts passes. | Each quote is one prompt of one line. |
| The scrub drops many harmless prompts, such as `make the tests pass`, and masks words such as `and/or`. | None needed. The scrub prefers to drop. |
| The swear words and the password words cover only English, German, French, Italian, Portuguese, Turkish and some Spanish. | None for the count. The agent skips private quotes. |
| A phrase list holds the common forms only. A rare form, a typo or a masked form such as `s.ktir` does not count. | None needed. Each count is an estimate. A native speaker checks each list. |

## Active hours

Each agent block holds `activeHours` and `longestSessionHours`. Both come from the times of the transcript records.

1. Sort the times of the records of one session.
2. Add each gap between two times that is less than 15 minutes. Skip a gap of 15 minutes or more as idle time, so a gap of exactly 15 minutes is idle. WakaTime uses the same default timeout.
3. `activeHours` adds the active time of every session. `longestSessionHours` is the largest active time of one session.
4. Round each number to one decimal of an hour, once, from the total in milliseconds.

- A Claude Code session is a session with at least one assistant message. Its records include the records of its subagents, so a subagent at work keeps the session active.
- A Codex session is a root thread with at least one model response. A fork counts its records from the end of its copy of the parent, as its tokens do.
- Sessions that run at the same time each count. So `activeHours` can pass the wall-clock hours.
- The script caps `activeHours` at 1 000 000 and `longestSessionHours` at 8784, the hours of a leap year. The schema holds the same caps.

### Gaps of the active hours

| Gap | Mitigation |
| --- | --- |
| A Codex CLI subagent thread does not count, although its `session_meta` names its parent thread. While a subagent works for 15 minutes or more, the parent thread can write no record, so that time is idle. | None yet. The script can add the times of each subagent thread to its parent thread. |
| Reading or thinking for 15 minutes or more with no record counts as idle. | None needed. The number is an estimate, as the WakaTime number is. |
| A session with no assistant message, or a Codex CLI thread with no model response, does not count. | None needed. It is no session. |

## Top words

`skills/wrapped/scripts/top-words.mjs` counts the words of each Claude Code prompt in `history.jsonl`. The Codex CLI block has no top words yet.

1. Skip a bare slash command, bash mode input and a bare `exit` or `quit`, as the prompt count does.
2. Skip each paste marker, such as `[Pasted text #1 +10 lines]` or `[Image #2]`.
3. Split the rest at white space. Apply NFKC and lower case to each token. The Turkish `İ` becomes `i`. A token of three letters or more with `I` tries both `i` and the Turkish `ı`, so `ÇALIŞTIR` counts as `çalıştır`. A shorter token keeps `i`, so the English `I` or `IN` never becomes a Turkish word. Remove the opening punctuation before it and the closing punctuation after it, but not a slash, a backslash or an `@`.
4. Count the token only when it is a countable word. A slash command name, a path, a URL or an email never is, because the slash or the `@` stays in the token.
5. Upload the ten words with the most uses. A tie gives the first word in alphabetical order.

A countable word passes four checks:

- The English common word list holds it. Or the Turkish common word list holds it, and the prompt is Turkish.
- It holds only the letters a to z, ç, ğ, ı, ö, ş and ü, and at most 15 of them. The schema holds the same pattern and cap. The Turkish letters came in `1.6.0`.
- Neither stop word list holds it.
- The quote scrub keeps it as it is. Thus a password word, such as `secret`, `token`, `pass` or `pin`, never counts.

Some code words are in the Turkish list only, such as `dev`, `repo`, `web` and `online`. So a word that only the Turkish list holds counts only in a Turkish prompt. A prompt is Turkish when it holds a Turkish letter, `ç`, `ğ`, `ı`, `ö`, `ş`, `ü` or the capital `İ`, or a Turkish marker word. It is also Turkish when a capital token reads as a Turkish word with `ı`, such as `KAPI`, and not as an English word, such as `TIP` or `KIT`. The script decides for each prompt. A capital `I` alone never marks a Turkish prompt. A marker word is a frequent Turkish stop word that no English list holds, with no Turkish letter but `ı`, such as `ve`, `bu`, `bir`, `ile`, `gibi` or `nasıl`. `top-words.mjs` holds the 21 marker words. Other Turkish stop words, such as `az`, `ben`, `var` or `de`, also occur in English dev prompts, as in `az login` or `replace var`. So they do not mark a Turkish prompt.

The lists are in `skills/wrapped/words/`. A test keeps each file under 512 KiB, because the skill installs them.

- `common-words.txt` holds 11 109 common English words, 93 KB. It is a modified extract of [SCOWL](http://wordlist.aspell.net/) 2020.12.07: the words of size 10 and 20 of the `english-words`, `american-words` and `british-words` lists. The extract drops possessives and words with a character outside a to z. SCOWL and its VarCon spelling lists are under permissive licences. Its word sources at sizes 10 and 20, Moby Words II and Brian Kelk's UK English word list, are in the public domain.
- `stop-words.txt` holds the 174 words of the [Snowball](https://snowballstem.org/algorithms/english/stop.txt) English stop word list, under the BSD 3-clause licence.
- `common-words-tr.txt` holds 30 519 Turkish words of two letters or more, 262 KB. It is a modified extract of the lexicon of [Zemberek-NLP](https://github.com/ahmetaa/zemberek-nlp), under the Apache License 2.0. It holds the dictionary words with no proper noun, each verb as its stem, which is also its imperative, such as `düzelt` and `ekle`. It also holds the lower-case forms of the 10 000 most frequent words of a Turkish news corpus, except a name of a person or a place that the dictionary does not hold as a common word. Reyz added 108 coding words that the sources lack, such as `değiştir`, `çalıştır`, `kodu` and `testleri`.
- `stop-words-tr.txt` holds the 467 Turkish stop words of [stopwords-iso](https://github.com/stopwords-iso/stopwords-tr), under the MIT licence, such as `ve`, `bir`, `için`, `neden` and `yine`.

`skills/wrapped/THIRD_PARTY_NOTICES` holds each licence. It also names the source commits and the steps of each extract.

A word in another language than English or Turkish never counts, although the phrase counts cover more languages.

### Gaps of the top words

| Gap | Mitigation |
| --- | --- |
| A common word that is also the name of a person, a company or a project passes, such as `bill`, `apple` or `atlas`. The proper names of SCOWL up to size 50 match 304 words of the list, such as `branch`, `case` and `best`. | The consent text says that common words that are also names can upload. The list holds no word that is only a name. |
| A word in a language other than English or Turkish never counts. | None needed. The scene shows fewer words. |
| A Turkish prompt with no Turkish letter and no marker word, such as `testleri duzelt` or `dev repo tam`, counts only its English words. | Most Turkish prompts hold a Turkish letter or a marker word such as `bu`, `ve` or `bir`. |
| A German or French prompt with `ö`, `ü` or `ç` counts the words that only the Turkish list holds. | The script decides for each prompt, so only that prompt counts them. |
| Turkish adds endings to a word, so `test`, `testi` and `testleri` count as three words. Only the forms that a list holds count. | The lists hold the frequent forms. The scene shows the form that the developer typed most. |
| The Turkish list holds dictionary words that are also names, such as `deniz`, `toprak` or `umut`. | The consent text says that common words that are also names can upload. The list holds no word that is only a name. |
| A word of a path with a space in it, or a word in a code span, counts. | It is a common English word. |

## Shell commands and edited files

Each agent block holds `typedShellCommands` and `editedFiles`. The site shows each name, so a name must be safe to upload. When a cut is not safe, the script drops the record.

A "most used" list shows what the developer chose by hand, not what the agent chose on its own. So `typedShellCommands` holds only the commands that the developer typed in bash mode, after a `!`. A shell tool call of the agent does not count. Up to `1.8.0`, the script wrote those tool calls as `shellCommands`. On one real history, the agent ran `python3` 16 595 times, so the list showed the agent, not the developer. The edited files still come from the tool calls of the agent. The field is in the payload only when a name counts.

- Claude Code: each `!` line of `history.jsonl` gives commands. A session that `history.jsonl` does not hold gives them from its transcript: a user record of the main thread that starts with `<bash-input>`. No command counts twice, as no prompt does. An `Edit`, `MultiEdit` or `Write` tool call gives a file. A tool call that a forked subagent copies counts once, by its tool use id. The calls of a subagent count.
- Codex CLI: each `!` line of `history.jsonl` gives commands. A thread that `history.jsonl` does not hold gives them from its `item_completed` records with a `CommandExecution` item and the `source` `user_shell`. Such a command counts only when it is `[shell, "-lc", script]` or `[shell, "-c", script]`, with `bash`, `sh`, `zsh` or `dash` as the shell. A command item with another source, such as `unified_exec_startup`, is the agent's. An `item_completed` record with a `FileChange` item gives files. A deleted file is no edit. A fork counts from the end of its copy of the parent, as its tokens do.
- On the first machine we measured, Codex CLI wrote each typed `!` command twice: as a `!` line of `history.jsonl`, and as a `user_shell` command item with the same script. It wrote no `user_message` record for it. No session of the Codex app held a `!` command.

### The command name

`skills/wrapped/scripts/shell-commands.mjs` cuts each script into names.

1. Split the script into commands at `&&`, `||`, `;`, `&`, a line break, `(` and `)`. Name each command of a list, such as `cd web && pnpm test`.
2. Name only the first command of a pipeline, also when a line break follows the `|`. In `pnpm test | tail -20`, the `tail` is a filter.
3. Never split inside quotes, backticks or a `$( )` inside double quotes, where quotes nest again. A quoted word keeps its quote marks, so it never passes the name pattern.
4. Skip a heredoc body up to its delimiter line. A body with no delimiter line ends the script, so no line of a body becomes a command.
5. Skip a comment, and an arithmetic `(( ))`. Keep a `( )` glued to a word in that word, such as an array `=(a b)`, a glob `@(a|b)` or a function definition `name()`. Only `$( )`, `<( )`, `>( )` and a `( )` that starts a command hold commands.
6. Skip each environment value, such as `FOO=bar`, before the program.
7. Skip a wrapper or a keyword that runs the next word: `sudo`, `time`, `nohup`, `env`, `nice`, `exec`, `command`, `if`, `then`, `else`, `elif`, `while`, `until`, `do` and `!`. When an option follows it, as in `sudo -u deploy`, drop the command. An option can carry a value, such as a user name.
8. The program is the next word. It must be in the fixed list of well-known public programs in `shell-commands.mjs`: shells, common Unix tools, the runners, language tools, cloud CLIs, package managers and editors, about 250 names. Any other program drops: a project CLI such as `acme-cli`, a script such as `./scripts/deploy.sh`, a shell function, a shell keyword or builtin such as `cd` or `export`, a value, an IP address or a key.
9. Stop at `case`. Its patterns end with `)`, so they would read as commands.
10. For a runner, add the next word when it is in the runner's fixed list of subcommands, as in `pnpm test`, `git push` or `npm run`. Any other next word, such as a package script, a make target, a package or a git alias, is project text. Then the runner stands alone, as in `pnpm` or `make`.

`build-profile.mjs` then leaves out the helper commands that read and edit files, such as `grep`, `cat`, `sed` and `ls`. They say little about the work of the person. `HELPER_COMMANDS` in `shell-commands.mjs` holds the list. Interpreters and runners, such as `python3`, `node`, `npx`, `pnpm` and `direnv`, count.

The runners are `brew`, `bun`, `bundle`, `cargo`, `deno`, `docker`, `dotnet`, `gh`, `git`, `go`, `kubectl`, `npm`, `pip`, `pip3`, `pnpm`, `terraform`, `tofu`, `turbo`, `uv` and `yarn`. `shell-commands.mjs` holds the subcommands of each. `npx`, `bunx` and `uvx` keep no next word, because it is a package name. The schema holds the shape of a name only: each word matches `[a-z0-9][a-z0-9._-]{0,31}`.

### The file name

`skills/wrapped/scripts/file-names.mjs` keeps the last part of the path, after the last slash or backslash.

- The name must match `^[\w+[][\w.+[\]-]{0,99}$`. So a dotfile never uploads, such as `.env`, `.env.local`, `.npmrc`, `.netrc` or `.gitignore`. A name with a space never uploads either.
- A name that looks like a secret file never uploads. The check runs on the name in lower case:
  - a key or a keystore: `id_rsa*`, `id_dsa*`, `id_ecdsa*`, `id_ed25519*`, and `.pem`, `.key`, `.p8`, `.p12`, `.pfx`, `.jks`, `.keystore`, `.kdbx`, `.ppk`, `.ovpn`, `.gpg`, `.asc`, `.tfvars`, `.tfstate` and `.vars` files, such as `dev.vars`;
  - an environment file: a name that ends with `.env`, holds `.env.` or starts with `env.`, such as `production.env`, `prod.env.local` or `env.production`;
  - a name that holds `secret`, `credential`, `creds`, `password`, `passwd`, `private-key`, `api-key` or `service-account`, with or without the `-` or with a `_`;
  - a name with the word `token` or `tokens` between separators, such as `token.json`. `tokenizer.ts` stays;
  - `auth.json`, `oauth_creds.json`, a name that ends with `-key.json` or `_key.json`, `wp-config.php`, and a name that starts with `kubeconfig`;
  - `npmrc`, `netrc`, `pypirc`, `pgpass` and `htpasswd`, also with a leading `_`, and `known_hosts` and `authorized_keys`;
  - a token value: a key prefix such as `ghp_`, `github_pat_`, `glpat-`, `sk-`, `sk_live_`, `xoxb-` or `AKIA` at the start or after a separator, `hf_`, `npm_` or `pypi_` with 10 or more letters and digits after it, or a run of 20 or more letters and digits with a digit in it;
  - more key and secret stores: `.der` files, `accessKeys*`, `rootkey*`, a name with `adminsdk` or `.keychain`, and `wallet.dat`;
  - a name with an IP address, such as `10.0.0.5.conf`, or with a host label such as `.com.` or `.internal.`, such as `db.prod.acme.com.conf`.
- The schema refuses the first secret names in any case, with a `not` pattern on `fileName`. It writes each letter as a class such as `[eE]`, because a JSON Schema pattern has no case-insensitive flag. The token value check, the extra key stores and the host check run in the script only.

### Gaps of the shell commands and the edited files

| Gap | Mitigation |
| --- | --- |
| A file name can name a project, a person or a company, such as `acme-pitch.md`. | The consent text says so. A file name holds no folder. A command name is always a known public program. |
| A well-known program outside the list does not count. | The list holds about 250 common programs. A new entry is one word in `shell-commands.mjs`. |
| A secret file with a name outside the list uploads its name, such as `prod.yaml`. Its content never uploads. | The list holds the common names of key, credential and environment files, common key prefixes and long token values. |
| A host name with no known host label passes, such as `db.acme.conf`. | The consent text says that a file name can hold a project name. A file name holds no folder. |
| A command after a heredoc with no delimiter line, or after a `case` statement, does not count. | None needed. The script prefers to drop. |
| A custom command that no transcript shows does not count. Claude Code deletes transcripts after 30 days by default, so an older custom command drops, and so does a built-in command that the list misses. | The built-in commands always count. A new built-in command is one word in `build-profile.mjs`. |
| A long history can edit more than 1000 different files. The counter then ignores each new name. | The ranking shows the ten most used names. A name with many uses usually comes before the bound. |
| The Codex CLI fork rule and the copy of a subagent thread count as the tokens do. A fork from an older Codex CLI counts its whole file. | The same gap holds for the tokens. |

## Upload the profile

The skill asks for consent first. After a yes, it gets the sample, picks quotes and runs the script in upload mode:

```sh
node skills/wrapped/scripts/build-profile.mjs --upload --pick 2,5,11
node skills/wrapped/scripts/build-profile.mjs --upload
```

- With no `--pick`, the payload holds no quotes.

- The script adds the global git user name (`git config --global user.name`) to the payload as `ownerName`. A machine with no name uploads none.
- The first upload sends `POST /api/profiles`. The site answers a slug and an upload token.
- The script saves the slug and the token in `reyz-wrapped/uploads.json` in the user config folder: `$XDG_CONFIG_HOME` or `~/.config`, and `%APPDATA%` on Windows.
- The script writes each file to a new file and renames it, so a stopped run never leaves half a file. On macOS and Linux it sets mode 0600 on the file and 0700 on the folder each time. On Windows the mode has no effect, and the ACL of `%APPDATA%` protects the file.
- A broken `uploads.json` stops the upload with a message to delete it. A broken sample asks for a new `--sample`.
- A later upload sends `PUT /api/profiles/<slug>` with the saved token, so the same link updates. When the site no longer holds the profile, the script makes a new one.
- The script prints the story link, `https://wrapped.reyz.ai/s/<slug>`, and the owner name. It never prints the upload token, so the token stays out of the agent transcript.
- Set `REYZ_WRAPPED_ORIGIN` to upload to another site, such as staging. The file keeps one profile for each origin, so a token never goes to another origin.
- Another origin must use HTTPS. Plain HTTP works only on `localhost`, `127.0.0.1` and `[::1]`. The script names the other origin on stderr, because the consent text names wrapped.reyz.ai.
- The upload follows no redirect, so a redirect never sends the profile to another host.
- The script takes only a slug and a token in base64url from the site. A slug of another shape never reaches the output.
- A network error names its cause, such as `ENOTFOUND`. Node.js reads `HTTPS_PROXY` only when `NODE_USE_ENV_PROXY=1` is set, from Node.js 22.21 and 24.5. When a proxy variable is set, the error says so, or says that this Node.js version ignores the variables.
