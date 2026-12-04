import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { FIXTURES, MISSING, runScript, SCRIPT, TIME_ZONE, validateProfile } from './harness.js';

// The time zone keeps UTC+3 all year, so 09:00 UTC is hour 12 of the local day.
const NOON_HOUR = 12;
const TUESDAY = 1;

// A Tuesday that no fixture history holds.
const SENT_AT = '2026-05-05T09:00:00Z';
const SENT_AT_SECONDS = Date.parse(SENT_AT) / 1000;

const BROKEN_EXPORT_FILES = [
  { content: '[{"a":1}', fileKind: 'a cut-off', problem: 'ends before its top-level array closes' },
  { content: '{}', fileKind: 'a non-array', problem: 'holds no top-level array of objects' },
  { content: '', fileKind: 'an empty', problem: 'holds no top-level array of objects' },
  {
    content: ' \n\t',
    fileKind: 'a whitespace-only',
    problem: 'holds no top-level array of objects',
  },
];

async function createExportDir(context, conversationsByFileName) {
  const exportDir = await mkdtemp(join(tmpdir(), 'wrapped-export-'));

  context.after(() => rm(exportDir, { force: true, recursive: true }));

  for (const [fileName, conversations] of Object.entries(conversationsByFileName)) {
    await writeFile(join(exportDir, fileName), JSON.stringify(conversations));
  }

  return exportDir;
}

function runWithExports(args, claudeConfigDir = `${FIXTURES}history`) {
  return runScript(process.execPath, [SCRIPT, ...args], {
    env: { HOME: MISSING, CLAUDE_CONFIG_DIR: claudeConfigDir, CODEX_HOME: MISSING, TZ: TIME_ZONE },
    maxBuffer: 1024 * 1024,
  });
}

async function buildProfile(args) {
  const { stderr, stdout } = await runWithExports(args);

  return { profile: JSON.parse(stdout), stderr };
}

function determineUnreadableFileSkipReason() {
  if (process.platform === 'win32') {
    return 'Windows ignores the read bits of chmod, so the test cannot make a file unreadable.';
  }

  if (process.getuid() === 0) {
    return 'Root reads a file that has no read permission.';
  }

  return undefined;
}

function toClaudeChatMessage(sender, text) {
  return { created_at: SENT_AT, sender, text };
}

function toChatGptNode(id, message) {
  return { children: [], id, message, parent: null };
}

function toChatGptMessage(role, parts, fields = {}) {
  return {
    author: { role },
    content: { content_type: 'text', parts },
    create_time: SENT_AT_SECONDS,
    metadata: {},
    recipient: 'all',
    ...fields,
  };
}

function toChatGptConversation(messages) {
  const mapping = Object.fromEntries(
    messages.map((message, index) => [`node-${index}`, toChatGptNode(`node-${index}`, message)]),
  );

  return { create_time: SENT_AT_SECONDS, mapping, title: 'Weekly plan' };
}

test('counts the messages that the user sent in a claude.ai export, and not the replies', async (context) => {
  const exportDir = await createExportDir(context, {
    'conversations.json': [
      {
        chat_messages: [
          toClaudeChatMessage('human', 'plan the launch week'),
          toClaudeChatMessage('assistant', 'Here is a plan.'),
          toClaudeChatMessage('human', 'add a day for the demo'),
        ],
        name: 'Launch',
      },
      { chat_messages: [toClaudeChatMessage('human', 'tidy the cart')], name: 'Cart' },
    ],
  });

  const { profile: withoutExport } = await buildProfile([]);
  const { profile } = await buildProfile(['--claude-chat-export', exportDir]);

  assert.ok(validateProfile(profile), JSON.stringify(validateProfile.errors));
  assert.equal('claudeChat' in withoutExport, false);
  assert.equal(profile.claudeChat.prompts, 3);
  assert.equal(profile.claudeChat.activeDays, 1);
  assert.equal(profile.claudeChat.promptsByHour[NOON_HOUR], 3);
  assert.equal(profile.claudeChat.promptsByWeekday[TUESDAY], 3);
  assert.deepEqual(profile.claudeChat.promptHistoryPeriod, {
    end: '2026-05-05',
    start: '2026-05-05',
  });
  assert.equal(profile.activeDays, withoutExport.activeDays + 1);
  assert.equal('chatGpt' in profile, false);
});

