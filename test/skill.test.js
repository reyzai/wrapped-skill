import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test('the skill folder holds a SKILL.md named wrapped', async () => {
  const skill = await readFile(new URL('../skills/wrapped/SKILL.md', import.meta.url), 'utf8');

  assert.match(skill, /^---\nname: wrapped\ndescription: .+\n---\n/);
});

test('the consent text names each history that the script reads', async () => {
  const skill = await readFile(new URL('../skills/wrapped/SKILL.md', import.meta.url), 'utf8');
  const consent = skill.slice(skill.indexOf('## 1.'), skill.indexOf('## 2.'));

  for (const history of [
    '~/.claude/history.jsonl',
    '~/.claude/projects/',
    '~/.codex/history.jsonl',
    '~/.codex/sessions/',
    '~/.codex/archived_sessions/',
    '~/Library/Application Support/Claude/local-agent-mode-sessions/',
    '`conversations.json` of a claude.ai or a ChatGPT data export',
  ]) {
    assert.ok(consent.includes(history), history);
  }
});

test('the consent text names the typed shell commands and the edited files', async () => {
  const skill = await readFile(new URL('../skills/wrapped/SKILL.md', import.meta.url), 'utf8');
  const consent = skill.slice(skill.indexOf('## 1.'), skill.indexOf('## 2.'));

  assert.match(consent, /ten shell commands you typed most in bash mode/);
  assert.match(consent, /ten files it edited most/);
});

test('the upload step names the export flags and the delete rule for each temporary folder', async () => {
  const skill = await readFile(new URL('../skills/wrapped/SKILL.md', import.meta.url), 'utf8');
  const upload = skill.slice(skill.indexOf('## 5.'), skill.indexOf('## 6.'));

  assert.match(upload, /--claude-chat-export <claude\.ai folder>/);
  assert.match(upload, /--chatgpt-export <ChatGPT folder>/);
  assert.match(
    upload,
    /Delete each temporary folder that you made in this step after the last run of this step, whatever its result\. Also delete it at any stop before that run/,
  );
});

test('the skill talks in the language of the request and keeps the quotes as typed', async () => {
  const skill = await readFile(new URL('../skills/wrapped/SKILL.md', import.meta.url), 'utf8');
  const language = skill.slice(skill.indexOf('## Language'), skill.indexOf('## 1.'));

  assert.match(language, /language of the request that started this skill/);
  assert.match(language, /Never translate a candidate quote/);
});

test('the consent step ends on a choice question with a "No" option', async () => {
  const skill = await readFile(new URL('../skills/wrapped/SKILL.md', import.meta.url), 'utf8');
  const consent = skill.slice(
    skill.indexOf('Then ask this choice question'),
    skill.indexOf('## 2.'),
  );

  assert.match(consent, /- Option "Yes, go on", with the description: /);
  assert.match(
    consent,
    /- Option "No", with the description: "Nothing is read and nothing is uploaded\."/,
  );
});

test('the chat export step recommends to go on without an export', async () => {
  const skill = await readFile(new URL('../skills/wrapped/SKILL.md', import.meta.url), 'utf8');
  const exports = skill.slice(skill.indexOf('## 2.'), skill.indexOf('## 3.'));

  assert.match(
    exports,
    /- Options: "Go on without it \(recommended\)" and "I have the zip file"\./,
  );
});

test('the quote step picks from both kinds and keeps the skip rules', async () => {
  const skill = await readFile(new URL('../skills/wrapped/SKILL.md', import.meta.url), 'utf8');
  const quotes = skill.slice(skill.indexOf('## 4.'), skill.indexOf('## 5.'));

  assert.match(quotes, /Pick from both kinds\./);
  assert.match(quotes, /It is no reason to skip one\. The skip rules below still apply\./);
  assert.match(
    quotes,
    /Skip a candidate with a slur, or with an insult aimed at a group of people\./,
  );
});
