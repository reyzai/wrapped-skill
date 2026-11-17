import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const SCRIPT = new URL('../skills/wrapped/scripts/build-profile.mjs', import.meta.url).pathname;
const FIXTURES = new URL('fixtures/', import.meta.url).pathname;
const SCHEMA = JSON.parse(
  await readFile(new URL('../schema/profile.schema.json', import.meta.url)),
);

// Istanbul keeps UTC+3 all year, so a UTC bucket lands three hours off and fails the test.
const TIME_ZONE = 'Europe/Istanbul';

const EMPTY_PROFILE = {
  claudeCode: {
    activeDays: 0,
    commands: { distinct: 0, top: [], uses: 0 },
    prompts: 0,
    promptsByHour: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    sessions: 0,
    skills: { distinct: 0, top: [], uses: 0 },
    tokens: { cacheCreationInput: 0, cacheReadInput: 0, input: 0, output: 0 },
  },
  period: null,
  schemaVersion: '1.0.0',
};

const runScript = promisify(execFile);

async function buildProfile(claudeConfigDir) {
  const { stdout } = await runScript(process.execPath, [SCRIPT], {
    env: { CLAUDE_CONFIG_DIR: claudeConfigDir, TZ: TIME_ZONE },
  });

  return JSON.parse(stdout);
}

async function createTempDir(context) {
  const tempDir = await mkdtemp(join(tmpdir(), 'wrapped-'));

  context.after(() => rm(tempDir, { force: true, recursive: true }));

  return tempDir;
}

test('counts the sessions, the prompts and the active days', async () => {
  const { claudeCode } = await buildProfile(`${FIXTURES}history`);

  assert.equal(claudeCode.sessions, 2);
  assert.equal(claudeCode.prompts, 4);
  assert.equal(claudeCode.activeDays, 2);
});

test('buckets the prompts by the hour of the local time zone', async () => {
  const { claudeCode } = await buildProfile(`${FIXTURES}history`);

  assert.deepEqual(
    claudeCode.promptsByHour,
    [1, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  );
});

test('spans the period from the first to the last local day of any record', async () => {
  const { period } = await buildProfile(`${FIXTURES}history`);

  assert.deepEqual(period, { end: '2026-10-03', start: '2026-09-30' });
});

test('adds the final token usage of each assistant message once per session', async () => {
  const { claudeCode } = await buildProfile(`${FIXTURES}history`);

  assert.deepEqual(claudeCode.tokens, {
    cacheCreationInput: 450,
    cacheReadInput: 6900,
    input: 118,
    output: 300,
  });
});

test('lists the skills the agent called once per call, the most used first', async () => {
  const { claudeCode } = await buildProfile(`${FIXTURES}history`);

  assert.deepEqual(claudeCode.skills, {
    distinct: 2,
    top: [
      { name: 'tdd', uses: 3 },
      { name: 'code-review', uses: 1 },
    ],
    uses: 4,
  });
});

test('lists the commands the developer typed, the most used first', async () => {
  const { claudeCode } = await buildProfile(`${FIXTURES}history`);

  assert.deepEqual(claudeCode.commands, {
    distinct: 2,
    top: [
      { name: 'clear', uses: 2 },
      { name: 'review', uses: 1 },
    ],
    uses: 3,
  });
});

test('skips a malformed line and counts the lines around it', async () => {
  const { claudeCode } = await buildProfile(`${FIXTURES}malformed`);

  assert.equal(claudeCode.sessions, 1);
  assert.equal(claudeCode.prompts, 2);
  assert.equal(claudeCode.skills.uses, 0);
  assert.deepEqual(claudeCode.tokens, {
    cacheCreationInput: 33,
    cacheReadInput: 44,
    input: 11,
    output: 27,
  });
});

test('answers an empty profile for an empty history', async () => {
  const profile = await buildProfile(`${FIXTURES}empty`);

  assert.deepEqual(profile, EMPTY_PROFILE);
});

test('answers an empty profile when the Claude Code folder is missing', async () => {
  const profile = await buildProfile(`${FIXTURES}missing`);

  assert.deepEqual(profile, EMPTY_PROFILE);
});

test('skips a line longer than 32 MiB and counts the next line', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const longPrompt = { display: 'a'.repeat(33 * 1024 * 1024), timestamp: 1790834400000 };
  const shortPrompt = { display: 'fix the login bug', timestamp: 1790838000000 };

  await writeFile(
    join(claudeConfigDir, 'history.jsonl'),
    `${JSON.stringify(longPrompt)}\n${JSON.stringify(shortPrompt)}\n`,
  );

  const { claudeCode } = await buildProfile(claudeConfigDir);

  assert.equal(claudeCode.prompts, 1);
});

test('writes the profile to the output path and nothing to stdout', async (context) => {
  const output = join(await createTempDir(context), 'profile.json');

  const { stdout } = await runScript(process.execPath, [SCRIPT, '--output', output], {
    env: { CLAUDE_CONFIG_DIR: `${FIXTURES}empty`, TZ: TIME_ZONE },
  });

  const profile = JSON.parse(await readFile(output, 'utf8'));

  assert.equal(stdout, '');
  assert.deepEqual(profile, EMPTY_PROFILE);
});

test('answers profiles that the schema accepts', async () => {
  const validate = addFormats(new Ajv2020({ strict: true })).compile(SCHEMA);

  for (const fixture of ['history', 'malformed', 'empty']) {
    const profile = await buildProfile(`${FIXTURES}${fixture}`);

    assert.ok(validate(profile), JSON.stringify(validate.errors));
  }
});

test('stamps the schema version that the schema $id names', async () => {
  const { schemaVersion } = await buildProfile(`${FIXTURES}empty`);

  assert.ok(SCHEMA.$id.endsWith(`/${schemaVersion}.json`), SCHEMA.$id);
});

test('reads the history beside a stray file in the projects folder', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await cp(`${FIXTURES}history`, claudeConfigDir, { recursive: true });
  await writeFile(join(claudeConfigDir, 'projects', '.DS_Store'), '');

  const { claudeCode } = await buildProfile(claudeConfigDir);

  assert.equal(claudeCode.sessions, 2);
});

test('ranks at most ten names, with a tie in name order', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const names = ['zoom', 'agents', 'clear', 'model', 'help', 'init', 'cost', 'diff', 'exit', 'mcp'];

  const typed = [...names, 'zoom', 'zoom', 'agents', 'review'].map((name) =>
    JSON.stringify({ display: `/${name}`, timestamp: 1790834400000 }),
  );

  await writeFile(join(claudeConfigDir, 'history.jsonl'), `${typed.join('\n')}\n`);

  const { claudeCode } = await buildProfile(claudeConfigDir);

  assert.deepEqual(claudeCode.commands, {
    distinct: 11,
    top: [
      { name: 'zoom', uses: 3 },
      { name: 'agents', uses: 2 },
      { name: 'clear', uses: 1 },
      { name: 'cost', uses: 1 },
      { name: 'diff', uses: 1 },
      { name: 'exit', uses: 1 },
      { name: 'help', uses: 1 },
      { name: 'init', uses: 1 },
      { name: 'mcp', uses: 1 },
      { name: 'model', uses: 1 },
    ],
    uses: 14,
  });
});
