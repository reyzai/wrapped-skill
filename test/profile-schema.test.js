import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  MAX_OWNER_NAME_LENGTH,
  MAX_TOP_NAMES,
  MODEL_VENDOR_PATTERN,
  NAME_PATTERN,
  OTHER_MODELS,
  SCHEMA_VERSION,
} from '../skills/wrapped/scripts/build-profile.mjs';

const SCHEMA = JSON.parse(
  await readFile(new URL('../schema/profile.schema.json', import.meta.url)),
);

const validate = addFormats(new Ajv2020({ strict: true })).compile(SCHEMA);

const PROFILE = {
  activeDays: 3,
  claudeCode: {
    activeDays: 2,
    commands: { distinctNames: 1, top: [{ name: 'clear', uses: 2 }], uses: 2 },
    models: { distinctNames: 1, top: [{ name: 'claude-opus-4-5', uses: 7 }], uses: 7 },
    promptHistoryPeriod: { end: '2026-10-03', start: '2026-09-30' },
    prompts: 4,
    promptsByHour: [1, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    sessions: 2,
    skills: { distinctNames: 1, top: [{ name: 'anthropic-skills:docx', uses: 3 }], uses: 3 },
    tokens: { cacheCreationInput: 450, cacheReadInput: 6900, input: 118, output: 300 },
    transcriptPeriod: { end: '2026-10-02', start: '2026-10-01' },
  },
  codex: {
    activeDays: 2,
    models: { distinctNames: 1, top: [{ name: 'gpt-5.6-sol', uses: 4 }], uses: 4 },
    promptHistoryPeriod: { end: '2026-10-04', start: '2026-10-01' },
    prompts: 3,
    promptsByHour: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    sessions: 2,
    tokens: { cacheCreationInput: 0, cacheReadInput: 2100, input: 1500, output: 180 },
    transcriptPeriod: { end: '2026-10-03', start: '2026-10-01' },
  },
  ownerName: 'Ada Lovelace',
  schemaVersion: '1.2.0',
};

function withSkillName(name) {
  const skills = { distinctNames: 1, top: [{ name, uses: 1 }], uses: 1 };

  return { ...PROFILE, claudeCode: { ...PROFILE.claudeCode, skills } };
}

test('accepts a complete profile', () => {
  assert.ok(validate(PROFILE), JSON.stringify(validate.errors));
});

test('accepts a 1.0.0 profile with no owner name', () => {
  const { activeDays: _activeDays, codex: _codex, ownerName: _ownerName, ...profile } = PROFILE;
  const { models: _models, ...claudeCode } = PROFILE.claudeCode;

  assert.ok(
    validate({ ...profile, claudeCode, schemaVersion: '1.0.0' }),
    JSON.stringify(validate.errors),
  );
});

test('accepts a profile with only the Codex CLI block', () => {
  const { claudeCode: _claudeCode, ...profile } = PROFILE;

  assert.ok(validate(profile), JSON.stringify(validate.errors));
});

test('refuses a profile with no agent block', () => {
  const { claudeCode: _claudeCode, codex: _codex, ...profile } = PROFILE;

  assert.equal(validate(profile), false);
});

test('refuses a command or skill ranking in the Codex CLI block', () => {
  const ranking = { distinctNames: 1, top: [{ name: 'review', uses: 1 }], uses: 1 };

  assert.equal(validate({ ...PROFILE, codex: { ...PROFILE.codex, commands: ranking } }), false);
  assert.equal(validate({ ...PROFILE, codex: { ...PROFILE.codex, skills: ranking } }), false);
});

function withCodexModelName(name) {
  const models = { distinctNames: 1, top: [{ name, uses: 1 }], uses: 1 };

  return { ...PROFILE, codex: { ...PROFILE.codex, models } };
}

test('accepts the model names of known vendors and the other group', () => {
  for (const name of ['claude-opus-4-5', 'gpt-5.6-sol', 'o3', 'codex-auto-review', 'other']) {
    assert.ok(validate(withCodexModelName(name)), name);
  }
});

test('refuses a model name of no known vendor or with free text', () => {
  assert.equal(validate(withCodexModelName('acme-deploy-7')), false);
  assert.equal(validate(withCodexModelName('gpt my model')), false);
  assert.equal(validate(withCodexModelName('others')), false);
});

test('refuses an owner name that is empty, too long or holds a control character', () => {
  assert.equal(validate({ ...PROFILE, ownerName: '' }), false);
  assert.equal(validate({ ...PROFILE, ownerName: 'a'.repeat(MAX_OWNER_NAME_LENGTH + 1) }), false);
  assert.equal(validate({ ...PROFILE, ownerName: 'Ada\nLovelace' }), false);
});

test('refuses a field that the schema does not name', () => {
  const profile = { ...PROFILE, claudeCode: { ...PROFILE.claudeCode, prompt: 'fix the bug' } };

  assert.equal(validate(profile), false);
});

test('refuses a skill name that holds free text or a path', () => {
  assert.equal(validate(withSkillName('see the keys')), false);
  assert.equal(validate(withSkillName('home/dev/keys')), false);
});

test('refuses a period day that is not a calendar date', () => {
  const transcriptPeriod = { end: '2026-10-03T08:00:00Z', start: '2026-09-30' };
  const profile = { ...PROFILE, claudeCode: { ...PROFILE.claudeCode, transcriptPeriod } };

  assert.equal(validate(profile), false);
});

test('agrees with the script on the version, the name pattern and the caps', () => {
  assert.ok(SCHEMA.properties.schemaVersion.enum.includes(SCHEMA_VERSION));
  assert.ok(SCHEMA.$id.endsWith(`/${SCHEMA_VERSION}.json`), SCHEMA.$id);
  assert.equal(SCHEMA.$defs.name.pattern, NAME_PATTERN.source);
  assert.equal(SCHEMA.$defs.modelName.pattern, `${MODEL_VENDOR_PATTERN.source}|^${OTHER_MODELS}$`);
  assert.equal(SCHEMA.$defs.ranking.properties.top.maxItems, MAX_TOP_NAMES);
  assert.equal(SCHEMA.properties.ownerName.maxLength, MAX_OWNER_NAME_LENGTH);
});
