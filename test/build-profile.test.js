import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';

import { FIXTURES, MISSING, runScript, SCRIPT, TIME_ZONE, validateProfile } from './harness.js';

async function buildProfile(claudeConfigDir, codexHome = MISSING) {
  const { stdout } = await runScript(process.execPath, [SCRIPT], {
    env: {
      HOME: MISSING,
      CLAUDE_CONFIG_DIR: claudeConfigDir,
      CODEX_HOME: codexHome,
      TZ: TIME_ZONE,
    },
  });

  return JSON.parse(stdout);
}

async function createTempDir(context) {
  const tempDir = await mkdtemp(join(tmpdir(), 'wrapped-'));

  context.after(() => rm(tempDir, { force: true, recursive: true }));

  return tempDir;
}

function toJsonLines(records) {
  return `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;
}

const DAY_FOLDER = join('sessions', '2026', '10', '01');
const ARCHIVE_FOLDER = 'archived_sessions';

function toRolloutPath(codexHome, folder, threadId) {
  return join(codexHome, folder, `rollout-2026-10-01T12-00-00-${threadId}.jsonl`);
}

async function writeHistoryFile(path, content) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

async function writeRollout(codexHome, threadId, records) {
  await writeHistoryFile(toRolloutPath(codexHome, DAY_FOLDER, threadId), toJsonLines(records));
}

function toSessionMeta(threadId, originator) {
  return {
    payload: { id: threadId, originator, source: 'cli' },
    timestamp: '2026-10-01T09:00:00Z',
    type: 'session_meta',
  };
}

function toUserMessage(timestamp, message) {
  return { payload: { message, type: 'user_message' }, timestamp, type: 'event_msg' };
}

async function writeTranscript(claudeConfigDir, sessionPath, records) {
  const path = join(claudeConfigDir, 'projects', '-home-dev-shop', `${sessionPath}.jsonl`);

  await writeHistoryFile(path, toJsonLines(records));
}

function toTranscriptRecord(type, time) {
  const timestamp = `2026-10-01T${time}:00.000Z`;

  const message =
    type === 'assistant'
      ? {
          id: `msg-${time}`,
          model: 'claude-opus-4-5',
          usage: { input_tokens: 1, output_tokens: 1 },
        }
      : { content: 'go on', role: 'user' };

  return { isSidechain: false, message, timestamp, type };
}

function listTimesEveryTenMinutes(start, count) {
  return Array.from({ length: count }, (_, index) =>
    new Date(Date.parse(start) + index * 10 * 60_000).toISOString(),
  );
}

function toTokenCount(timestamp, totalTokens) {
  const usage = { input_tokens: totalTokens, output_tokens: 0, total_tokens: totalTokens };

  return {
    payload: { info: { last_token_usage: usage, total_token_usage: usage }, type: 'token_count' },
    timestamp,
    type: 'event_msg',
  };
}

// The typed commands and the prompt history share a session, so each command counts once.
const HISTORY_SESSION_ID = 'cli-session';

// Claude Code writes a command record in the transcript for each typed custom command.
async function writeTypedCommands(claudeConfigDir, commands) {
  const records = commands.map((command) => ({
    isSidechain: false,
    message: { content: `<command-name>${command}</command-name>`, role: 'user' },
    timestamp: '2026-10-01T09:00:00.000Z',
    type: 'user',
  }));

  await writeTranscript(claudeConfigDir, HISTORY_SESSION_ID, records);
}

async function writePromptHistory(claudeConfigDir, displays) {
  const entries = displays.map((display) =>
    JSON.stringify({ display, sessionId: HISTORY_SESSION_ID, timestamp: 1790834400000 }),
  );

  await writeFile(join(claudeConfigDir, 'history.jsonl'), `${entries.join('\n')}\n`);
}

test('counts the sessions, the prompts and the active days', async () => {
  const { claudeCode } = await buildProfile(`${FIXTURES}history`);

  assert.equal(claudeCode.sessions, 2);
  assert.equal(claudeCode.prompts, 6);
  assert.equal(claudeCode.activeDays, 4);
});

function toTypedRecord(timestamp, content, fields) {
  return {
    isSidechain: false,
    message: { content, role: 'user' },
    timestamp,
    type: 'user',
    ...fields,
  };
}

test('counts the typed prompts of a Claude Code session that history.jsonl does not hold', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const desktopFields = { entrypoint: 'claude-desktop' };

  await writeTranscript(claudeConfigDir, 'desktop-session', [
    toTypedRecord('2026-10-01T09:00:00Z', 'tidy the cart', desktopFields),
    toTypedRecord(
      '2026-10-01T09:01:00Z',
      [{ text: 'add a cart test', type: 'text' }],
      desktopFields,
    ),
    toTypedRecord(
      '2026-10-02T09:02:00Z',
      '<command-name>/review</command-name>\n<command-args>src/cart.ts</command-args>',
      desktopFields,
    ),
    toTypedRecord('2026-10-02T09:03:00Z', '<command-name>/clear</command-name>', desktopFields),
    toTypedRecord('2026-10-02T09:04:00Z', '<bash-input>git status</bash-input>', desktopFields),
    toTypedRecord(
      '2026-10-02T09:05:00Z',
      '<task-notification>done</task-notification>',
      desktopFields,
    ),
    toTypedRecord(
      '2026-10-02T09:06:00Z',
      [{ text: '[Request interrupted by user]', type: 'text' }],
      desktopFields,
    ),
    toTypedRecord(
      '2026-10-02T09:07:00Z',
      [{ content: 'ok', tool_use_id: 'toolu_1', type: 'tool_result' }],
      desktopFields,
    ),
    toTypedRecord('2026-10-02T09:08:00Z', 'Base directory for this skill', {
      ...desktopFields,
      isMeta: true,
    }),
    toTypedRecord('2026-10-02T09:09:00Z', 'This session is being continued', {
      ...desktopFields,
      isCompactSummary: true,
    }),
    toTypedRecord('2026-10-02T09:10:00Z', 'tidy the cart', { ...desktopFields, isSidechain: true }),
  ]);

  const profile = await buildProfile(claudeConfigDir);
  const { claudeCode } = profile;

  assert.equal(claudeCode.prompts, 3);
  assert.equal(claudeCode.activeDays, 2);
  assert.deepEqual(profile.topWords, [
    { uses: 2, word: 'cart' },
    { uses: 1, word: 'a' },
    { uses: 1, word: 'add' },
    { uses: 1, word: 'test' },
    { uses: 1, word: 'the' },
    { uses: 1, word: 'tidy' },
  ]);
  assert.deepEqual(profile.commands, {
    distinctNames: 2,
    top: [
      { name: 'clear', uses: 1 },
      { name: 'review', uses: 1 },
    ],
    uses: 2,
  });
});

test('reads a typed command with many argument tags that never close in time', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const openTags = '<command-args>'.repeat(60_000);

  await writeTranscript(claudeConfigDir, 'desktop-session', [
    toTypedRecord('2026-10-01T09:00:00Z', `<command-name>/review</command-name>${openTags}`),
    toTypedRecord(
      '2026-10-01T09:01:00Z',
      '<command-name>/review</command-name>\n<command-args>src/cart.ts</command-args>',
    ),
  ]);

  const started = performance.now();
  const profile = await buildProfile(claudeConfigDir);
  const elapsedMs = performance.now() - started;

  assert.equal(profile.claudeCode.prompts, 1);
  assert.ok(elapsedMs < 5000, `${elapsedMs} ms`);
});

test('counts the prompts of a Claude Code session that history.jsonl holds once', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writeFile(
    join(claudeConfigDir, 'history.jsonl'),
    toJsonLines([
      { display: 'fix the login bug', sessionId: 'cli-session', timestamp: 1790834400000 },
    ]),
  );

  await writeTranscript(claudeConfigDir, 'cli-session', [
    toTypedRecord('2026-10-01T06:00:00Z', 'fix the login bug', { entrypoint: 'cli' }),
  ]);

  const profile = await buildProfile(claudeConfigDir);
  const { claudeCode } = profile;

  assert.equal(claudeCode.prompts, 1);
  assert.equal(profile.repeatedPrompts, 0);
});

test('counts the session and the tokens of a programmatic Claude Code session, and no prompt', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const reply = { ...toTranscriptRecord('assistant', '09:02'), entrypoint: 'sdk-cli' };

  await writeTranscript(claudeConfigDir, 'sdk-session', [
    toTypedRecord('2026-10-01T09:00:00Z', 'review the cart', { entrypoint: 'sdk-py' }),
    toTypedRecord('2026-10-01T09:01:00Z', 'review the cart', { entrypoint: 'sdk-cli' }),
    reply,
  ]);

  const { claudeCode } = await buildProfile(claudeConfigDir);

  assert.equal(claudeCode.sessions, 1);
  assert.equal(claudeCode.tokens.output, 1);
  assert.equal(claudeCode.prompts, 0);
});

// Claude Desktop keeps a Claude Code config folder for each Cowork session and for its agent.
const COWORK_ORG_DIR = join(
  'Library',
  'Application Support',
  'Claude',
  'local-agent-mode-sessions',
  'account',
  'org',
);

test('counts the sessions, the tokens and the prompts of Claude Desktop Cowork', async (context) => {
  const home = await createTempDir(context);
  const orgDir = join(home, COWORK_ORG_DIR);
  const coworkFields = { entrypoint: 'local-agent' };
  const reply = { ...toTranscriptRecord('assistant', '09:02'), ...coworkFields };

  const sessionPath = join(orgDir, 'local_a', '.claude', 'projects', '-outputs', 'session-a.jsonl');
  const agentPath = join(orgDir, 'agent', 'local_ditto_b', '.claude', 'projects', '-b', 'b.jsonl');

  await writeHistoryFile(
    sessionPath,
    toJsonLines([toTypedRecord('2026-10-01T09:00:00Z', 'tidy the cart', coworkFields), reply]),
  );

  await writeHistoryFile(
    agentPath,
    toJsonLines([toTypedRecord('2026-10-02T09:00:00Z', 'plan the week', coworkFields), reply]),
  );

  await writeHistoryFile(join(orgDir, 'local_a', 'audit.jsonl'), toJsonLines([reply, reply]));

  const { stdout } = await runScript(process.execPath, [SCRIPT], {
    env: { HOME: home, CLAUDE_CONFIG_DIR: MISSING, CODEX_HOME: MISSING, TZ: TIME_ZONE },
  });

  const { claudeCode } = JSON.parse(stdout);

  assert.equal(claudeCode.sessions, 2);
  assert.equal(claudeCode.tokens.output, 2);
  assert.equal(claudeCode.prompts, 2);
});

test('counts a slash command with text after it as a prompt too', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, ['/review src/cart.ts', '/clear', '/clear   ']);

  const profile = await buildProfile(claudeConfigDir);
  const { claudeCode } = profile;

  assert.equal(claudeCode.prompts, 1);
  assert.deepEqual(profile.commands.top, [
    { name: 'clear', uses: 2 },
    { name: 'review', uses: 1 },
  ]);
});

test('counts no bare exit or quit as a prompt', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, ['exit', 'EXIT', '  quit\t', 'Quit', 'exit the loop']);

  const profile = await buildProfile(claudeConfigDir);
  const { claudeCode } = profile;

  assert.equal(claudeCode.prompts, 1);
  assert.equal(profile.repeatedPrompts, 0);
});

test('counts repeated prompts, and no prompt with please, thanks or a swear word that no agent marked', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, [
    'Fix the tests',
    'fix  the tests ',
    'fix the tests please',
    'thanks, that works',
    'Thank you!',
    'why the fuck is this red',
    'this is SHIT',
    'shitake mushrooms and a title',
    '/clear',
    '/clear',
    '!git status',
    '!git status',
  ]);

  const profile = await buildProfile(claudeConfigDir);

  assert.equal(profile.repeatedPrompts, 1);
  assert.equal(profile.promptsWithPlease, 0);
  assert.equal(profile.promptsWithThanks, 0);
  assert.equal(profile.promptsWithSwearWord, 0);
});

test('counts a prompt in another case, spacing, end punctuation, letter run or ASCII form as a repeat', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, ['ok', 'Ok', 'OK.', ' ok ', 'okkkk', 'çok', 'cok']);

  const profile = await buildProfile(claudeConfigDir);

  assert.equal(profile.repeatedPrompts, 5);
});

test('counts two prompts of different punctuation only as two prompts', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, ['?', '!!!', '...']);

  const profile = await buildProfile(claudeConfigDir);

  assert.equal(profile.repeatedPrompts, 0);
});

test('counts a prompt with a long run of punctuation in time', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const longRun = `wait${'!'.repeat(80_000)}what`;

  await writePromptHistory(claudeConfigDir, [longRun, `"fix!!" (the) 'cart'?!`]);

  const started = performance.now();
  const profile = await buildProfile(claudeConfigDir);
  const elapsedMs = performance.now() - started;

  assert.equal(profile.claudeCode.prompts, 2);
  assert.deepEqual(profile.topWords, [
    { uses: 1, word: 'cart' },
    { uses: 1, word: 'fix' },
    { uses: 1, word: 'the' },
  ]);
  assert.ok(elapsedMs < 5000, `${elapsedMs} ms`);
});

test('ranks the words the developer typed most often, with a tie in word order', async () => {
  const profile = await buildProfile(`${FIXTURES}words`);

  assert.deepEqual(profile.topWords, [
    { uses: 7, word: 'the' },
    { uses: 3, word: 'button' },
    { uses: 3, word: 'fix' },
    { uses: 3, word: 'tests' },
    { uses: 2, word: 'failing' },
    { uses: 2, word: 'page' },
    { uses: 2, word: 'this' },
    { uses: 1, word: 'and' },
    { uses: 1, word: 'are' },
    { uses: 1, word: 'on' },
  ]);
});

test('ranks at most ten words', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, [
    'one two three four five six seven eight nine ten eleven',
    'eleven',
  ]);

  const profile = await buildProfile(claudeConfigDir);

  assert.equal(profile.topWords.length, 10);
  assert.deepEqual(profile.topWords[0], { uses: 2, word: 'eleven' });
  assert.equal(profile.topWords.at(-1).word, 'three');
});

test('ranks a name that is no common word first when it is typed most often', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, ['ask Zorblax now', 'zorblax again']);

  const profile = await buildProfile(claudeConfigDir);

  assert.deepEqual(profile.topWords, [
    { uses: 2, word: 'zorblax' },
    { uses: 1, word: 'again' },
    { uses: 1, word: 'ask' },
    { uses: 1, word: 'now' },
  ]);
});

test('counts no password word', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, ['store secret token', 'pass pin']);

  const profile = await buildProfile(claudeConfigDir);

  assert.deepEqual(profile.topWords, [{ uses: 1, word: 'store' }]);
});

test('ranks a long Turkish word first when it is typed most often', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, [
    'değiştirilebileceğini kontrol et',
    'değiştirilebileceğini göster',
  ]);

  const profile = await buildProfile(claudeConfigDir);

  assert.deepEqual(profile.topWords[0], { uses: 2, word: 'değiştirilebileceğini' });
});

test('counts a word of any length, and no hex run that can be a key', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, [
    'responsibilities representations',
    'internationalizations deadbeefcafebabe',
  ]);

  const profile = await buildProfile(claudeConfigDir);

  assert.deepEqual(profile.topWords, [
    { uses: 1, word: 'internationalizations' },
    { uses: 1, word: 'representations' },
    { uses: 1, word: 'responsibilities' },
  ]);
});

test('counts a word in any case and with punctuation around it', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, ['Page, PAGE! (page) "page"...']);

  const profile = await buildProfile(claudeConfigDir);

  assert.deepEqual(profile.topWords, [{ uses: 4, word: 'page' }]);
});

test('counts no word with a slash, a backslash or an @ after it', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, ['open test/ bill@ page\\']);

  const profile = await buildProfile(claudeConfigDir);

  assert.deepEqual(profile.topWords, [{ uses: 1, word: 'open' }]);
});

test('counts no word of a paste marker, a slash command name or bash mode input', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, [
    '[Pasted text #1 +10 lines] [Image #2] page',
    '/review page',
    '/clear',
    '!git status',
  ]);

  const profile = await buildProfile(claudeConfigDir);

  assert.deepEqual(profile.topWords, [{ uses: 2, word: 'page' }]);
});

test('adds the gaps under 15 minutes between the records of each Claude Code session', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const subagent = { ...toTranscriptRecord('assistant', '09:20'), isSidechain: true };

  await writeTranscript(claudeConfigDir, 'session-a', [
    toTranscriptRecord('user', '09:00'),
    toTranscriptRecord('assistant', '09:05'),
    toTranscriptRecord('user', '09:10'),
    toTranscriptRecord('user', '10:00'),
    toTranscriptRecord('assistant', '10:05'),
  ]);

  await writeTranscript(claudeConfigDir, 'session-a/subagents/agent-1', [
    subagent,
    { ...subagent, timestamp: '2026-10-01T09:30:00.000Z' },
  ]);

  await writeTranscript(claudeConfigDir, 'session-b', [
    ...['12:00', '12:10', '12:20', '12:30', '12:40', '12:50'].map((time) =>
      toTranscriptRecord('user', time),
    ),
    ...['13:00', '13:10', '13:20', '13:30', '13:40', '13:50'].map((time) =>
      toTranscriptRecord('user', time),
    ),
    toTranscriptRecord('assistant', '14:00'),
    toTranscriptRecord('user', '14:15'),
  ]);

  await writeTranscript(claudeConfigDir, 'session-without-reply', [
    toTranscriptRecord('user', '16:00'),
    toTranscriptRecord('user', '16:10'),
  ]);

  const { claudeCode } = await buildProfile(claudeConfigDir);

  assert.equal(claudeCode.activeHours, 2.6);
  assert.equal(claudeCode.longestSessionHours, 2);
});

test('counts the time once when a subagent works beside the main thread', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const subagent = { ...toTranscriptRecord('assistant', '09:10'), isSidechain: true };

  await writeTranscript(claudeConfigDir, 'session-a', [
    ...['09:00', '09:05', '09:10', '09:15', '09:20', '09:25'].map((time) =>
      toTranscriptRecord('user', time),
    ),
    toTranscriptRecord('assistant', '09:30'),
  ]);

  await writeTranscript(claudeConfigDir, 'session-a/subagents/agent-1', [
    subagent,
    { ...subagent, timestamp: '2026-10-01T09:20:00.000Z' },
  ]);

  const { claudeCode } = await buildProfile(claudeConfigDir);

  assert.equal(claudeCode.activeHours, 0.5);
});

test('caps the longest session at the hours of a leap year', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const times = listTimesEveryTenMinutes('2025-01-01T00:00:00.000Z', 8790 * 6 + 1);

  await writeTranscript(
    claudeConfigDir,
    'session-a',
    times.map((timestamp) => ({ ...toTranscriptRecord('assistant', '00:00'), timestamp })),
  );

  const { claudeCode } = await buildProfile(claudeConfigDir);

  assert.equal(claudeCode.activeHours, 8790);
  assert.equal(claudeCode.longestSessionHours, 8784);
});

test('counts the user stops once each and marks the local day with the most', async () => {
  const { claudeCode } = await buildProfile(`${FIXTURES}stops`);

  assert.deepEqual(claudeCode.stops, {
    interrupts: 7,
    rejections: 2,
    worstDay: { day: '2026-10-03', stops: 3 },
  });
});

test('counts the main assistant messages that hold each agent phrase', async () => {
  const { claudeCode } = await buildProfile(`${FIXTURES}stops`);

  assert.deepEqual(claudeCode.agentPhrases, { absolutelyRight: 2, apologies: 2 });
});

test('buckets the prompts by the hour of the local time zone', async () => {
  const { claudeCode } = await buildProfile(`${FIXTURES}history`);

  assert.deepEqual(
    claudeCode.promptsByHour,
    [1, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0],
  );
});

test('counts the prompts on each weekday of the local time zone, Monday first', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  // In Istanbul, the first prompt is on Sunday at 23:30 and the second on Monday at 00:30. Both
  // fall on Sunday in UTC.
  const entries = ['2026-10-04T20:30:00Z', '2026-10-04T21:30:00Z'].map((typedAt) =>
    JSON.stringify({ display: 'fix the cart', timestamp: Date.parse(typedAt) }),
  );

  await writeFile(join(claudeConfigDir, 'history.jsonl'), `${entries.join('\n')}\n`);

  const { claudeCode } = await buildProfile(claudeConfigDir);

  assert.deepEqual(claudeCode.promptsByWeekday, [1, 0, 0, 0, 0, 0, 1]);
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

test('ranks the typed skills and the Skill tool calls of the main thread and the subagents', async () => {
  const profile = await buildProfile(`${FIXTURES}history`);

  assert.deepEqual(profile.skills, {
    distinctNames: 2,
    top: [
      { name: 'tdd', uses: 4 },
      { name: 'code-review', uses: 1 },
    ],
    uses: 5,
  });
});

test('counts each run of a typed skill once, beside the skill that the agent started', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  const typeSkill = (name, time) => [
    {
      isSidechain: false,
      message: { content: `<command-name>/${name}</command-name>`, role: 'user' },
      timestamp: `2026-10-01T${time}:00.000Z`,
      type: 'user',
    },
    {
      isMeta: true,
      isSidechain: false,
      message: { content: [{ text: `Base directory for this skill: /s/${name}`, type: 'text' }] },
      timestamp: `2026-10-01T${time}:01.000Z`,
      type: 'user',
    },
  ];

  const startSkill = {
    isSidechain: false,
    message: {
      content: [
        { id: 'toolu_1', input: { skill: 'conventional-commit' }, name: 'Skill', type: 'tool_use' },
      ],
      id: 'msg-1',
      model: 'claude-opus-4-5',
      usage: { input_tokens: 1, output_tokens: 1 },
    },
    timestamp: '2026-10-01T10:05:00.000Z',
    type: 'assistant',
  };

  await writeTranscript(claudeConfigDir, 'typed', [
    ...typeSkill('wrapped', '10:00'),
    startSkill,
    {
      isMeta: true,
      isSidechain: false,
      message: { content: [{ text: 'Base directory for this skill: /s/c', type: 'text' }] },
      sourceToolUseID: 'toolu_1',
      timestamp: '2026-10-01T10:05:02.000Z',
      type: 'user',
    },
    ...typeSkill('wrapped', '10:10'),
  ]);

  const profile = await buildProfile(claudeConfigDir);

  assert.deepEqual(profile.skills, {
    distinctNames: 2,
    top: [
      { name: 'wrapped', uses: 2 },
      { name: 'conventional-commit', uses: 1 },
    ],
    uses: 3,
  });
});

function toToolCalls(id, calls) {
  return {
    isSidechain: false,
    message: {
      content: calls.map(([toolId, name, input]) => ({
        id: toolId,
        input,
        name,
        type: 'tool_use',
      })),
      id,
      model: 'claude-opus-4-5',
      usage: { input_tokens: 1, output_tokens: 1 },
    },
    timestamp: '2026-10-01T10:00:00.000Z',
    type: 'assistant',
  };
}

test('ranks the edited files of the Claude Code tool calls, and no shell command that the agent ran', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  const first = toToolCalls('msg-1', [
    ['toolu_1', 'Bash', { command: 'cd /home/dev/shop && pnpm test 2>&1 | tail -20' }],
    [
      'toolu_2',
      'Edit',
      { file_path: '/home/dev/shop/src/cart.ts', new_string: 'a', old_string: 'b' },
    ],
    ['toolu_3', 'Write', { content: 'KEY=1', file_path: '/home/dev/shop/.env.local' }],
  ]);

  const second = toToolCalls('msg-2', [
    ['toolu_4', 'Bash', { command: 'API_KEY=sk-live-123 ./scripts/deploy.sh acme' }],
    ['toolu_5', 'Bash', { command: 'git add -A && git commit -m "fix: cart; acme launch"' }],
    ['toolu_6', 'MultiEdit', { edits: [], file_path: String.raw`C:\Users\dev\shop\src\cart.ts` }],
    ['toolu_7', 'Write', { content: 'x', file_path: '/home/dev/shop/certs/server.pem' }],
    ['toolu_8', 'Read', { file_path: '/home/dev/shop/README.md' }],
  ]);

  await writeTranscript(claudeConfigDir, 'tools', [first, second, first]);

  const profile = await buildProfile(claudeConfigDir);
  const { claudeCode } = profile;

  assert.equal('shellCommands' in claudeCode, false);
  assert.equal('typedShellCommands' in claudeCode, false);
  assert.deepEqual(profile.editedFiles, {
    distinctNames: 1,
    top: [{ name: 'cart.ts', uses: 2 }],
    uses: 2,
  });
});

test('ranks the shell commands that the developer typed in bash mode, without the helpers', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, [
    '!pnpm test',
    '!cd /home/dev/shop && pnpm test 2>&1 | tail -20',
    '!./deploy.sh',
    '!cat x',
    'run pnpm test and fix the cart',
  ]);

  const profile = await buildProfile(claudeConfigDir);
  const { claudeCode } = profile;

  assert.deepEqual(profile.typedShellCommands, {
    distinctNames: 1,
    top: [{ name: 'pnpm test', uses: 2 }],
    uses: 2,
  });
  assert.equal('shellCommands' in claudeCode, false);
});

test('counts the bash mode input of a transcript once, and only for a session that history.jsonl does not hold', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const sessionId = '44444444-4444-4444-8444-444444444444';
  const desktopFields = { entrypoint: 'claude-desktop' };

  await writeFile(
    join(claudeConfigDir, 'history.jsonl'),
    toJsonLines([{ display: '!git push', sessionId, timestamp: 1790834400000 }]),
  );

  await writeTranscript(claudeConfigDir, sessionId, [
    toTypedRecord('2026-10-01T09:00:00Z', '<bash-input>git push</bash-input>', { sessionId }),
  ]);

  await writeTranscript(claudeConfigDir, 'desktop-session', [
    toTypedRecord('2026-10-01T09:00:00Z', '<bash-input>pnpm test</bash-input>', desktopFields),
    toTypedRecord(
      '2026-10-01T09:00:01Z',
      '<bash-stdout>pnpm test passed</bash-stdout><bash-stderr></bash-stderr>',
      desktopFields,
    ),
  ]);

  const profile = await buildProfile(claudeConfigDir);

  assert.deepEqual(profile.typedShellCommands, {
    distinctNames: 2,
    top: [
      { name: 'git push', uses: 1 },
      { name: 'pnpm test', uses: 1 },
    ],
    uses: 2,
  });
});

test('counts a tool call that a forked subagent copies once', async () => {
  const profile = await buildProfile(`${FIXTURES}history`);

  assert.deepEqual(profile.editedFiles, {
    distinctNames: 1,
    top: [{ name: 'cart.test.ts', uses: 1 }],
    uses: 1,
  });
});

test('lists the commands the developer typed, without the skills', async () => {
  const profile = await buildProfile(`${FIXTURES}history`);

  assert.deepEqual(profile.commands, {
    distinctNames: 2,
    top: [
      { name: 'clear', uses: 2 },
      { name: 'review', uses: 1 },
    ],
    uses: 3,
  });
});

test('ranks the Claude Code models by their assistant messages, once each', async () => {
  const profile = await buildProfile(`${FIXTURES}history`);

  assert.deepEqual(profile.models, {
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
  const names = [
    'compact',
    'agents',
    'clear',
    'model',
    'help',
    'init',
    'cost',
    'context',
    'exit',
    'mcp',
  ];

  await writePromptHistory(
    claudeConfigDir,
    [...names, 'compact', 'compact', 'agents', 'review'].map((name) => `/${name}`),
  );

  const profile = await buildProfile(claudeConfigDir);

  assert.deepEqual(profile.commands, {
    distinctNames: 11,
    top: [
      { name: 'compact', uses: 3 },
      { name: 'agents', uses: 2 },
      { name: 'clear', uses: 1 },
      { name: 'context', uses: 1 },
      { name: 'cost', uses: 1 },
      { name: 'exit', uses: 1 },
      { name: 'help', uses: 1 },
      { name: 'init', uses: 1 },
      { name: 'mcp', uses: 1 },
      { name: 'model', uses: 1 },
    ],
    uses: 14,
  });
});

test('ranks a name that comes after 1000 other names', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const displays = Array.from({ length: 1001 }, (_, index) => `/command-${index}`);

  await writeTypedCommands(claudeConfigDir, displays);
  await writePromptHistory(claudeConfigDir, [...displays, '/command-1000', '/command-1000']);

  const profile = await buildProfile(claudeConfigDir);

  assert.equal(profile.commands.distinctNames, 1001);
  assert.deepEqual(profile.commands.top[0], { name: 'command-1000', uses: 3 });
});

test('skips a malformed line and counts the lines around it', async () => {
  const profile = await buildProfile(`${FIXTURES}malformed`);
  const { claudeCode } = profile;

  assert.equal(claudeCode.sessions, 1);
  assert.equal(claudeCode.prompts, 2);
  assert.equal(profile.skills.uses, 0);
  assert.deepEqual(claudeCode.tokens, {
    cacheCreationInput: 33,
    cacheReadInput: 44,
    input: 11,
    output: 27,
  });
});

test('stops with a message and prints no profile on a machine with no history', async () => {
  for (const claudeConfigDir of [`${FIXTURES}empty`, MISSING]) {
    await assert.rejects(buildProfile(claudeConfigDir), (error) => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, '');
      assert.match(error.stderr, /^Found no Claude Code or Codex history/u);

      return true;
    });
  }
});

test('writes no output file on a machine with no history', async (context) => {
  const output = join(await createTempDir(context), 'profile.json');

  const run = runScript(process.execPath, [SCRIPT, '--output', output], {
    env: {
      HOME: MISSING,
      CLAUDE_CONFIG_DIR: `${FIXTURES}empty`,
      CODEX_HOME: MISSING,
      TZ: TIME_ZONE,
    },
  });

  await assert.rejects(run, { code: 1 });
  await assert.rejects(stat(output), { code: 'ENOENT' });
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
    env: {
      HOME: MISSING,
      CLAUDE_CONFIG_DIR: `${FIXTURES}history`,
      CODEX_HOME: MISSING,
      TZ: TIME_ZONE,
    },
  });

  const profile = JSON.parse(await readFile(output, 'utf8'));

  assert.equal(stdout, '');
  assert.deepEqual(profile, await buildProfile(`${FIXTURES}history`));
});

test('answers profiles that the schema accepts', async () => {
  const machines = [
    [`${FIXTURES}history`, MISSING],
    [`${FIXTURES}malformed`, MISSING],
    [MISSING, `${FIXTURES}codex`],
    [`${FIXTURES}history`, `${FIXTURES}codex`],
    [`${FIXTURES}stops`, MISSING],
    [`${FIXTURES}words`, MISSING],
  ];

  for (const [claudeConfigDir, codexHome] of machines) {
    const profile = await buildProfile(claudeConfigDir, codexHome);

    assert.ok(validateProfile(profile), JSON.stringify(validateProfile.errors));
  }
});

test('gives a profile with no Claude Code block on a machine with only Codex CLI history', async () => {
  const profile = await buildProfile(MISSING, `${FIXTURES}codex`);

  assert.equal(Object.hasOwn(profile, 'claudeCode'), false);
  assert.ok(Object.hasOwn(profile, 'codex'));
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
  assert.deepEqual(codex.promptsByWeekday, [0, 0, 0, 2, 0, 1, 1]);
});

test('spans the Codex CLI prompt history and the session files in two periods', async () => {
  const { codex } = await buildProfile(MISSING, `${FIXTURES}codex`);

  assert.deepEqual(codex.promptHistoryPeriod, { end: '2026-10-04', start: '2026-10-01' });
  assert.deepEqual(codex.transcriptPeriod, { end: '2026-10-03', start: '2026-10-01' });
});

test('counts the Codex CLI sessions that got a model response, with their subagent and internal threads', async () => {
  const { codex } = await buildProfile(MISSING, `${FIXTURES}codex`);

  assert.equal(codex.sessions, 3);
});

test('adds the running token total of each Codex CLI thread, with the cache split out', async () => {
  const { codex } = await buildProfile(MISSING, `${FIXTURES}codex`);

  assert.deepEqual(codex.tokens, {
    cacheCreationInput: 100,
    cacheReadInput: 2420,
    input: 1670,
    output: 217,
  });
});

test('counts a Codex CLI fork from the total it took from its parent', async (context) => {
  const codexHome = await createTempDir(context);
  const forkMeta = { forked_from_id: 'parent', id: 'fork', session_id: 'fork', source: 'cli' };
  const parentMeta = { id: 'parent', session_id: 'parent', source: 'cli' };
  const copied = {
    ...toTokenCount('2026-10-01T09:00:00Z', 900),
    timestamp: '2026-10-01T09:05:00Z',
  };
  const own = toTokenCount('2026-10-01T09:06:00Z', 1000);

  own.payload.info.last_token_usage = { input_tokens: 100, output_tokens: 0, total_tokens: 100 };

  await writeRollout(codexHome, 'thread', [
    { payload: forkMeta, timestamp: '2026-10-01T09:05:00Z', type: 'session_meta' },
    { payload: parentMeta, timestamp: '2026-10-01T09:05:00Z', type: 'session_meta' },
    { payload: { model: 'gpt-5.6-sol' }, timestamp: '2026-10-01T09:05:00Z', type: 'turn_context' },
    copied,
    {
      payload: { thread_id: 'fork', type: 'thread_settings_applied' },
      timestamp: '2026-10-01T09:05:00Z',
      type: 'event_msg',
    },
    { payload: { model: 'gpt-6-astra' }, timestamp: '2026-10-01T09:06:00Z', type: 'turn_context' },
    own,
  ]);

  const profile = await buildProfile(MISSING, codexHome);
  const { codex } = profile;

  assert.equal(codex.sessions, 1);
  assert.equal(codex.tokens.input, 100);
  assert.deepEqual(profile.models.top, [{ name: 'gpt-6-astra', uses: 1 }]);
});

test('skips the context fill of a Codex CLI thread and keeps its earlier tokens', async (context) => {
  const codexHome = await createTempDir(context);
  const fill = toTokenCount('2026-10-01T09:02:00Z', 0);
  const afterFill = toTokenCount('2026-10-01T09:03:00Z', 50);

  fill.payload.info.total_token_usage = { input_tokens: 0, output_tokens: 0, total_tokens: 258400 };
  afterFill.payload.info.total_token_usage.total_tokens = 258450;

  await writeRollout(codexHome, 'thread', [
    {
      payload: { id: 'thread', source: 'cli' },
      timestamp: '2026-10-01T09:00:00Z',
      type: 'session_meta',
    },
    { payload: { model: 'gpt-5.6-sol' }, timestamp: '2026-10-01T09:00:00Z', type: 'turn_context' },
    toTokenCount('2026-10-01T09:01:00Z', 300),
    fill,
    afterFill,
  ]);

  const profile = await buildProfile(MISSING, codexHome);
  const { codex } = profile;

  assert.equal(codex.tokens.input, 350);
  assert.equal(profile.models.uses, 2);
});

test('groups each model name of no known vendor as other', async (context) => {
  const codexHome = await createTempDir(context);

  await writeRollout(codexHome, 'thread', [
    {
      payload: { id: 'thread', source: 'cli' },
      timestamp: '2026-10-01T09:00:00Z',
      type: 'session_meta',
    },
    { payload: { model: 'o3' }, timestamp: '2026-10-01T09:00:00Z', type: 'turn_context' },
    toTokenCount('2026-10-01T09:01:00Z', 100),
    {
      payload: { model: 'acme-deploy-7' },
      timestamp: '2026-10-01T09:02:00Z',
      type: 'turn_context',
    },
    toTokenCount('2026-10-01T09:03:00Z', 200),
    { payload: { model: 'llama3' }, timestamp: '2026-10-01T09:04:00Z', type: 'turn_context' },
    toTokenCount('2026-10-01T09:05:00Z', 300),
  ]);

  const profile = await buildProfile(MISSING, codexHome);

  assert.deepEqual(profile.models, {
    distinctNames: 2,
    top: [
      { name: 'other', uses: 2 },
      { name: 'o3', uses: 1 },
    ],
    uses: 3,
  });
});

test('adds the active time of the Codex CLI root threads only', async (context) => {
  const codexHome = await createTempDir(context);
  const subagentSource = { subagent: { thread_spawn: { depth: 1, parent_thread_id: 'thread-a' } } };

  await writeRollout(codexHome, 'thread-a', [
    {
      payload: { id: 'thread-a', source: 'cli' },
      timestamp: '2026-10-01T09:00:00Z',
      type: 'session_meta',
    },
    toTokenCount('2026-10-01T09:10:00Z', 100),
    toTokenCount('2026-10-01T09:20:00Z', 200),
    toTokenCount('2026-10-01T10:00:00Z', 300),
  ]);

  await writeRollout(codexHome, 'thread-b', [
    {
      payload: { id: 'thread-b', source: 'cli' },
      timestamp: '2026-10-01T12:00:00Z',
      type: 'session_meta',
    },
    ...listTimesEveryTenMinutes('2026-10-01T12:10:00Z', 6).map((time, index) =>
      toTokenCount(time, (index + 1) * 100),
    ),
  ]);

  await writeRollout(codexHome, 'thread-c', [
    {
      payload: { id: 'thread-c', source: subagentSource },
      timestamp: '2026-10-01T15:00:00Z',
      type: 'session_meta',
    },
    toTokenCount('2026-10-01T15:10:00Z', 100),
  ]);

  const { codex } = await buildProfile(MISSING, codexHome);

  assert.equal(codex.activeHours, 1.3);
  assert.equal(codex.longestSessionHours, 1);
});

test('counts the active time of a Codex CLI fork from the end of its copy', async (context) => {
  const codexHome = await createTempDir(context);
  const forkMeta = { forked_from_id: 'parent', id: 'fork', session_id: 'fork', source: 'cli' };

  await writeRollout(codexHome, 'fork', [
    { payload: forkMeta, timestamp: '2026-10-01T09:05:00Z', type: 'session_meta' },
    toTokenCount('2026-10-01T08:00:00Z', 100),
    toTokenCount('2026-10-01T08:10:00Z', 200),
    toTokenCount('2026-10-01T08:20:00Z', 300),
    {
      payload: { thread_id: 'fork', type: 'thread_settings_applied' },
      timestamp: '2026-10-01T09:05:00Z',
      type: 'event_msg',
    },
    toTokenCount('2026-10-01T09:11:00Z', 400),
    toTokenCount('2026-10-01T09:23:00Z', 500),
  ]);

  const { codex } = await buildProfile(MISSING, codexHome);

  assert.equal(codex.activeHours, 0.3);
});

function toCodexItem(timestamp, item) {
  return { payload: { item, type: 'item_completed' }, timestamp, type: 'event_msg' };
}

test('ranks the edited files of the Codex CLI items, and no shell command that the agent ran', async (context) => {
  const codexHome = await createTempDir(context);
  const run = (command) => ({ command, type: 'CommandExecution' });

  await writeRollout(codexHome, 'thread', [
    toCodexItem(
      '2026-10-01T09:00:00Z',
      run(['/usr/bin/bash', '-lc', 'cd /home/dev/shop && pnpm test']),
    ),
    toCodexItem('2026-10-01T09:01:00Z', run(['bash', '-lc', 'pnpm test -- cart'])),
    toCodexItem('2026-10-01T09:02:00Z', run(['zsh', '-c', "rg -n 'acme' src | head"])),
    toCodexItem('2026-10-01T09:03:00Z', run(['git', 'status'])),
    toCodexItem('2026-10-01T09:04:00Z', {
      changes: {
        '/home/dev/shop/.env': { content: 'KEY=1', type: 'add' },
        '/home/dev/shop/src/cart.ts': { type: 'update' },
        '/home/dev/shop/src/old-cart.ts': { type: 'delete' },
        '/home/dev/shop/src/total.ts': { content: 'x', type: 'add' },
      },
      type: 'FileChange',
    }),
  ]);

  const profile = await buildProfile(MISSING, codexHome);
  const { codex } = profile;

  assert.equal('shellCommands' in codex, false);
  assert.equal('typedShellCommands' in codex, false);
  assert.deepEqual(profile.editedFiles, {
    distinctNames: 2,
    top: [
      { name: 'cart.ts', uses: 1 },
      { name: 'total.ts', uses: 1 },
    ],
    uses: 2,
  });
});

test('counts the Codex CLI items of a fork from the end of its copy', async (context) => {
  const codexHome = await createTempDir(context);
  const forkMeta = { forked_from_id: 'parent', id: 'fork', session_id: 'fork', source: 'cli' };
  const edit = (path) => ({ changes: { [path]: { type: 'update' } }, type: 'FileChange' });

  await writeRollout(codexHome, 'fork', [
    { payload: forkMeta, timestamp: '2026-10-01T09:05:00Z', type: 'session_meta' },
    toCodexItem('2026-10-01T08:00:00Z', edit('/home/dev/shop/src/cart.ts')),
    {
      payload: { thread_id: 'fork', type: 'thread_settings_applied' },
      timestamp: '2026-10-01T09:05:00Z',
      type: 'event_msg',
    },
    toCodexItem('2026-10-01T09:06:00Z', edit('/home/dev/shop/src/total.ts')),
  ]);

  const profile = await buildProfile(MISSING, codexHome);

  assert.deepEqual(profile.editedFiles.top, [{ name: 'total.ts', uses: 1 }]);
});

test('ranks the shell commands that the developer typed in Codex with the bang prefix, once each', async (context) => {
  const codexHome = await createTempDir(context);

  const run = (source, script) => ({
    command: ['/bin/zsh', '-lc', script],
    source,
    type: 'CommandExecution',
  });

  await writeFile(
    join(codexHome, 'history.jsonl'),
    toJsonLines([
      { session_id: 'terminal', text: '!pnpm test', ts: 1791018000 },
      { session_id: 'terminal', text: '!cat src/cart.ts', ts: 1791018060 },
      { session_id: 'terminal', text: 'run pnpm test', ts: 1791018120 },
    ]),
  );

  await writeRollout(codexHome, 'terminal', [
    toSessionMeta('terminal', 'codex-tui'),
    toCodexItem('2026-10-03T09:00:00Z', run('user_shell', 'pnpm test')),
  ]);

  await writeRollout(codexHome, 'unlisted', [
    toSessionMeta('unlisted', 'codex-tui'),
    toCodexItem('2026-10-03T10:00:00Z', run('user_shell', 'git push')),
    toCodexItem('2026-10-03T10:01:00Z', run('unified_exec_startup', 'pnpm build')),
  ]);

  const profile = await buildProfile(MISSING, codexHome);
  const { codex } = profile;

  assert.deepEqual(profile.typedShellCommands, {
    distinctNames: 2,
    top: [
      { name: 'git push', uses: 1 },
      { name: 'pnpm test', uses: 1 },
    ],
    uses: 2,
  });
  assert.equal('shellCommands' in codex, false);
});

test('ranks the Codex CLI models by their responses', async () => {
  const profile = await buildProfile(MISSING, `${FIXTURES}codex`);

  assert.deepEqual(profile.models, {
    distinctNames: 3,
    top: [
      { name: 'gpt-5.6-sol', uses: 4 },
      { name: 'gpt-6-astra', uses: 2 },
      { name: 'gpt-5.6-luna', uses: 1 },
    ],
    uses: 7,
  });
});

test('keeps the counts of the person out of each agent block', async () => {
  const { claudeCode, codex } = await buildProfile(`${FIXTURES}history`, `${FIXTURES}codex`);
  const personFields = [
    'commands',
    'editedFiles',
    'mcpServers',
    'mcpTools',
    'models',
    'promptsWithPlease',
    'promptsWithSwearWord',
    'promptsWithThanks',
    'quotes',
    'repeatedPrompts',
    'skills',
    'topWords',
    'typedShellCommands',
  ];

  for (const field of personFields) {
    assert.equal(Object.hasOwn(claudeCode, field), false, field);
    assert.equal(Object.hasOwn(codex, field), false, field);
  }
});

test('gives one profile with both agents and counts a shared active day once', async () => {
  const profile = await buildProfile(`${FIXTURES}history`, `${FIXTURES}codex`);

  assert.equal(profile.claudeCode.activeDays, 4);
  assert.equal(profile.codex.activeDays, 3);
  assert.equal(profile.activeDays, 5);
});

async function writeCodexHistory(codexHome, texts) {
  const entries = texts.map((text, index) => ({
    session_id: 'terminal',
    text,
    ts: 1791018000 + index * 60,
  }));

  await writeHistoryFile(join(codexHome, 'history.jsonl'), toJsonLines(entries));
}

test('counts the prompts, the words and the typed shell commands of every agent together', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const codexHome = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, ['fix the tests please', '!pnpm test']);
  await writeCodexHistory(codexHome, [
    'Fix the tests please!',
    'thanks, this shit works',
    '!pnpm test',
  ]);

  const profile = await buildProfile(claudeConfigDir, codexHome);

  assert.equal(profile.repeatedPrompts, 1);
  assert.deepEqual(
    profile.topWords.find((entry) => entry.word === 'tests'),
    { uses: 2, word: 'tests' },
  );
  assert.deepEqual(profile.typedShellCommands, {
    distinctNames: 1,
    top: [{ name: 'pnpm test', uses: 2 }],
    uses: 2,
  });
});

test('ranks the models of every agent together', async () => {
  const profile = await buildProfile(`${FIXTURES}history`, `${FIXTURES}codex`);

  assert.deepEqual(profile.models, {
    distinctNames: 5,
    top: [
      { name: 'claude-opus-4-5', uses: 4 },
      { name: 'gpt-5.6-sol', uses: 4 },
      { name: 'gpt-6-astra', uses: 2 },
      { name: 'claude-sonnet-4-5', uses: 1 },
      { name: 'gpt-5.6-luna', uses: 1 },
    ],
    uses: 12,
  });
});

function toCodexEvent(timestamp, payload) {
  return { payload, timestamp, type: 'event_msg' };
}

function toCodexToolOutput(timestamp, type, output) {
  return { payload: { call_id: 'call', output, type }, timestamp, type: 'response_item' };
}

test('counts the Codex interrupts and denied approvals of the root threads, by local day', async (context) => {
  const codexHome = await createTempDir(context);
  const interrupt = (timestamp) =>
    toCodexEvent(timestamp, { reason: 'interrupted', type: 'turn_aborted' });

  await writeRollout(codexHome, 'root', [
    toSessionMeta('root', 'codex-tui'),
    interrupt('2026-10-01T09:00:00Z'),
    interrupt('2026-10-02T09:00:00Z'),
    toCodexEvent('2026-10-02T09:01:00Z', { reason: 'replaced', type: 'turn_aborted' }),
    toCodexToolOutput(
      '2026-10-02T09:02:00Z',
      'function_call_output',
      'exec command rejected by user',
    ),
    toCodexToolOutput('2026-10-02T09:03:00Z', 'custom_tool_call_output', [
      { text: 'patch rejected by user', type: 'input_text' },
    ]),
    toCodexToolOutput('2026-10-02T09:04:00Z', 'function_call_output', 'rejected by user'),
    toCodexToolOutput(
      '2026-10-02T09:05:00Z',
      'function_call_output',
      'the log says: exec command rejected by user',
    ),
  ]);

  await writeRollout(codexHome, 'subagent', [
    {
      payload: { id: 'subagent', source: { subagent: 'review' } },
      timestamp: '2026-10-02T09:00:00Z',
      type: 'session_meta',
    },
    interrupt('2026-10-02T09:06:00Z'),
  ]);

  await writeRollout(codexHome, 'fork', [
    {
      payload: { forked_from_id: 'root', id: 'fork', source: 'cli' },
      timestamp: '2026-10-02T09:00:00Z',
      type: 'session_meta',
    },
    interrupt('2026-10-02T09:00:00Z'),
    toCodexEvent('2026-10-02T09:07:00Z', { thread_id: 'fork', type: 'thread_settings_applied' }),
  ]);

  const { codex } = await buildProfile(MISSING, codexHome);

  assert.deepEqual(codex.stops, {
    interrupts: 2,
    rejections: 2,
    worstDay: { day: '2026-10-02', stops: 3 },
  });
});

test('counts the Codex agent messages of the root threads that hold each agent phrase', async (context) => {
  const codexHome = await createTempDir(context);
  const say = (timestamp, message) => toCodexEvent(timestamp, { message, type: 'agent_message' });

  await writeRollout(codexHome, 'root', [
    toSessionMeta('root', 'codex-tui'),
    say('2026-10-01T09:00:00Z', "You're absolutely right, the test is wrong."),
    say('2026-10-01T09:01:00Z', 'Sorry for the confusion.'),
    say('2026-10-01T09:02:00Z', 'The tests pass.'),
  ]);

  await writeRollout(codexHome, 'subagent', [
    {
      payload: { id: 'subagent', source: { subagent: 'review' } },
      timestamp: '2026-10-01T09:00:00Z',
      type: 'session_meta',
    },
    say('2026-10-01T09:03:00Z', 'Sorry for the confusion.'),
  ]);

  const { codex } = await buildProfile(MISSING, codexHome);

  assert.deepEqual(codex.agentPhrases, { absolutelyRight: 1, apologies: 1 });
});

test('counts no skill, stop or agent phrase of a programmatic Codex thread', async (context) => {
  const codexHome = await createTempDir(context);

  await writeRollout(codexHome, 'exec', [
    toSessionMeta('exec', 'codex_exec'),
    toCodexSkillMention('2026-10-01T09:00:00Z', 'wrapped'),
    toCodexEvent('2026-10-01T09:01:00Z', { reason: 'interrupted', type: 'turn_aborted' }),
    toCodexToolOutput(
      '2026-10-01T09:02:00Z',
      'function_call_output',
      'exec command rejected by user',
    ),
    toCodexEvent('2026-10-01T09:03:00Z', {
      message: 'Sorry for the confusion.',
      type: 'agent_message',
    }),
  ]);

  const profile = await buildProfile(MISSING, codexHome);

  assert.equal(profile.skills.uses, 0);
  assert.deepEqual(profile.codex.stops, { interrupts: 0, rejections: 0, worstDay: null });
  assert.deepEqual(profile.codex.agentPhrases, { absolutelyRight: 0, apologies: 0 });
});

function toCodexSkillMention(timestamp, name) {
  const text = `<skill>\n<name>${name}</name>\n<path>/home/dev/.agents/skills/${name}/SKILL.md</path>\n</skill>`;

  return {
    payload: { content: [{ text, type: 'input_text' }], role: 'user', type: 'message' },
    timestamp,
    type: 'response_item',
  };
}

test('ranks each skill run of every agent, typed or started by an agent, once', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const codexHome = await createTempDir(context);
  const startTdd = toToolCalls('msg-1', [['toolu_1', 'Skill', { skill: 'tdd' }]]);

  await writeTranscript(claudeConfigDir, 'skills', [
    toTypedRecord('2026-10-01T09:00:00Z', '<command-name>/wrapped</command-name>'),
    toTypedRecord('2026-10-01T09:00:01Z', 'Base directory for this skill: /s/wrapped', {
      isMeta: true,
    }),
    startTdd,
  ]);

  await writeTranscript(claudeConfigDir, join('skills', 'subagents', 'agent-1'), [
    { ...startTdd, isSidechain: true },
    { ...toToolCalls('msg-2', [['toolu_2', 'Skill', { skill: 'tdd' }]]), isSidechain: true },
  ]);

  await writeCodexHistory(codexHome, ['$wrapped make my story']);
  await writeRollout(codexHome, 'terminal', [
    toSessionMeta('terminal', 'codex-tui'),
    toCodexSkillMention('2026-10-03T09:00:00Z', 'wrapped'),
  ]);

  await writeRollout(codexHome, 'subagent', [
    {
      payload: { id: 'subagent', source: { subagent: 'review' } },
      timestamp: '2026-10-03T09:00:00Z',
      type: 'session_meta',
    },
    toCodexSkillMention('2026-10-03T09:01:00Z', 'wrapped'),
  ]);

  const profile = await buildProfile(claudeConfigDir, codexHome);

  assert.deepEqual(profile.skills, {
    distinctNames: 2,
    top: [
      { name: 'tdd', uses: 2 },
      { name: 'wrapped', uses: 2 },
    ],
    uses: 4,
  });
});

test('ranks no skill whose name is a host, an address or a key', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const codexHome = await createTempDir(context);

  await writeTranscript(claudeConfigDir, 'skills', [
    toTypedRecord('2026-10-01T09:00:00Z', '<command-name>/db.internal.acme.com</command-name>'),
    toTypedRecord('2026-10-01T09:00:01Z', 'Base directory for this skill: /s/db', {
      isMeta: true,
    }),
    toToolCalls('msg-1', [
      ['toolu_1', 'Skill', { skill: '10.0.0.5:8080' }],
      ['toolu_2', 'Skill', { skill: 'acme:release' }],
      ['toolu_3', 'Skill', { skill: 'db.internal:5432' }],
    ]),
  ]);

  await writeRollout(codexHome, 'terminal', [
    toSessionMeta('terminal', 'codex-tui'),
    toCodexSkillMention('2026-10-03T09:00:00Z', ['ghp', '_', 'a1B2'.repeat(9)].join('')),
  ]);

  const profile = await buildProfile(claudeConfigDir, codexHome);

  assert.deepEqual(profile.skills.top, [{ name: 'acme:release', uses: 1 }]);
});

function toCodexMcpItem(id, tool) {
  return toCodexItem('2026-10-01T09:00:00Z', {
    id,
    server: 'linear',
    status: 'completed',
    tool,
    type: 'McpToolCall',
  });
}

function toCodexMcpCallEnd(callId, tool) {
  return toCodexEvent('2026-10-01T09:01:00Z', {
    call_id: callId,
    invocation: { server: 'linear', tool },
    type: 'mcp_tool_call_end',
  });
}

test('ranks the MCP tools and servers of every agent, each call once', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const codexHome = await createTempDir(context);
  const keyServer = ['ghp', '_', 'a1B2'.repeat(9)].join('');

  const calls = toToolCalls('msg-1', [
    ['toolu_1', 'mcp__linear__save_issue', {}],
    ['toolu_2', 'mcp__plugin_figma_figma__get_screenshot', {}],
    ['toolu_3', `mcp__${keyServer}__list_issues`, {}],
    ['toolu_4', 'Read', { file_path: '/home/dev/shop/README.md' }],
  ]);

  await writeTranscript(claudeConfigDir, 'mcp', [calls, calls]);
  await writeRollout(codexHome, 'thread', [
    toSessionMeta('thread', 'codex-tui'),
    toCodexMcpItem('call-1', 'save_issue'),
    toCodexMcpCallEnd('call-1', 'save_issue'),
    toCodexMcpCallEnd('call-2', 'list_issues'),
  ]);

  const profile = await buildProfile(claudeConfigDir, codexHome);

  assert.deepEqual(profile.mcpTools, {
    distinctNames: 3,
    top: [
      { name: 'linear__save_issue', uses: 2 },
      { name: 'linear__list_issues', uses: 1 },
      { name: 'plugin_figma_figma__get_screenshot', uses: 1 },
    ],
    uses: 4,
  });
  assert.deepEqual(profile.mcpServers, {
    distinctNames: 2,
    top: [
      { name: 'linear', uses: 3 },
      { name: 'plugin_figma_figma', uses: 1 },
    ],
    uses: 4,
  });
});

test('counts no MCP server or tool whose name is a host, an address or no plain name', async (context) => {
  const codexHome = await createTempDir(context);

  const calls = [
    ['mcp.acme.internal', 'save_issue'],
    ['git.acme.lan:8080', 'save_issue'],
    ['localhost:3000', 'save_issue'],
    ['fe80::1', 'save_issue'],
    ['ops@acme', 'save_issue'],
    ['acme/tools', 'save_issue'],
    ['acme tools', 'save_issue'],
    ['linear', 'build.acme.local'],
    ['linear', 'server:9000'],
  ].map(([server, tool], index) =>
    toCodexItem('2026-10-01T09:00:00Z', {
      id: `call-${index}`,
      server,
      status: 'completed',
      tool,
      type: 'McpToolCall',
    }),
  );

  await writeRollout(codexHome, 'thread', [toSessionMeta('thread', 'codex-tui'), ...calls]);

  const profile = await buildProfile(MISSING, codexHome);

  assert.deepEqual(profile.mcpServers.top, [{ name: 'linear', uses: 2 }]);
  assert.deepEqual(profile.mcpTools.top, []);
});

const SKIP_WITHOUT_ZSTD = {
  skip: zlib.zstdCompressSync === undefined && 'this Node.js has no zstd',
};

function toDesktopThread(threadId, time) {
  return [toSessionMeta(threadId, 'Codex Desktop'), toTokenCount(`2026-10-01T${time}:00Z`, 100)];
}

test('counts a Codex rollout that Codex compressed', SKIP_WITHOUT_ZSTD, async (context) => {
  const codexHome = await createTempDir(context);
  const rolloutPath = `${toRolloutPath(codexHome, DAY_FOLDER, 'thread')}.zst`;

  await writeHistoryFile(
    rolloutPath,
    zlib.zstdCompressSync(toJsonLines(toDesktopThread('thread', '09:01'))),
  );

  const { codex } = await buildProfile(MISSING, codexHome);

  assert.equal(codex.sessions, 1);
  assert.equal(codex.tokens.input, 100);
});

test(
  'reads only the plain rollout when its compressed copy is beside it',
  SKIP_WITHOUT_ZSTD,
  async (context) => {
    const codexHome = await createTempDir(context);
    const rolloutPath = toRolloutPath(codexHome, DAY_FOLDER, 'thread');
    const compressedThread = [
      toSessionMeta('thread', 'Codex Desktop'),
      toTokenCount('2026-10-01T09:01:00Z', 900),
    ];

    await writeRollout(codexHome, 'thread', toDesktopThread('thread', '09:01'));
    await writeHistoryFile(
      `${rolloutPath}.zst`,
      zlib.zstdCompressSync(toJsonLines(compressedThread)),
    );

    const { codex } = await buildProfile(MISSING, codexHome);

    assert.equal(codex.sessions, 1);
    assert.equal(codex.tokens.input, 100);
  },
);

test(
  'skips a broken compressed rollout and counts the rest',
  SKIP_WITHOUT_ZSTD,
  async (context) => {
    const codexHome = await createTempDir(context);
    const brokenPath = `${toRolloutPath(codexHome, DAY_FOLDER, 'broken')}.zst`;

    await writeRollout(codexHome, 'thread', toDesktopThread('thread', '09:01'));
    await writeHistoryFile(brokenPath, 'no zstd frame');

    const { codex } = await buildProfile(MISSING, codexHome);

    assert.equal(codex.sessions, 1);
  },
);

// A preload that deletes the zstd reader makes Node.js 26 act as a Node.js older than 22.15.
async function runScriptWithoutZstd(context, codexHome) {
  const zstdRemovalPreloadPath = join(await createTempDir(context), 'remove-zstd.cjs');

  await writeFile(zstdRemovalPreloadPath, "delete require('node:zlib').createZstdDecompress;\n");

  const { stderr, stdout } = await runScript(
    process.execPath,
    ['--require', zstdRemovalPreloadPath, SCRIPT],
    { env: { HOME: MISSING, CLAUDE_CONFIG_DIR: MISSING, CODEX_HOME: codexHome, TZ: TIME_ZONE } },
  );

  return { profile: JSON.parse(stdout), stderr };
}

test('skips the compressed rollouts on a Node.js with no zstd and names their count', async (context) => {
  const codexHome = await createTempDir(context);

  await writeRollout(codexHome, 'thread', toDesktopThread('thread', '09:01'));
  await writeHistoryFile(`${toRolloutPath(codexHome, DAY_FOLDER, 'old-a')}.zst`, 'frame');
  await writeHistoryFile(`${toRolloutPath(codexHome, ARCHIVE_FOLDER, 'old-b')}.zst`, 'frame');

  const { profile, stderr } = await runScriptWithoutZstd(context, codexHome);

  assert.equal(profile.codex.sessions, 1);
  assert.equal(
    stderr,
    'Skipped compressed Codex session files: 2. Node.js 22.15 or newer reads them.\n',
  );
});

test('reads the plain session file of a thread whose archived copy is compressed, with no zstd', async (context) => {
  const codexHome = await createTempDir(context);
  const archivedPath = `${toRolloutPath(codexHome, ARCHIVE_FOLDER, 'thread')}.zst`;

  await writeRollout(codexHome, 'thread', toDesktopThread('thread', '09:01'));
  await writeHistoryFile(archivedPath, 'frame');

  const { profile, stderr } = await runScriptWithoutZstd(context, codexHome);

  assert.equal(profile.codex.sessions, 1);
  assert.equal(stderr, '');
});

test('counts an archived Codex thread', async (context) => {
  const codexHome = await createTempDir(context);
  const archivedPath = toRolloutPath(codexHome, ARCHIVE_FOLDER, 'thread');

  await writeHistoryFile(archivedPath, toJsonLines(toDesktopThread('thread', '09:01')));

  const { codex } = await buildProfile(MISSING, codexHome);

  assert.equal(codex.sessions, 1);
});

test('counts a Codex thread in both the session and the archive folder once', async (context) => {
  const codexHome = await createTempDir(context);
  const archivedPath = toRolloutPath(codexHome, ARCHIVE_FOLDER, 'thread');

  await writeRollout(codexHome, 'thread', toDesktopThread('thread', '09:01'));
  await writeHistoryFile(archivedPath, toJsonLines(toDesktopThread('thread', '09:01')));

  const { codex } = await buildProfile(MISSING, codexHome);

  assert.equal(codex.sessions, 1);
  assert.equal(codex.tokens.input, 100);
});

test('counts the session and the tokens of a programmatic Codex thread, and no prompt', async (context) => {
  const codexHome = await createTempDir(context);
  const originators = ['Claude Code', 'codex_exec', 'codex_sdk_ts', 'codex-tui', 'codex_cli_rs'];

  for (const [index, originator] of originators.entries()) {
    await writeRollout(codexHome, `thread-${index}`, [
      toSessionMeta(`thread-${index}`, originator),
      toUserMessage('2026-10-01T09:00:00Z', 'review the cart service'),
      toTokenCount('2026-10-01T09:01:00Z', 100),
    ]);
  }

  const { codex } = await buildProfile(MISSING, codexHome);

  assert.equal(codex.sessions, 5);
  assert.equal(codex.tokens.input, 500);
  assert.equal(codex.prompts, 2);
});

test('counts the typed prompts of a Codex thread that history.jsonl does not hold', async (context) => {
  const codexHome = await createTempDir(context);

  await writeRollout(codexHome, 'desktop', [
    ...toDesktopThread('desktop', '09:01'),
    toUserMessage('2026-10-01T09:02:00Z', 'rename the cart service'),
    toUserMessage(
      '2026-10-01T09:03:00Z',
      '<realtime_delegation>check the cart</realtime_delegation>',
    ),
    toUserMessage('2026-10-02T09:04:00Z', '!ls'),
  ]);

  await writeRollout(codexHome, 'terminal', [
    toSessionMeta('terminal', 'codex-tui'),
    toUserMessage('2026-10-03T09:00:00Z', 'why does the build fail'),
  ]);

  await writeFile(
    join(codexHome, 'history.jsonl'),
    toJsonLines([{ session_id: 'terminal', text: 'why does the build fail', ts: 1791018000 }]),
  );

  const { codex } = await buildProfile(MISSING, codexHome);

  assert.equal(codex.prompts, 2);
  assert.equal(codex.activeDays, 2);
  assert.deepEqual(codex.promptHistoryPeriod, { end: '2026-10-03', start: '2026-10-01' });
});

test('counts no prompt that a Codex thread gave its subagent', async (context) => {
  const codexHome = await createTempDir(context);
  const subagentSource = { subagent: { thread_spawn: { depth: 1, parent_thread_id: 'parent' } } };
  const subagentMeta = { id: 'subagent', originator: 'Codex Desktop', source: subagentSource };

  await writeRollout(codexHome, 'subagent', [
    { payload: subagentMeta, timestamp: '2026-10-01T09:00:00Z', type: 'session_meta' },
    toUserMessage('2026-10-01T09:01:00Z', 'review the cart service'),
  ]);

  const { codex } = await buildProfile(MISSING, codexHome);

  assert.equal(codex.prompts, 0);
});

test('counts the prompts of a Codex fork from the end of its copy', async (context) => {
  const codexHome = await createTempDir(context);
  const forkMeta = {
    forked_from_id: 'parent',
    id: 'fork',
    originator: 'Codex Desktop',
    source: 'cli',
  };

  await writeRollout(codexHome, 'fork', [
    { payload: forkMeta, timestamp: '2026-10-01T09:05:00Z', type: 'session_meta' },
    toUserMessage('2026-10-01T08:00:00Z', 'rename the cart service'),
    {
      payload: { thread_id: 'fork', type: 'thread_settings_applied' },
      timestamp: '2026-10-01T09:05:00Z',
      type: 'event_msg',
    },
    toUserMessage('2026-10-01T09:06:00Z', 'now the total'),
  ]);

  const { codex } = await buildProfile(MISSING, codexHome);

  assert.equal(codex.prompts, 1);
});

test('counts a command only when it is built in or a transcript shows it', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writeTypedCommands(claudeConfigDir, ['/tdd']);
  await writePromptHistory(claudeConfigDir, [
    '/clear',
    '/tdd add a cart test',
    '/ghp_16C7e42F292c6912E7710c838347Ae178B4a',
    '/AKIAIOSFODNN7EXAMPLE',
    '/hunter2 is my password',
    '/acme-billing-prod deploy now',
    '/Users',
  ]);

  const profile = await buildProfile(claudeConfigDir);

  assert.deepEqual(profile.commands.top, [
    { name: 'clear', uses: 1 },
    { name: 'tdd', uses: 1 },
  ]);
});

test('counts no typed command whose name is a host or an address', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writeTypedCommands(claudeConfigDir, ['/tdd', '/db.internal.acme.com', '/10.0.0.5:8080']);
  await writePromptHistory(claudeConfigDir, [
    '/tdd add a cart test',
    '/db.internal.acme.com restart',
    '/10.0.0.5:8080 ping',
  ]);

  const profile = await buildProfile(claudeConfigDir);

  assert.deepEqual(profile.commands.top, [{ name: 'tdd', uses: 1 }]);
});

test('skips a record with a time that shows no valid day, so the profile stays valid', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const codexHome = await createTempDir(context);
  const prompts = [
    { display: 'fix the cart', timestamp: 1790834400000 },
    { display: 'fix the cart again', timestamp: 1e17 },
  ];

  await writeFile(
    join(claudeConfigDir, 'history.jsonl'),
    `${prompts.map((prompt) => JSON.stringify(prompt)).join('\n')}\n`,
  );
  await writeFile(
    join(codexHome, 'history.jsonl'),
    `${JSON.stringify({ text: 'fix the cart', ts: 1790834400000 })}\n`,
  );

  const profile = await buildProfile(claudeConfigDir, codexHome);

  assert.ok(validateProfile(profile), JSON.stringify(validateProfile.errors));
  assert.equal(profile.claudeCode.prompts, 1);
  assert.equal(profile.codex, undefined);
});

test('never counts fewer than zero tokens of a kind that a later Codex CLI record leaves out', async (context) => {
  const codexHome = await createTempDir(context);
  const first = toTokenCount('2026-10-01T09:00:00Z', 5000);
  const second = toTokenCount('2026-10-01T09:01:00Z', 6000);

  first.payload.info.total_token_usage.cached_input_tokens = 4000;
  first.payload.info.last_token_usage = {
    input_tokens: 1000,
    output_tokens: 0,
    total_tokens: 1000,
  };

  await writeRollout(codexHome, 'thread', [
    {
      payload: { id: 'thread', source: 'cli' },
      timestamp: '2026-10-01T09:00:00Z',
      type: 'session_meta',
    },
    first,
    second,
  ]);

  const { codex } = await buildProfile(MISSING, codexHome);

  assert.equal(codex.tokens.cacheReadInput, 0);
  assert.equal(codex.tokens.input, 6000);
});

test('reads a transcript that a link points to', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const storeDir = await createTempDir(context);
  const projectDir = join(claudeConfigDir, 'projects', '-home-dev-shop');
  const records = [toTranscriptRecord('user', '09:00'), toTranscriptRecord('assistant', '09:01')];

  await writeFile(
    join(storeDir, 'session.jsonl'),
    `${records.map((record) => JSON.stringify(record)).join('\n')}\n`,
  );
  await mkdir(projectDir, { recursive: true });
  await symlink(join(storeDir, 'session.jsonl'), join(projectDir, 'session.jsonl'));

  const { claudeCode } = await buildProfile(claudeConfigDir);

  assert.equal(claudeCode.sessions, 1);
});

test('skips a history file that the script cannot read and counts the rest', async (context) => {
  const claudeConfigDir = await createTempDir(context);
  const records = [toTranscriptRecord('user', '09:00'), toTranscriptRecord('assistant', '09:01')];

  await writeTranscript(claudeConfigDir, 'session', records);
  await mkdir(join(claudeConfigDir, 'history.jsonl'));

  const { claudeCode } = await buildProfile(claudeConfigDir);

  assert.equal(claudeCode.sessions, 1);
  assert.equal(claudeCode.prompts, 1);
});

test('prints one error line and no stack for a wrong option', async () => {
  await assert.rejects(runScript(process.execPath, [SCRIPT, '--pick']), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /^Reyz Wrapped failed: .+\n$/u);

    return true;
  });
});

test('runs when the skill folder is a link, as a skills install makes it', async (context) => {
  const linkDir = await createTempDir(context);
  const linkedScript = join(linkDir, 'build-profile.mjs');

  await symlink(SCRIPT, linkedScript);

  const { stdout } = await runScript(process.execPath, [linkedScript], {
    env: {
      HOME: MISSING,
      CLAUDE_CONFIG_DIR: `${FIXTURES}history`,
      CODEX_HOME: MISSING,
      TZ: TIME_ZONE,
    },
  });

  assert.equal(JSON.parse(stdout).claudeCode.sessions, 2);
});

test('reads the first record of a file that starts with a byte order mark', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writeFile(
    join(claudeConfigDir, 'history.jsonl'),
    `\uFEFF${JSON.stringify({ display: 'fix the cart', timestamp: 1790834400000 })}\n`,
  );

  const { claudeCode } = await buildProfile(claudeConfigDir);

  assert.equal(claudeCode.prompts, 1);
});

test('counts Turkish words and names in any case, and never a password word', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, [
    'testleri düzelt',
    'testleri yine düzelt',
    'DOSYAYI GÜNCELLE',
    'ÇALIŞTIR şunu',
    'Ahmet İzmir şifre değiştir',
  ]);

  const profile = await buildProfile(claudeConfigDir);

  assert.deepEqual(profile.topWords, [
    { uses: 2, word: 'düzelt' },
    { uses: 2, word: 'testleri' },
    { uses: 1, word: 'ahmet' },
    { uses: 1, word: 'çalıştır' },
    { uses: 1, word: 'değiştir' },
    { uses: 1, word: 'dosyayi' },
    { uses: 1, word: 'güncelle' },
    { uses: 1, word: 'izmir' },
    { uses: 1, word: 'şunu' },
    { uses: 1, word: 'yine' },
  ]);
});

test('counts no skill, MCP call, edited file or model of a programmatic Claude Code session', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  const calls = toToolCalls('msg-1', [
    ['toolu_1', 'Skill', { skill: 'tdd' }],
    ['toolu_2', 'mcp__linear__save_issue', {}],
    ['toolu_3', 'Edit', { file_path: '/home/dev/shop/src/cart.ts' }],
  ]);

  await writeTranscript(claudeConfigDir, 'sdk-session', [{ ...calls, entrypoint: 'sdk-ts' }]);

  const profile = await buildProfile(claudeConfigDir);

  assert.equal(profile.claudeCode.tokens.output, 1);
  assert.equal(profile.skills.uses, 0);
  assert.equal(profile.mcpTools.uses, 0);
  assert.equal(profile.editedFiles.uses, 0);
  assert.equal(profile.models.uses, 0);
});

test('counts no MCP call, edited file or model of a programmatic Codex thread', async (context) => {
  const codexHome = await createTempDir(context);
  const edit = {
    changes: { '/home/dev/shop/src/cart.ts': { type: 'update' } },
    type: 'FileChange',
  };

  await writeRollout(codexHome, 'exec', [
    toSessionMeta('exec', 'codex_exec'),
    { payload: { model: 'gpt-5.6-sol' }, timestamp: '2026-10-01T09:00:00Z', type: 'turn_context' },
    toCodexMcpItem('call-1', 'save_issue'),
    toCodexItem('2026-10-01T09:02:00Z', edit),
    toTokenCount('2026-10-01T09:03:00Z', 100),
  ]);

  const profile = await buildProfile(MISSING, codexHome);

  assert.equal(profile.codex.tokens.input, 100);
  assert.equal(profile.mcpTools.uses, 0);
  assert.equal(profile.editedFiles.uses, 0);
  assert.equal(profile.models.uses, 0);
});

test('counts an MCP call once when an older Codex fork copies it with no end of its copy', async (context) => {
  const codexHome = await createTempDir(context);
  const forkMeta = { forked_from_id: 'parent', id: 'fork', originator: 'codex-tui', source: 'cli' };

  await writeRollout(codexHome, 'parent', [
    toSessionMeta('parent', 'codex-tui'),
    toCodexMcpItem('call-1', 'save_issue'),
  ]);

  await writeRollout(codexHome, 'fork', [
    { payload: forkMeta, timestamp: '2026-10-01T09:05:00Z', type: 'session_meta' },
    toSessionMeta('parent', 'codex-tui'),
    toCodexMcpItem('call-1', 'save_issue'),
  ]);

  const profile = await buildProfile(MISSING, codexHome);

  assert.equal(profile.mcpTools.uses, 1);
});

test('counts a typed skill once when a forked subagent copies it as a main thread record', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  const typedSkill = [
    toTypedRecord('2026-10-01T09:00:00Z', '<command-name>/wrapped</command-name>', {
      uuid: 'command-1',
    }),
    toTypedRecord('2026-10-01T09:00:01Z', 'Base directory for this skill: /s/wrapped', {
      isMeta: true,
      uuid: 'skill-text-1',
    }),
  ];

  await writeTranscript(claudeConfigDir, 'session', typedSkill);
  await writeTranscript(claudeConfigDir, join('session', 'subagents', 'agent-fork'), typedSkill);

  const profile = await buildProfile(claudeConfigDir);

  assert.equal(profile.skills.uses, 1);
});

// More distinct words than the counter keeps. Each word holds four letters, such as `abcd`.
function listDistinctWords(count) {
  const letters = 'abcdefghijklmnopqrstuvwxyz';

  return Array.from({ length: count }, (_, index) =>
    [0, 1, 2, 3]
      .map((place) => letters[Math.floor(index / letters.length ** place) % letters.length])
      .join(''),
  );
}

test('ranks a word typed often after the word counter is full', async (context) => {
  const claudeConfigDir = await createTempDir(context);

  await writePromptHistory(claudeConfigDir, [
    listDistinctWords(100_100).join(' '),
    'zorblax zorblax',
  ]);

  const profile = await buildProfile(claudeConfigDir);

  assert.deepEqual(profile.topWords[0], { uses: 2, word: 'zorblax' });
});
