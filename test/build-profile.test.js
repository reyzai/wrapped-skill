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
const MISSING = `${FIXTURES}missing`;

const SCHEMA = JSON.parse(
  await readFile(new URL('../schema/profile.schema.json', import.meta.url)),
);

// Istanbul keeps UTC+3 all year, so a UTC bucket lands three hours off. The test then fails.
const TIME_ZONE = 'Europe/Istanbul';

const EMPTY_PROFILE = {
  activeDays: 0,
  claudeCode: {
    activeDays: 0,
    commands: { distinctNames: 0, top: [], uses: 0 },
    models: { distinctNames: 0, top: [], uses: 0 },
    promptHistoryPeriod: null,
    prompts: 0,
    promptsByHour: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    sessions: 0,
    skills: { distinctNames: 0, top: [], uses: 0 },
    tokens: { cacheCreationInput: 0, cacheReadInput: 0, input: 0, output: 0 },
    transcriptPeriod: null,
  },
  schemaVersion: '1.2.0',
};

const runScript = promisify(execFile);

async function buildProfile(claudeConfigDir, codexHome = MISSING) {
  const { stdout } = await runScript(process.execPath, [SCRIPT], {
    env: { CLAUDE_CONFIG_DIR: claudeConfigDir, CODEX_HOME: codexHome, TZ: TIME_ZONE },
  });

  return JSON.parse(stdout);
}

async function createTempDir(context) {
  const tempDir = await mkdtemp(join(tmpdir(), 'wrapped-'));

  context.after(() => rm(tempDir, { force: true, recursive: true }));

  return tempDir;
}

async function writePromptHistory(claudeConfigDir, displays) {
  const entries = displays.map((display) => JSON.stringify({ display, timestamp: 1790834400000 }));

  await writeFile(join(claudeConfigDir, 'history.jsonl'), `${entries.join('\n')}\n`);
}

test('counts the sessions, the prompts and the active days', async () => {
  const { claudeCode } = await buildProfile(`${FIXTURES}history`);

  assert.equal(claudeCode.sessions, 2);
  assert.equal(claudeCode.prompts, 6);
  assert.equal(claudeCode.activeDays, 4);
});

test('counts a slash command with text after it as a prompt too', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, ['/review src/cart.ts', '/clear', '/clear   ']);

  const { claudeCode } = await buildProfile(claudeConfigDir);

  assert.equal(claudeCode.prompts, 1);
  assert.deepEqual(claudeCode.commands.top, [
    { name: 'clear', uses: 2 },
    { name: 'review', uses: 1 },
  ]);
});

test('buckets the prompts by the hour of the local time zone', async () => {
  const { claudeCode } = await buildProfile(`${FIXTURES}history`);

  assert.deepEqual(
    claudeCode.promptsByHour,
    [1, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0],
  );
});

