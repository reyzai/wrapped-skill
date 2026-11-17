import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test('the skill folder holds a SKILL.md named wrapped', async () => {
  const skill = await readFile(new URL('../skills/wrapped/SKILL.md', import.meta.url), 'utf8');

  assert.match(skill, /^---\nname: wrapped\ndescription: .+\n---\n/);
});
