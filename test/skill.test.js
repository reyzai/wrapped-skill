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

test('the consent text names the shell commands and the edited files', async () => {
  const skill = await readFile(new URL('../skills/wrapped/SKILL.md', import.meta.url), 'utf8');
  const consent = skill.slice(skill.indexOf('## 1.'), skill.indexOf('## 2.'));

  assert.match(consent, /ten shell commands it ran most/);
  assert.match(consent, /ten files it edited most/);
});

test('the skill deletes each unzipped export after the run', async () => {
  const skill = await readFile(new URL('../skills/wrapped/SKILL.md', import.meta.url), 'utf8');

  assert.match(skill, /--claude-chat-export <claude\.ai folder>/);
  assert.match(skill, /--chatgpt-export <ChatGPT folder>/);
  assert.match(skill, /Delete each export folder that you made in step 2/);
});

test('the skill talks in the language of the request and keeps the quotes as typed', async () => {
  const skill = await readFile(new URL('../skills/wrapped/SKILL.md', import.meta.url), 'utf8');
  const language = skill.slice(skill.indexOf('## Language'), skill.indexOf('## 1.'));

  assert.match(language, /language of the request that started this skill/);
  assert.match(language, /Never translate a candidate quote/);
});