test('spans the prompt history and the transcripts in two periods', async () => {
  const { claudeCode } = await buildProfile(`${FIXTURES}history`);

  assert.deepEqual(claudeCode.promptHistoryPeriod, { end: '2026-10-03', start: '2026-09-30' });
  assert.deepEqual(claudeCode.transcriptPeriod, { end: '2026-10-02', start: '2026-09-30' });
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

test('lists the skills that the agent called or the developer typed, once each', async () => {
  const { claudeCode } = await buildProfile(`${FIXTURES}history`);

  assert.deepEqual(claudeCode.skills, {
    distinctNames: 2,
    top: [
      { name: 'tdd', uses: 4 },
      { name: 'code-review', uses: 1 },
    ],
    uses: 5,
  });
});

test('lists the commands the developer typed, without the skills', async () => {
  const { claudeCode } = await buildProfile(`${FIXTURES}history`);

  assert.deepEqual(claudeCode.commands, {
    distinctNames: 2,
    top: [
      { name: 'clear', uses: 2 },
      { name: 'review', uses: 1 },
    ],
    uses: 3,
  });
});

test('ranks the Claude Code models by their assistant messages, once each', async () => {
  const { claudeCode } = await buildProfile(`${FIXTURES}history`);

  assert.deepEqual(claudeCode.models, {
    distinctNames: 2,
    top: [
      { name: 'claude-opus-4-5', uses: 4 },
      { name: 'claude-sonnet-4-5', uses: 1 },
    ],
    uses: 5,
  });
});

test('ranks at most ten names, with a tie in name order', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const names = ['zoom', 'agents', 'clear', 'model', 'help', 'init', 'cost', 'diff', 'exit', 'mcp'];

  await writePromptHistory(
    claudeConfigDir,
    [...names, 'zoom', 'zoom', 'agents', 'review'].map((name) => `/${name}`),
  );

  const { claudeCode } = await buildProfile(claudeConfigDir);

  assert.deepEqual(claudeCode.commands, {
    distinctNames: 11,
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

test('keeps at most 1000 distinct names and ignores the next ones', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const displays = Array.from({ length: 1001 }, (_, index) => `/command-${index}`);

  await writePromptHistory(claudeConfigDir, displays);

  const { claudeCode } = await buildProfile(claudeConfigDir);

  assert.equal(claudeCode.commands.distinctNames, 1000);
  assert.equal(claudeCode.commands.uses, 1000);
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

test('reads the history beside a stray file in the projects folder', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await cp(`${FIXTURES}history`, claudeConfigDir, { recursive: true });
  await writeFile(join(claudeConfigDir, 'projects', '.DS_Store'), '');
  await writeFile(join(claudeConfigDir, 'projects', '-home-dev-shop', 'notes.txt'), '');

  const { claudeCode } = await buildProfile(claudeConfigDir);

  assert.equal(claudeCode.sessions, 2);
});

test('skips a line longer than 32 MiB and counts the next line', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, ['a'.repeat(33 * 1024 * 1024), 'fix the login bug']);

  const { claudeCode } = await buildProfile(claudeConfigDir);

  assert.equal(claudeCode.prompts, 1);
});

test('writes the profile to the output path and nothing to stdout', async (context) => {
  const output = join(await createTempDir(context), 'profile.json');

  const { stdout } = await runScript(process.execPath, [SCRIPT, '--output', output], {
    env: { CLAUDE_CONFIG_DIR: `${FIXTURES}empty`, CODEX_HOME: MISSING, TZ: TIME_ZONE },
  });

  const profile = JSON.parse(await readFile(output, 'utf8'));

  assert.equal(stdout, '');
  assert.deepEqual(profile, EMPTY_PROFILE);
});

test('answers profiles that the schema accepts', async () => {
  const validate = addFormats(new Ajv2020({ strict: true })).compile(SCHEMA);

  const machines = [
    [`${FIXTURES}history`, MISSING],
    [`${FIXTURES}malformed`, MISSING],
    [`${FIXTURES}empty`, MISSING],
    [MISSING, `${FIXTURES}codex`],
    [`${FIXTURES}history`, `${FIXTURES}codex`],
  ];

  for (const [claudeConfigDir, codexHome] of machines) {
    const profile = await buildProfile(claudeConfigDir, codexHome);

    assert.ok(validate(profile), JSON.stringify(validate.errors));
  }
});

test('gives a profile with no Claude Code block on a machine with only Codex CLI history', async () => {
  const profile = await buildProfile(MISSING, `${FIXTURES}codex`);

  assert.deepEqual(Object.keys(profile).toSorted(), ['activeDays', 'codex', 'schemaVersion']);
  assert.equal(profile.activeDays, 3);
});

test('counts the Codex CLI prompts and active days by the Claude Code rules', async () => {
  const { codex } = await buildProfile(MISSING, `${FIXTURES}codex`);

  assert.equal(codex.prompts, 4);
  assert.equal(codex.activeDays, 3);
  assert.deepEqual(
    codex.promptsByHour,
    [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  );
});

test('spans the Codex CLI prompt history and the session files in two periods', async () => {
  const { codex } = await buildProfile(MISSING, `${FIXTURES}codex`);

  assert.deepEqual(codex.promptHistoryPeriod, { end: '2026-10-04', start: '2026-10-01' });
  assert.deepEqual(codex.transcriptPeriod, { end: '2026-10-03', start: '2026-10-01' });
});

test('counts the Codex CLI sessions that got a model response, with their subagent and internal threads', async () => {
  const { codex } = await buildProfile(MISSING, `${FIXTURES}codex`);

  assert.equal(codex.sessions, 2);
});

test('adds the last token total of each Codex CLI thread, with the cache split out', async () => {
  const { codex } = await buildProfile(MISSING, `${FIXTURES}codex`);

  assert.deepEqual(codex.tokens, {
    cacheCreationInput: 100,
    cacheReadInput: 2100,
    input: 1540,
    output: 182,
  });
});

test('ranks the Codex CLI models by their responses', async () => {
  const { codex } = await buildProfile(MISSING, `${FIXTURES}codex`);

  assert.deepEqual(codex.models, {
    distinctNames: 3,
    top: [
      { name: 'gpt-5.6-sol', uses: 3 },
      { name: 'gpt-5.6-luna', uses: 1 },
      { name: 'gpt-6-astra', uses: 1 },
    ],
    uses: 5,
  });
});

test('sends no command or skill ranking for Codex CLI, whose history holds none', async () => {
  const { codex } = await buildProfile(MISSING, `${FIXTURES}codex`);

  assert.equal(Object.hasOwn(codex, 'commands'), false);
  assert.equal(Object.hasOwn(codex, 'skills'), false);
});

test('gives one profile with both agents and counts a shared active day once', async () => {
  const profile = await buildProfile(`${FIXTURES}history`, `${FIXTURES}codex`);

  assert.equal(profile.claudeCode.activeDays, 4);
  assert.equal(profile.codex.activeDays, 3);
  assert.equal(profile.activeDays, 5);
});
