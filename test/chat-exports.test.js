import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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

const validate = addFormats(new Ajv2020({ strict: true })).compile(SCHEMA);

// Istanbul keeps UTC+3 all year, so 09:00 UTC is hour 12 of the local day.
const TIME_ZONE = 'Europe/Istanbul';
const TUESDAY = 1;

// A Tuesday that no fixture history holds.
const SENT_AT = '2026-05-05T09:00:00Z';
const SENT_AT_SECONDS = Date.parse(SENT_AT) / 1000;

const runScript = promisify(execFile);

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

  assert.ok(validate(profile), JSON.stringify(validate.errors));
  assert.equal('claudeChat' in withoutExport, false);
  assert.equal(profile.claudeChat.prompts, 3);
  assert.equal(profile.claudeChat.activeDays, 1);
  assert.equal(profile.claudeChat.promptsByHour[12], 3);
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

  assert.ok(validate(profile), JSON.stringify(validate.errors));
  assert.equal(profile.chatGpt.prompts, 2);
  assert.equal(profile.chatGpt.promptsByHour[12], 2);
  assert.equal('claudeChat' in profile, false);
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

test('skips a ChatGPT conversation over 64 MiB and says so', async (context) => {
  const oversized = toChatGptConversation([toChatGptMessage('user', ['in a huge chat'])]);
  const kept = toChatGptConversation([toChatGptMessage('user', ['in a small chat'])]);

  const exportDir = await createExportDir(context, {
    'conversations.json': [{ ...oversized, title: 'x'.repeat(64 * 1024 * 1024) }, kept],
  });

  const { profile, stderr } = await buildProfile(['--chatgpt-export', exportDir]);

  assert.equal(profile.chatGpt.prompts, 1);
  assert.equal(stderr, 'Skipped ChatGPT conversations over 64 MiB: 1.\n');
});

test('fails with a clear error when the export folder holds no conversations.json', async (context) => {
  const exportDir = await createExportDir(context, { 'users.json': [] });

  await assert.rejects(runWithExports(['--claude-chat-export', exportDir]), {
    code: 1,
    stderr: `Found no conversations.json and no conversations-000.json in ${exportDir}. Pass the folder of the unzipped export.\n`,
  });
});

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
