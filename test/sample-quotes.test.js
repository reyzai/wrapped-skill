import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { runScript, SCRIPT } from './harness.js';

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

async function sample(machine, timeout = SAMPLE_TIMEOUT_MS) {
  const { stdout } = await runScript(process.execPath, [SCRIPT, '--sample'], {
    env: {
      CLAUDE_CONFIG_DIR: machine.claudeConfigDir,
      HOME: machine.claudeConfigDir,
      XDG_CONFIG_HOME: machine.configHome,
    },
    timeout,
  });

  const [quoteSample] = stdout.split('Most used words:\n');

  return quoteSample;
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

test('counts a prompt in another case, end punctuation or a long letter run as the same prompt', async (context) => {
  const machine = await createMachine(context);

  await writePromptHistory(machine, [
    { display: 'okkkk' },
    { display: 'OK.' },
    { display: 'Ok' },
    { display: 'ok' },
  ]);

  assert.equal(await sample(machine), 'Repeated prompts:\n1. (typed 4 times) ok\n');
});

test('samples the typed prompts of a Claude Desktop session that the prompt history lacks', async (context) => {
  const machine = await createMachine(context);
  const projectDir = join(machine.claudeConfigDir, 'projects', '-work-shop');
  const image = {
    source: { data: 'iVBORw0KGgo=', media_type: 'image/png', type: 'base64' },
    type: 'image',
  };

  const messages = [
    [{ text: 'deploy the staging build', type: 'text' }],
    [{ text: 'deploy the staging build', type: 'text' }],
    [image, { text: 'fix the layout', type: 'text' }],
    [{ text: 'fix the layout', type: 'text' }],
    [image, { text: 'look at this screenshot', type: 'text' }],
    'make the chart colors calmer',
  ];

  const records = messages.map((content, index) =>
    JSON.stringify({
      entrypoint: 'claude-desktop',
      isSidechain: false,
      message: { content, role: 'user' },
      sessionId: 'desktop-session',
      timestamp: new Date(1790834400000 + index * 60_000).toISOString(),
      type: 'user',
    }),
  );

  await writePromptHistory(machine, []);
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, 'desktop-session.jsonl'), `${records.join('\n')}\n`);

  assert.equal(
    await sample(machine),
    [
      'Repeated prompts:',
      '1. (typed 2 times) fix the layout',
      '2. (typed 2 times) deploy the staging build',
      'Recent prompts:',
      '3. make the chart colors calmer',
      '',
    ].join('\n'),
  );
});

test('adds the uses of a Desktop session to the uses of the prompt history', async (context) => {
  const machine = await createMachine(context);
  const projectDir = join(machine.claudeConfigDir, 'projects', '-work-shop');

  const records = [0, 1, 2].map((index) =>
    JSON.stringify({
      entrypoint: 'claude-desktop',
      isSidechain: false,
      message: { content: 'run the release checks', role: 'user' },
      sessionId: 'desktop-session',
      timestamp: new Date(1790834400000 + index * 60_000).toISOString(),
      type: 'user',
    }),
  );

  await writePromptHistory(machine, [
    { display: 'run the release checks', sessionId: 'terminal-session' },
    { display: 'run the release checks', sessionId: 'terminal-session' },
  ]);
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, 'desktop-session.jsonl'), `${records.join('\n')}\n`);

  assert.equal(
    await sample(machine),
    'Repeated prompts:\n1. (typed 5 times) run the release checks\n',
  );
});

test('adds the uses of the Codex history and a Codex app thread to the uses of Claude Code', async (context) => {
  const machine = await createMachine(context);
  const codexHome = join(machine.claudeConfigDir, '.codex');
  const dayFolder = join(codexHome, 'sessions', '2026', '10', '01');

  const rollout = [
    {
      payload: { id: 'app-thread', originator: 'Codex Desktop', source: 'vscode' },
      timestamp: '2026-10-01T09:00:00Z',
      type: 'session_meta',
    },
    {
      payload: { message: 'run the release checks', type: 'user_message' },
      timestamp: '2026-10-01T09:01:00Z',
      type: 'event_msg',
    },
  ];

  await writePromptHistory(machine, [{ display: 'run the release checks' }]);
  await mkdir(dayFolder, { recursive: true });
  await writeFile(
    join(codexHome, 'history.jsonl'),
    `${JSON.stringify({ session_id: 'terminal', text: 'run the release checks', ts: 1790834500 })}\n`,
  );
  await writeFile(
    join(dayFolder, 'rollout-2026-10-01T12-00-00-app-thread.jsonl'),
    `${rollout.map((record) => JSON.stringify(record)).join('\n')}\n`,
  );

  assert.equal(
    await sample(machine),
    'Repeated prompts:\n1. (typed 3 times) run the release checks\n',
  );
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

test('samples a calm prompt typed once as a recent prompt', async (context) => {
  const machine = await createMachine(context);

  await writePromptHistory(machine, [{ display: 'make the login page load faster' }]);

  assert.equal(await sample(machine), 'Recent prompts:\n1. make the login page load faster\n');
});

test('ranks a long repeated prompt first when it has the most uses', async (context) => {
  const machine = await createMachine(context);
  const long =
    'please run the whole test suite again and tell me which of the checks still fail on this branch';

  await writePromptHistory(machine, [
    { display: long },
    { display: 'fix it' },
    { display: long },
    { display: 'fix it' },
    { display: long },
  ]);

  assert.equal(
    await sample(machine),
    `Repeated prompts:\n1. (typed 3 times) ${long}\n2. (typed 2 times) fix it\n`,
  );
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

test('samples every repeated prompt, the ten newest other ones and the short ones typed once', async (context) => {
  const machine = await createMachine(context);
  const repeated = Array.from({ length: 11 }, (_, index) => `repeat number ${index}`);
  const recent = Array.from({ length: 11 }, (_, index) => `why ${index}?!`);

  const displays = [
    ...repeated.flatMap((prompt, index) => Array.from({ length: index + 2 }, () => prompt)),
    ...recent,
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
      '11. (typed 2 times) repeat number 0',
      'Recent prompts:',
      '12. this damn test again',
      '13. WHY IS THIS RED',
      '14. why 10?!',
      '15. why 9?!',
      '16. why 8?!',
      '17. why 7?!',
      '18. why 6?!',
      '19. why 5?!',
      '20. why 4?!',
      '21. why 3?!',
      'Short prompts typed once:',
      '22. why 2?!',
      '23. why 1?!',
      '24. why 0?!',
      '',
    ].join('\n'),
  );
});

test('samples the newest prompts as recent after the quote pool is full', async (context) => {
  const machine = await createMachine(context);
  // A prompt with a paste fills the pool as a use, but it skips the scrub and has no word to count.
  // So the fill stays cheap.
  const oldPrompts = Array.from({ length: 100_000 }, (_, index) => ({
    display: String(index),
    pastedContents: { 1: { content: 'log', type: 'text' } },
  }));

  await writePromptHistory(machine, [...oldPrompts, { display: 'why is the newest one red' }]);

  // The script reads 100 000 lines here, which takes seconds on a busy CI runner.
  const [heading, newest] = (await sample(machine, 60_000)).split('\n');

  assert.equal(heading, 'Recent prompts:');
  assert.equal(newest, '1. why is the newest one red');
});

test('never samples a prompt that the masks make longer than 1000 characters', async (context) => {
  const prompt = `mail ${Array.from({ length: 140 }, () => 'a@b.co').join(' ')} now`;
  const { stdout } = await sampleTwiceTyped(context, prompt);

  assert.equal(stdout, 'No candidate quotes.\n');
});