test('counts the typed messages of a ChatGPT export, and no hidden message or custom instructions', async (context) => {
  const hidden = { is_visually_hidden_from_conversation: true };

  const exportDir = await createExportDir(context, {
    'conversations.json': [
      toChatGptConversation([
        toChatGptMessage('system', ['You are ChatGPT.'], { metadata: hidden }),
        toChatGptMessage('user', ['About me: I build shops.'], {
          metadata: { is_user_system_message: true },
        }),
        toChatGptMessage('user', ['hidden context'], { metadata: hidden }),
        {
          ...toChatGptMessage('user', []),
          content: { content_type: 'user_editable_context', user_instructions: 'Be brief.' },
        },
        toChatGptMessage('user', ['say "]}" and \\ then stop']),
        toChatGptMessage('assistant', ['"]}" and \\']),
        toChatGptMessage('user', ['now a shorter one']),
      ]),
    ],
  });

  const { profile } = await buildProfile(['--chatgpt-export', exportDir]);

  assert.ok(validateProfile(profile), JSON.stringify(validateProfile.errors));
  assert.equal(profile.chatGpt.prompts, 2);
  assert.equal(profile.chatGpt.promptsByHour[NOON_HOUR], 2);
  assert.equal('claudeChat' in profile, false);
});

test('ranks the names that the user typed as a slash command at the start of a claude.ai prompt', async (context) => {
  const exportDir = await createExportDir(context, {
    'conversations.json': [
      {
        chat_messages: [
          toClaudeChatMessage('human', '/grilling plan the launch week'),
          toClaudeChatMessage('human', '/grilling'),
          toClaudeChatMessage('human', '/grilling\nplan the demo day'),
          toClaudeChatMessage('human', '/review\tthe cart'),
          toClaudeChatMessage('human', '/tmp is full'),
          toClaudeChatMessage('human', '/Users/dev/notes.md is out of date'),
          toClaudeChatMessage('human', '/'),
          toClaudeChatMessage('human', '//cdn.example.com/app.js is down'),
          toClaudeChatMessage('human', '/https://example.com is down'),
          toClaudeChatMessage('human', '/ghp_16C7e42F292c6912E7710c838347Ae178B4a'),
          toClaudeChatMessage('human', 'run /grilling on the plan'),
          toClaudeChatMessage('assistant', '/grilling'),
        ],
        name: 'Launch',
      },
    ],
  });

  const { profile } = await buildProfile(['--claude-chat-export', exportDir]);

  assert.ok(validateProfile(profile), JSON.stringify(validateProfile.errors));
  assert.deepEqual(profile.claudeChat.skills, {
    distinctNames: 3,
    top: [
      { name: 'grilling', uses: 3 },
      { name: 'review', uses: 1 },
      { name: 'tmp', uses: 1 },
    ],
    uses: 5,
  });
});

test('ranks no slash name of a claude.ai export that is a host or an address', async (context) => {
  const exportDir = await createExportDir(context, {
    'conversations.json': [
      {
        chat_messages: [
          toClaudeChatMessage('human', '/grilling'),
          toClaudeChatMessage('human', '/10.0.0.5:8080 is down'),
          toClaudeChatMessage('human', '/db.internal.acme.com is down'),
        ],
        name: 'Launch',
      },
    ],
  });

  const { profile } = await buildProfile(['--claude-chat-export', exportDir]);

  assert.deepEqual(profile.claudeChat.skills.top, [{ name: 'grilling', uses: 1 }]);
});

