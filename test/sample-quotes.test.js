import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const SCRIPT = new URL('../skills/wrapped/scripts/build-profile.mjs', import.meta.url).pathname;

const runScript = promisify(execFile);

// A sample of a few lines takes well under a second. A slow regex takes minutes.
const SAMPLE_TIMEOUT_MS = 5000;

async function createMachine(context) {
  const home = await mkdtemp(join(tmpdir(), 'wrapped-sample-'));

  context.after(() => rm(home, { force: true, recursive: true }));

  return {
    claudeConfigDir: home,
    configHome: join(home, 'config'),
    samplePath: join(home, 'config', 'reyz-wrapped', 'sample.json'),
  };
}

async function writePromptHistory(machine, entries) {
  const lines = entries.map((entry, index) =>
    JSON.stringify({ pastedContents: {}, timestamp: 1790834400000 + index * 60_000, ...entry }),
  );

  await writeFile(join(machine.claudeConfigDir, 'history.jsonl'), `${lines.join('\n')}\n`);
}

async function sample(machine) {
  const { stdout } = await runScript(process.execPath, [SCRIPT, '--sample'], {
    env: { CLAUDE_CONFIG_DIR: machine.claudeConfigDir, XDG_CONFIG_HOME: machine.configHome },
    timeout: SAMPLE_TIMEOUT_MS,
  });

  return stdout;
}

async function sampleTwiceTyped(context, prompt) {
  const machine = await createMachine(context);

  await writePromptHistory(machine, [{ display: prompt }, { display: prompt }]);

  return { machine, stdout: await sample(machine) };
}

test('never shows or saves a prompt that holds a key', async (context) => {
  const key = ['ghp', '_', 'a1B2'.repeat(9)].join('');
  const { machine, stdout } = await sampleTwiceTyped(context, `use ${key} now`);

  const saved = await readFile(machine.samplePath, 'utf8');

  assert.equal(stdout, 'No candidate quotes.\n');
  assert.ok(!saved.includes(key));
});

test('shows a prompt with its masks', async (context) => {
  const { stdout } = await sampleTwiceTyped(context, 'mail dev@example.com about it');

  assert.equal(stdout, 'Repeated prompts:\n1. (typed 2 times) mail [email] about it\n');
});

test('counts the uses of a prompt as the repeated prompts count does', async (context) => {
  const machine = await createMachine(context);
  const pastedContents = { 1: { content: 'notes', id: 1, type: 'text' } };

  await writePromptHistory(machine, [
    { display: 'fix it' },
    { display: 'fix it', pastedContents },
    { display: 'Fix  it' },
  ]);

  assert.equal(await sample(machine), 'Repeated prompts:\n1. (typed 3 times) Fix it\n');
});

test('keeps a harmless prompt as typed', async (context) => {
  const { stdout } = await sampleTwiceTyped(context, 'Make  the tests green');

  assert.equal(stdout, 'Repeated prompts:\n1. (typed 2 times) Make the tests green\n');
});

test('shows no bare exit as a repeated prompt', async (context) => {
  const { stdout } = await sampleTwiceTyped(context, 'exit');

  assert.equal(stdout, 'No candidate quotes.\n');
});

test('samples a long shouted prompt that ends in lower case in time', async (context) => {
  const machine = await createMachine(context);

  await writePromptHistory(machine, [{ display: `${'STOP '.repeat(15)}ok` }]);

  assert.equal(await sample(machine), 'No candidate quotes.\n');
});

test('drops a prompt that came with pasted contents', async (context) => {
  const machine = await createMachine(context);
  const pastedContents = { 1: { content: 'notes', id: 1, type: 'text' } };

  await writePromptHistory(machine, [
    { display: 'read this', pastedContents },
    { display: 'read this', pastedContents },
  ]);

  assert.equal(await sample(machine), 'No candidate quotes.\n');
});

test('samples the ten most repeated prompts and the ten newest frustrated ones', async (context) => {
  const machine = await createMachine(context);
  const repeated = Array.from({ length: 11 }, (_, index) => `repeat number ${index}`);
  const frustrated = Array.from({ length: 11 }, (_, index) => `why ${index}?!`);

  const displays = [
    ...repeated.flatMap((prompt, index) => Array.from({ length: index + 2 }, () => prompt)),
    ...frustrated,
    'WHY IS THIS RED',
    'this damn test again',
    '/clear',
    '/clear',
    '!ls',
    '!ls',
  ];

  await writePromptHistory(
    machine,
    displays.map((display) => ({ display })),
  );

  const stdout = await sample(machine);

  assert.equal(
    stdout,
    [
      'Repeated prompts:',
      '1. (typed 12 times) repeat number 10',
      '2. (typed 11 times) repeat number 9',
      '3. (typed 10 times) repeat number 8',
      '4. (typed 9 times) repeat number 7',
      '5. (typed 8 times) repeat number 6',
      '6. (typed 7 times) repeat number 5',
      '7. (typed 6 times) repeat number 4',
      '8. (typed 5 times) repeat number 3',
      '9. (typed 4 times) repeat number 2',
      '10. (typed 3 times) repeat number 1',
      'Frustrated prompts:',
      '11. this damn test again',
      '12. WHY IS THIS RED',
      '13. why 10?!',
      '14. why 9?!',
      '15. why 8?!',
      '16. why 7?!',
      '17. why 6?!',
      '18. why 5?!',
      '19. why 4?!',
      '20. why 3?!',
      '',
    ].join('\n'),
  );
});
