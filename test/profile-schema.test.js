import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const SCHEMA = JSON.parse(
  await readFile(new URL('../schema/profile.schema.json', import.meta.url)),
);
const validate = addFormats(new Ajv2020({ strict: true })).compile(SCHEMA);

const PROFILE = {
  claudeCode: {
    activeDays: 2,
    commands: { distinct: 1, top: [{ name: 'clear', uses: 2 }], uses: 2 },
    prompts: 4,
    promptsByHour: [1, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    sessions: 2,
    skills: { distinct: 1, top: [{ name: 'anthropic-skills:docx', uses: 3 }], uses: 3 },
    tokens: { cacheCreationInput: 450, cacheReadInput: 6900, input: 118, output: 300 },
  },
  period: { end: '2026-10-03', start: '2026-09-30' },
  schemaVersion: '1.0.0',
};

test('accepts a complete profile', () => {
  assert.ok(validate(PROFILE), JSON.stringify(validate.errors));
});

test('refuses a field that the schema does not name', () => {
  const profile = { ...PROFILE, claudeCode: { ...PROFILE.claudeCode, prompt: 'fix the bug' } };

  assert.equal(validate(profile), false);
});

test('refuses a skill name that holds free text', () => {
  const skills = { distinct: 1, top: [{ name: 'see /home/dev/keys', uses: 1 }], uses: 1 };
  const profile = { ...PROFILE, claudeCode: { ...PROFILE.claudeCode, skills } };

  assert.equal(validate(profile), false);
});

test('refuses a period day that is not a calendar date', () => {
  const profile = { ...PROFILE, period: { end: '2026-10-03T08:00:00Z', start: '2026-09-30' } };

  assert.equal(validate(profile), false);
});