test('leaves the skills out of a claude.ai block with no slash prompt', async (context) => {
  const exportDir = await createExportDir(context, {
    'conversations.json': [
      { chat_messages: [toClaudeChatMessage('human', 'plan the launch week')], name: 'Launch' },
    ],
  });

  const { profile } = await buildProfile(['--claude-chat-export', exportDir]);

  assert.equal('skills' in profile.claudeChat, false);
});

test('estimates the reply tokens of a claude.ai export from the code points of the visible reply text', async (context) => {
  const toolCall = { input: { query: 'launch week' }, name: 'web_search', type: 'tool_use' };

  const replyWithContent = {
    ...toClaudeChatMessage('assistant', '🙂🙂🙂 ok'),
    content: [
      { thinking: 'The user wants a plan.', type: 'thinking' },
      { text: '🙂🙂🙂 ok', type: 'text' },
      toolCall,
    ],
  };

  const exportDir = await createExportDir(context, {
    'conversations.json': [
      {
        chat_messages: [
          toClaudeChatMessage('human', 'plan the launch week'),
          replyWithContent,
          toClaudeChatMessage('assistant', 'Fixed!'),
        ],
        name: 'Launch',
      },
    ],
  });

  const { profile } = await buildProfile(['--claude-chat-export', exportDir]);

  assert.ok(validateProfile(profile), JSON.stringify(validateProfile.errors));
  assert.equal(profile.claudeChat.estimatedOutputTokens, 3);
});

test('estimates the reply tokens of a ChatGPT export from the parts of its replies to the user, and ranks no skills', async (context) => {
  const hidden = { is_visually_hidden_from_conversation: true };

  const exportDir = await createExportDir(context, {
    'conversations.json': [
      toChatGptConversation([
        toChatGptMessage('user', ['/grilling plan the week']),
        toChatGptMessage('assistant', ['Rest on Friday.']),
        toChatGptMessage('assistant', ['Ship', 'it']),
        toChatGptMessage('assistant', ['x'.repeat(40)], { metadata: hidden }),
        toChatGptMessage('tool', ['y'.repeat(40)]),
        toChatGptMessage('assistant', ['The user builds shops.'], { recipient: 'bio' }),
        {
          ...toChatGptMessage('assistant', []),
          content: { content_type: 'code', text: 'z'.repeat(40) },
        },
      ]),
    ],
  });

  const { profile } = await buildProfile(['--chatgpt-export', exportDir]);

  assert.ok(validateProfile(profile), JSON.stringify(validateProfile.errors));
  assert.equal(profile.chatGpt.estimatedOutputTokens, 5);
  assert.equal('skills' in profile.chatGpt, false);
});

test('counts the prompts of each part of a split ChatGPT export, and reads no other file', async (context) => {
  const exportDir = await createExportDir(context, {
    'conversations-000.json': [toChatGptConversation([toChatGptMessage('user', ['first part'])])],
    'conversations-001.json': [toChatGptConversation([toChatGptMessage('user', ['second part'])])],
    'user.json': [toChatGptConversation([toChatGptMessage('user', ['not a conversation file'])])],
  });

  const { profile } = await buildProfile(['--chatgpt-export', exportDir]);

  assert.equal(profile.chatGpt.prompts, 2);
});

test('counts the typed text of a ChatGPT prompt with an image, and no image alone', async (context) => {
  const image = { asset_pointer: 'file-service://file-1', content_type: 'image_asset_pointer' };

  const withImage = {
    ...toChatGptMessage('user', []),
    content: { content_type: 'multimodal_text', parts: [image, 'what is on this receipt?'] },
  };

  const imageAlone = {
    ...toChatGptMessage('user', []),
    content: { content_type: 'multimodal_text', parts: [image] },
  };

  const exportDir = await createExportDir(context, {
    'conversations.json': [toChatGptConversation([withImage, imageAlone])],
  });

  const { profile } = await buildProfile(['--chatgpt-export', exportDir]);

  assert.equal(profile.chatGpt.prompts, 1);
});

