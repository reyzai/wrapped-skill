import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { runScript, SCRIPT } from './harness.js';

// A sample of a few lines takes well under a second. A slow regex takes minutes.
const SAMPLE_TIMEOUT_MS = 5000;

const NUMBER_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
];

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

async function runSample(machine, extraArgs = [], timeout = SAMPLE_TIMEOUT_MS) {
  const { stdout } = await runScript(process.execPath, [SCRIPT, '--sample', ...extraArgs], {
    env: {
      CLAUDE_CONFIG_DIR: machine.claudeConfigDir,
      HOME: machine.claudeConfigDir,
      XDG_CONFIG_HOME: machine.configHome,
    },
    timeout,
  });

  return stdout;
}

// Gives the candidates of every page without the page lines.
async function sample(machine, timeout = SAMPLE_TIMEOUT_MS) {
  const summary = await runSample(machine, [], timeout);

  if (summary.endsWith('No candidate quotes.\n')) {
    return 'No candidate quotes.\n';
  }

  const pageCount = summary.match(/^Page \d+: /gmu).length;
  const pages = [];

  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const page = await runSample(machine, ['--page', String(pageNumber)], timeout);

    pages.push(page.replace(/Page \d+ of \d+\.\n$/u, ''));
  }

  return pages.join('');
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
      'Prompts typed once:',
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

