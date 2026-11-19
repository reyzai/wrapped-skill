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