test('skips a ChatGPT conversation over 64 MiB, with its replies, and says so', async (context) => {
  const oversized = toChatGptConversation([
    toChatGptMessage('user', ['in a huge chat']),
    toChatGptMessage('assistant', ['A long reply.']),
  ]);

  const kept = toChatGptConversation([
    toChatGptMessage('user', ['in a small chat']),
    toChatGptMessage('assistant', ['Done.']),
  ]);

  const exportDir = await createExportDir(context, {
    'conversations.json': [{ ...oversized, title: 'x'.repeat(64 * 1024 * 1024) }, kept],
  });

  const { profile, stderr } = await buildProfile(['--chatgpt-export', exportDir]);

  assert.equal(profile.chatGpt.prompts, 1);
  assert.equal(profile.chatGpt.estimatedOutputTokens, 1);
  assert.equal(stderr, 'Skipped ChatGPT conversations over 64 MiB: 1.\n');
});

test('reads an export that starts with a byte order mark', async (context) => {
  const exportDir = await createExportDir(context, {});
  const conversation = toChatGptConversation([toChatGptMessage('user', ['plan the week'])]);

  await writeFile(join(exportDir, 'conversations.json'), `\uFEFF${JSON.stringify([conversation])}`);

  const { profile } = await buildProfile(['--chatgpt-export', exportDir]);

  assert.equal(profile.chatGpt.prompts, 1);
});

test('skips a conversation that holds no valid JSON and says so', async (context) => {
  const exportDir = await createExportDir(context, {});
  const kept = toChatGptConversation([toChatGptMessage('user', ['in a valid chat'])]);

  await writeFile(
    join(exportDir, 'conversations.json'),
    `[{ "title": "cut", "mapping": not-json }, ${JSON.stringify(kept)}]`,
  );

  const { profile, stderr } = await buildProfile(['--chatgpt-export', exportDir]);

  assert.equal(profile.chatGpt.prompts, 1);
  assert.equal(stderr, 'Skipped ChatGPT conversations that hold no valid JSON: 1.\n');
});

test('fails with a clear error when the export folder holds no conversations.json', async (context) => {
  const exportDir = await createExportDir(context, { 'users.json': [] });

  await assert.rejects(runWithExports(['--claude-chat-export', exportDir]), {
    code: 1,
    stderr: `Found no conversations.json and no conversations-000.json in ${exportDir}. Pass the folder of the unzipped export.\n`,
  });
});

for (const { content, fileKind, problem } of BROKEN_EXPORT_FILES) {
  test(`fails with a clear error on ${fileKind} conversations file`, async (context) => {
    const exportDir = await createExportDir(context, {});
    const path = join(exportDir, 'conversations.json');

    await writeFile(path, content);

    await assert.rejects(runWithExports(['--chatgpt-export', exportDir]), {
      code: 1,
      stderr: `The export file ${path} ${problem}.\n`,
    });
  });
}

test(
  'fails with a clear error when the script cannot read a conversations file',
  { skip: determineUnreadableFileSkipReason() },
  async (context) => {
    const exportDir = await createExportDir(context, {});
    const path = join(exportDir, 'conversations.json');

    await writeFile(path, '[]');
    await chmod(path, 0o000);

    await assert.rejects(runWithExports(['--claude-chat-export', exportDir]), {
      code: 1,
      stderr: `The script cannot read the export file ${path}: EACCES.\n`,
    });
  },
);

test('makes no profile from a chat export alone', async (context) => {
  const exportDir = await createExportDir(context, {
    'conversations.json': [
      { chat_messages: [toClaudeChatMessage('human', 'plan the launch week')], name: 'Launch' },
    ],
  });

  await assert.rejects(runWithExports(['--claude-chat-export', exportDir], MISSING), {
    code: 1,
    stderr: 'Found no Claude Code or Codex history on this machine. The script made no profile.\n',
  });
});