test('lists a calm prompt typed once under the prompts typed once', async (context) => {
  const machine = await createMachine(context);

  await writePromptHistory(machine, [{ display: 'make the login page load faster' }]);

  assert.equal(await sample(machine), 'Prompts typed once:\n1. make the login page load faster\n');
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

test('lists every repeated prompt by uses, then every prompt typed once, newest first', async (context) => {
  const machine = await createMachine(context);
  // A quote holds no digit, so the prompts differ by a number word.
  const repeated = NUMBER_WORDS.slice(0, 11).map((word) => `repeat number ${word}`);
  const typedOnce = NUMBER_WORDS.map((word) => `why ${word}?!`);

  const displays = [
    ...repeated.flatMap((prompt, index) => Array.from({ length: index + 2 }, () => prompt)),
    ...typedOnce,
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
      '1. (typed 12 times) repeat number ten',
      '2. (typed 11 times) repeat number nine',
      '3. (typed 10 times) repeat number eight',
      '4. (typed 9 times) repeat number seven',
      '5. (typed 8 times) repeat number six',
      '6. (typed 7 times) repeat number five',
      '7. (typed 6 times) repeat number four',
      '8. (typed 5 times) repeat number three',
      '9. (typed 4 times) repeat number two',
      '10. (typed 3 times) repeat number one',
      '11. (typed 2 times) repeat number zero',
      'Prompts typed once:',
      '12. this damn test again',
      '13. WHY IS THIS RED',
      '14. why eleven?!',
      '15. why ten?!',
      '16. why nine?!',
      '17. why eight?!',
      '18. why seven?!',
      '19. why six?!',
      '20. why five?!',
      '21. why four?!',
      '22. why three?!',
      '23. why two?!',
      '24. why one?!',
      '25. why zero?!',
      '',
    ].join('\n'),
  );
});

test('lists the newest prompt typed once after the quote pool is full', async (context) => {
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

  assert.equal(heading, 'Prompts typed once:');
  assert.equal(newest, '1. why is the newest one red');
});

test('never samples a prompt that the masks make longer than 1000 characters', async (context) => {
  const prompt = `mail ${Array.from({ length: 140 }, () => 'a@b.co').join(' ')} now`;
  const { stdout } = await sampleTwiceTyped(context, prompt);

  assert.equal(stdout, 'No candidate quotes.\n');
});

// Spells each digit of an index as a word, such as `one two` for 12. A quote holds no digit.
function toNumberWords(index) {
  return [...String(index)].map((digit) => NUMBER_WORDS[Number(digit)]).join(' ');
}

// Each prompt is about 200 characters long, so a page of 25 000 characters holds about 125 of them.
async function writeLongPrompts(machine, count) {
  const prompts = Array.from(
    { length: count },
    (_, index) => `prompt ${toNumberWords(index)} ${'why is this red again '.repeat(8).trim()}`,
  );

  await writePromptHistory(
    machine,
    prompts.map((display) => ({ display })),
  );

  return prompts;
}

function listNumberedLines(page) {
  return page.split('\n').filter((line) => /^\d+\. /u.test(line));
}

function describeNumbers(page) {
  const numbers = listNumberedLines(page).map((line) => line.slice(0, line.indexOf('.')));

  return `${numbers[0]} to ${numbers.at(-1)}`;
}

test('names the numbers of each page, and prints each page of whole prompts with numbers across the pages', async (context) => {
  const machine = await createMachine(context);
  const prompts = await writeLongPrompts(machine, 450);

  const summary = await runSample(machine);
  const pages = [];

  for (const pageNumber of ['1', '2', '3', '4']) {
    pages.push(await runSample(machine, ['--page', pageNumber]));
  }

  const lines = pages.flatMap((page) => listNumberedLines(page));
  const expected = prompts.toReversed().map((prompt, index) => `${index + 1}. ${prompt}`);
  const plan = pages.map(
    (page, index) => `Page ${index + 1}: prompts typed once ${describeNumbers(page)}.`,
  );

  assert.match(summary, /^Owner name: [^\n]+\nMost used words:\n/u);
  assert.ok(summary.endsWith(`\nCandidate quote pages:\n${plan.join('\n')}\n`), summary);
  assert.deepEqual(lines, expected);
  assert.match(pages[1], /^Prompts typed once:\n/u);
  assert.match(pages[0], /\nPage 1 of 4\.\n$/u);
  assert.match(pages[3], /\nPage 4 of 4\.\n$/u);

  for (const page of pages) {
    const characters = listNumberedLines(page).join('\n').length;

    assert.ok(characters <= 25_000, `${characters} characters`);
  }
});

test('puts the repeated prompts and the prompts typed once on pages of their own', async (context) => {
  const machine = await createMachine(context);

  await writePromptHistory(machine, [
    { display: 'run the tests' },
    { display: 'run the tests' },
    { display: 'why is it red again' },
  ]);

  const summary = await runSample(machine);

  assert.ok(
    summary.endsWith(
      '\nCandidate quote pages:\nPage 1: repeated prompts 1 to 1.\nPage 2: prompts typed once 2 to 2.\n',
    ),
    summary,
  );
  assert.equal(
    await runSample(machine, ['--page', '1']),
    'Repeated prompts:\n1. (typed 2 times) run the tests\nPage 1 of 2.\n',
  );
  assert.equal(
    await runSample(machine, ['--page', '2']),
    'Prompts typed once:\n2. why is it red again\nPage 2 of 2.\n',
  );
});

test('prints a page from the saved sample and reads no history', async (context) => {
  const machine = await createMachine(context);

  await writeLongPrompts(machine, 200);
  await runSample(machine);

  const shown = await runSample(machine, ['--page', '2']);

  await rm(join(machine.claudeConfigDir, 'history.jsonl'));

  const reread = await runSample(machine, ['--page', '2']);

  assert.match(shown, /^Prompts typed once:\n\d+\. prompt /u);
  assert.equal(reread, shown);
});

for (const { message, name, page, saved } of [
  {
    message: /^The sample has no page 2\.\n$/u,
    name: 'a page past the sample',
    page: '2',
    saved: true,
  },
  {
    message: /^Name a page by its number, such as --page 2\.\n$/u,
    name: 'a page that is no number',
    page: '0',
    saved: true,
  },
  {
    message: /Run the script with --sample first\.\n$/u,
    name: 'a page with no saved sample',
    page: '1',
    saved: false,
  },
]) {
  test(`prints one error line for ${name}`, async (context) => {
    const machine = await createMachine(context);

    await writePromptHistory(machine, [{ display: 'make the login page load faster' }]);

    if (saved) {
      await runSample(machine);
    }

    await assert.rejects(runSample(machine, ['--page', page]), (error) => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, '');
      assert.match(error.stderr, message);

      return true;
    });
  });
}
