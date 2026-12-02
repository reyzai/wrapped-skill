import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MAX_ACTIVE_HOURS,
  MAX_DISTINCT_NAMES,
  MAX_OWNER_NAME_LENGTH,
  MAX_SESSION_HOURS,
  MAX_TOP_NAMES,
  MODEL_VENDOR_PATTERN,
  NAME_PATTERN,
  OTHER_MODELS,
  SCHEMA_VERSION,
} from '../skills/wrapped/scripts/build-profile.mjs';
import {
  FILE_NAME_PATTERN,
  SECRET_FILE_NAME_PATTERN,
} from '../skills/wrapped/scripts/file-names.mjs';
import { MAX_PICKED_QUOTES } from '../skills/wrapped/scripts/quotes.mjs';
import { MAX_PROMPT_LENGTH, QUOTE_PATTERN } from '../skills/wrapped/scripts/scrub-quote.mjs';
import { SHELL_COMMAND_PATTERN } from '../skills/wrapped/scripts/shell-commands.mjs';
import {
  MAX_TOP_WORDS,
  MAX_WORD_LENGTH,
  WORD_PATTERN,
} from '../skills/wrapped/scripts/top-words.mjs';

import { SCHEMA, validateProfile } from './harness.js';

const PROFILE = {
  activeDays: 3,
  claudeCode: {
    activeDays: 2,
    commands: { distinctNames: 1, top: [{ name: 'clear', uses: 2 }], uses: 2 },
    models: { distinctNames: 1, top: [{ name: 'claude-opus-4-5', uses: 7 }], uses: 7 },
    promptHistoryPeriod: { end: '2026-10-03', start: '2026-09-30' },
    prompts: 4,
    promptsByHour: [1, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    promptsByWeekday: [0, 1, 2, 1, 0, 0, 0],
    sessions: 2,
    activeHours: 3.5,
    longestSessionHours: 2.4,
    skills: { distinctNames: 1, top: [{ name: 'anthropic-skills:docx', uses: 3 }], uses: 3 },
    tokens: { cacheCreationInput: 450, cacheReadInput: 6900, input: 118, output: 300 },
    transcriptPeriod: { end: '2026-10-02', start: '2026-10-01' },
    typedShellCommands: {
      distinctNames: 2,
      top: [
        { name: 'pnpm test', uses: 4 },
        { name: 'python3.12', uses: 1 },
      ],
      uses: 5,
    },
    editedFiles: {
      distinctNames: 3,
      top: [
        { name: 'cart.ts', uses: 3 },
        { name: '+page.svelte', uses: 1 },
        { name: '[slug].tsx', uses: 1 },
      ],
      uses: 5,
    },
    repeatedPrompts: 1,
    promptsWithPlease: 1,
    promptsWithThanks: 0,
    promptsWithSwearWord: 1,
    topWords: [
      { uses: 5, word: 'fix' },
      { uses: 2, word: 'tests' },
    ],
    stops: { interrupts: 2, rejections: 1, worstDay: { day: '2026-10-02', stops: 3 } },
    agentPhrases: { absolutelyRight: 1, apologies: 2 },
    quotes: {
      frustrated: ['why is this still red?!'],
      repeated: [{ text: 'run the tests', uses: 2 }],
    },
  },
  codex: {
    activeDays: 2,
    models: { distinctNames: 1, top: [{ name: 'gpt-5.6-sol', uses: 4 }], uses: 4 },
    promptHistoryPeriod: { end: '2026-10-04', start: '2026-10-01' },
    prompts: 3,
    promptsByHour: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    promptsByWeekday: [0, 0, 0, 2, 1, 0, 0],
    sessions: 2,
    activeHours: 1.2,
    longestSessionHours: 0.7,
    tokens: { cacheCreationInput: 0, cacheReadInput: 2100, input: 1500, output: 180 },
    transcriptPeriod: { end: '2026-10-03', start: '2026-10-01' },
    typedShellCommands: { distinctNames: 1, top: [{ name: 'git status', uses: 2 }], uses: 2 },
    editedFiles: { distinctNames: 1, top: [{ name: 'README.md', uses: 1 }], uses: 1 },
  },
  claudeChat: {
    activeDays: 1,
    promptHistoryPeriod: { end: '2026-09-12', start: '2026-09-12' },
    prompts: 2,
    promptsByHour: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    promptsByWeekday: [0, 0, 0, 0, 0, 2, 0],
    estimatedOutputTokens: 840,
    skills: { distinctNames: 1, top: [{ name: 'grilling', uses: 1 }], uses: 1 },
  },
  chatGpt: {
    activeDays: 1,
    promptHistoryPeriod: { end: '2026-08-03', start: '2026-08-03' },
    prompts: 1,
    promptsByHour: [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    promptsByWeekday: [1, 0, 0, 0, 0, 0, 0],
    estimatedOutputTokens: 120,
  },
  ownerName: 'Ada Lovelace',
  schemaVersion: '1.9.0',
};

const FIELDS_ADDED_IN_1_3_0 = [
  'repeatedPrompts',
  'promptsWithPlease',
  'promptsWithThanks',
  'promptsWithSwearWord',
  'stops',
  'agentPhrases',
  'quotes',
];

const FIELDS_ADDED_IN_1_4_0 = ['topWords', 'activeHours', 'longestSessionHours'];

const FIELDS_ADDED_IN_1_5_0 = ['editedFiles'];

const FIELDS_ADDED_IN_1_7_0 = ['promptsByWeekday'];

const AGENT_FIELDS_ADDED_IN_1_9_0 = ['typedShellCommands'];
const CHAT_FIELDS_ADDED_IN_1_9_0 = ['estimatedOutputTokens', 'skills'];

function withoutFields(block, fields) {
  return Object.fromEntries(Object.entries(block).filter(([field]) => !fields.includes(field)));
}

function withQuotes(quotes) {
  return { ...PROFILE, claudeCode: { ...PROFILE.claudeCode, quotes } };
}

function withTopWords(topWords) {
  return { ...PROFILE, claudeCode: { ...PROFILE.claudeCode, topWords } };
}

function withTypedShellCommandName(name) {
  const typedShellCommands = { distinctNames: 1, top: [{ name, uses: 1 }], uses: 1 };

  return { ...PROFILE, codex: { ...PROFILE.codex, typedShellCommands } };
}

function withEditedFileName(name) {
  const editedFiles = { distinctNames: 1, top: [{ name, uses: 1 }], uses: 1 };

  return { ...PROFILE, claudeCode: { ...PROFILE.claudeCode, editedFiles } };
}

function withSkillName(name) {
  const skills = { distinctNames: 1, top: [{ name, uses: 1 }], uses: 1 };

  return { ...PROFILE, claudeCode: { ...PROFILE.claudeCode, skills } };
}

test('accepts a complete profile', () => {
  assert.ok(validateProfile(PROFILE), JSON.stringify(validateProfile.errors));
});

const PERSON_FIELDS = [
  'commands',
  'editedFiles',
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

const MCP_TOOLS = {
  distinctNames: 2,
  top: [
    { name: 'linear__save_issue', uses: 3 },
    { name: 'plugin_figma_figma__get_screenshot', uses: 1 },
  ],
  uses: 4,
};

const MCP_SERVERS = {
  distinctNames: 2,
  top: [
    { name: 'linear', uses: 3 },
    { name: 'plugin_figma_figma', uses: 1 },
  ],
  uses: 4,
};

function toProfileOf1100() {
  const personFields = PERSON_FIELDS.map((field) => [field, PROFILE.claudeCode[field]]);
  const { agentPhrases, stops } = PROFILE.claudeCode;

  return {
    ...PROFILE,
    ...Object.fromEntries(personFields),
    mcpServers: MCP_SERVERS,
    mcpTools: MCP_TOOLS,
    quotes: {
      recent: PROFILE.claudeCode.quotes.frustrated,
      repeated: PROFILE.claudeCode.quotes.repeated,
    },
    claudeCode: withoutFields(PROFILE.claudeCode, PERSON_FIELDS),
    codex: { ...withoutFields(PROFILE.codex, PERSON_FIELDS), agentPhrases, stops },
    schemaVersion: '1.10.0',
  };
}

test('accepts a 1.10.0 profile with the counts of the person at the top level', () => {
  assert.ok(validateProfile(toProfileOf1100()), JSON.stringify(validateProfile.errors));
});

function toProfileOf1110() {
  const { quotes } = toProfileOf1100();

  return {
    ...toProfileOf1100(),
    quotes: { frustrated: quotes.recent, repeated: quotes.repeated },
    schemaVersion: '1.11.0',
  };
}

test('accepts a 1.11.0 profile with the frustrated prompts at the top level', () => {
  assert.ok(validateProfile(toProfileOf1110()), JSON.stringify(validateProfile.errors));
});

test('refuses top-level quotes that hold both the recent and the frustrated prompts', () => {
  const { quotes } = toProfileOf1110();

  assert.equal(
    validateProfile({ ...toProfileOf1110(), quotes: { ...quotes, recent: quotes.frustrated } }),
    false,
  );
});

test('refuses more frustrated prompts at the top level than the agent may pick', () => {
  const frustrated = Array.from({ length: MAX_PICKED_QUOTES + 1 }, (_, index) => `why ${index}`);

  assert.equal(
    validateProfile({ ...toProfileOf1110(), quotes: { frustrated, repeated: [] } }),
    false,
  );
});

test('refuses an MCP name that holds free text or a path', () => {
  for (const name of ['linear save', 'home/dev/keys', '']) {
    const mcpTools = { distinctNames: 1, top: [{ name, uses: 1 }], uses: 1 };

    assert.equal(validateProfile({ ...toProfileOf1100(), mcpTools }), false, name);
  }
});

test('refuses more distinct names than the script keeps', () => {
  const skills = { ...PROFILE.claudeCode.skills, distinctNames: MAX_DISTINCT_NAMES + 1 };

  assert.equal(validateProfile({ ...toProfileOf1100(), skills }), false);
});

test('accepts a 1.8.0 profile with the shell commands of the agent, and no 1.9.0 field', () => {
  const shellCommands = { distinctNames: 1, top: [{ name: 'python3', uses: 16 }], uses: 16 };
  const claudeCode = {
    ...withoutFields(PROFILE.claudeCode, AGENT_FIELDS_ADDED_IN_1_9_0),
    shellCommands,
  };
  const codex = { ...withoutFields(PROFILE.codex, AGENT_FIELDS_ADDED_IN_1_9_0), shellCommands };
  const claudeChat = withoutFields(PROFILE.claudeChat, CHAT_FIELDS_ADDED_IN_1_9_0);
  const chatGpt = withoutFields(PROFILE.chatGpt, CHAT_FIELDS_ADDED_IN_1_9_0);

  assert.ok(
    validateProfile({ ...PROFILE, chatGpt, claudeChat, claudeCode, codex, schemaVersion: '1.8.0' }),
    JSON.stringify(validateProfile.errors),
  );
});

test('refuses a chat skill name that holds free text or a path', () => {
  for (const name of ['see the keys', 'Users/dev/notes.md']) {
    const skills = { distinctNames: 1, top: [{ name, uses: 1 }], uses: 1 };
    const claudeChat = { ...PROFILE.claudeChat, skills };

    assert.equal(validateProfile({ ...PROFILE, claudeChat }), false, name);
  }
});

test('accepts a 1.7.0 profile with no chat blocks', () => {
  const { chatGpt: _chatGpt, claudeChat: _claudeChat, ...profile } = PROFILE;

  assert.ok(
    validateProfile({ ...profile, schemaVersion: '1.7.0' }),
    JSON.stringify(validateProfile.errors),
  );
});

test('refuses skills in the ChatGPT block and keeps them in the claude.ai block', () => {
  const chatGpt = { ...PROFILE.chatGpt, skills: PROFILE.claudeChat.skills };

  assert.equal(validateProfile({ ...PROFILE, chatGpt }), false);
  assert.ok(validateProfile(PROFILE), JSON.stringify(validateProfile.errors));
});

test('refuses tokens, sessions or words in a chat block', () => {
  const agentFields = {
    sessions: 2,
    tokens: PROFILE.codex.tokens,
    topWords: PROFILE.claudeCode.topWords,
  };

  for (const [field, value] of Object.entries(agentFields)) {
    const chatGpt = { ...PROFILE.chatGpt, [field]: value };

    assert.equal(validateProfile({ ...PROFILE, chatGpt }), false, field);
  }
});

test('accepts a 1.6.0 profile with no weekday counts', () => {
  const claudeCode = withoutFields(PROFILE.claudeCode, FIELDS_ADDED_IN_1_7_0);
  const codex = withoutFields(PROFILE.codex, FIELDS_ADDED_IN_1_7_0);

  assert.ok(
    validateProfile({ ...PROFILE, claudeCode, codex, schemaVersion: '1.6.0' }),
    JSON.stringify(validateProfile.errors),
  );
});

test('refuses weekday counts that are not seven counts', () => {
  const values = [
    [1, 2, 3, 4, 5, 6],
    [1, 2, 3, 4, 5, 6, 7, 8],
    [1, 2, 3, -1, 5, 6, 7],
    [1, 2, 3, 0.5, 5, 6, 7],
  ];

  for (const promptsByWeekday of values) {
    const codex = { ...PROFILE.codex, promptsByWeekday };

    assert.equal(validateProfile({ ...PROFILE, codex }), false, JSON.stringify(promptsByWeekday));
  }
});

test('accepts a 1.4.0 profile with no shell commands and no edited files', () => {
  const claudeCode = withoutFields(PROFILE.claudeCode, FIELDS_ADDED_IN_1_5_0);
  const codex = withoutFields(PROFILE.codex, FIELDS_ADDED_IN_1_5_0);

  assert.ok(
    validateProfile({ ...PROFILE, claudeCode, codex, schemaVersion: '1.4.0' }),
    JSON.stringify(validateProfile.errors),
  );
});

test('refuses a shell command name with a path, an argument, a value or a third word', () => {
  const names = [
    './run.sh',
    '/usr/bin/env',
    'pnpm test src/cart.ts',
    'FOO=bar',
    'acme:deploy',
    'https://acme.dev',
    'Pnpm test',
    'pnpm  test',
    'pnpm --filter',
    'a'.repeat(33),
    '',
  ];

  for (const name of names) {
    assert.equal(validateProfile(withTypedShellCommandName(name)), false, name);
  }
});

test('refuses an edited file name with a folder, a leading dot or a space', () => {
  for (const name of ['src/cart.ts', String.raw`src\cart.ts`, '.env', 'acme plan.md', '']) {
    assert.equal(validateProfile(withEditedFileName(name)), false, name);
  }
});

test('refuses an edited file name that looks like a key or a secrets file, in any case', () => {
  const names = [
    'server.pem',
    'Server.PEM',
    'tls.key',
    'AuthKey_ABC.p8',
    'ID_RSA',
    'id_ed25519.pub',
    'client_secret.json',
    'Secrets.yaml',
    'aws-credentials.json',
    'oauth_creds.json',
    'passwords.txt',
    'production.env',
    'prod.env.local',
    'env.production',
    'token.json',
    'auth.json',
    'sa-key.json',
    'dev.vars',
    'wp-config.php',
    'kubeconfig',
    'terraform.tfvars',
  ];

  for (const name of names) {
    assert.equal(validateProfile(withEditedFileName(name)), false, name);
  }
});

test('accepts an edited file name with a secret word inside another word', () => {
  for (const name of ['tokenizer.ts', 'keyboard.tsx', 'environment.ts', 'story-player.tsx']) {
    assert.ok(validateProfile(withEditedFileName(name)), name);
  }
});

test('refuses more shell commands or edited files than the cap', () => {
  const top = Array.from({ length: MAX_TOP_NAMES + 1 }, (_, index) => ({
    name: `tool${index}`,
    uses: 1,
  }));

  const ranking = { distinctNames: top.length, top, uses: top.length };

  assert.equal(
    validateProfile({ ...PROFILE, codex: { ...PROFILE.codex, typedShellCommands: ranking } }),
    false,
  );
  assert.equal(
    validateProfile({ ...PROFILE, codex: { ...PROFILE.codex, editedFiles: ranking } }),
    false,
  );
});

test('accepts a 1.3.0 profile with no top words and no active hours', () => {
  const claudeCode = withoutFields(PROFILE.claudeCode, [
    ...FIELDS_ADDED_IN_1_4_0,
    ...FIELDS_ADDED_IN_1_5_0,
  ]);

  const codex = withoutFields(PROFILE.codex, [...FIELDS_ADDED_IN_1_4_0, ...FIELDS_ADDED_IN_1_5_0]);

  assert.ok(
    validateProfile({ ...PROFILE, claudeCode, codex, schemaVersion: '1.3.0' }),
    JSON.stringify(validateProfile.errors),
  );
});

test('refuses active hours below zero or over the cap', () => {
  const values = [
    ['activeHours', -0.1],
    ['activeHours', MAX_ACTIVE_HOURS + 0.1],
    ['longestSessionHours', -0.1],
    ['longestSessionHours', MAX_SESSION_HOURS + 0.1],
  ];

  for (const [field, hours] of values) {
    const codex = { ...PROFILE.codex, [field]: hours };

    assert.equal(validateProfile({ ...PROFILE, codex }), false, `${field}: ${hours}`);
  }
});

test('refuses top words in the Codex CLI block', () => {
  const codex = { ...PROFILE.codex, topWords: PROFILE.claudeCode.topWords };

  assert.equal(validateProfile({ ...PROFILE, codex }), false);
});

test('refuses more top words than the cap', () => {
  const topWords = Array.from({ length: MAX_TOP_WORDS + 1 }, () => ({ uses: 1, word: 'fix' }));

  assert.equal(validateProfile(withTopWords(topWords)), false);
});

test('refuses a top word with a capital, a digit, a space or a leading mark', () => {
  for (const word of ['Fix', 'fix2', 'fix it', '', 'İzmir', '\u0301fix']) {
    assert.equal(validateProfile(withTopWords([{ uses: 1, word }])), false, word);
  }
});

test('accepts a top word of any length in any script', () => {
  const words = ['zorblax', 'çalıştır', 'größe', 'éclat', 'тест', 'हिंदी', '日本語', 'a'.repeat(40)];

  for (const word of words) {
    assert.ok(
      validateProfile(withTopWords([{ uses: 1, word }])),
      JSON.stringify(validateProfile.errors),
    );
  }
});

test('accepts a 1.2.0 profile with no counts and no quotes of 1.3.0', () => {
  const claudeCode = withoutFields(PROFILE.claudeCode, [
    ...FIELDS_ADDED_IN_1_3_0,
    ...FIELDS_ADDED_IN_1_4_0,
    ...FIELDS_ADDED_IN_1_5_0,
  ]);

  const codex = withoutFields(PROFILE.codex, [...FIELDS_ADDED_IN_1_4_0, ...FIELDS_ADDED_IN_1_5_0]);

  assert.ok(
    validateProfile({ ...PROFILE, claudeCode, codex, schemaVersion: '1.2.0' }),
    JSON.stringify(validateProfile.errors),
  );
});

test('refuses the prompt counts and the quotes of 1.3.0 in the Codex CLI block', () => {
  const fields = FIELDS_ADDED_IN_1_3_0.filter(
    (field) => !['stops', 'agentPhrases'].includes(field),
  );

  for (const field of fields) {
    const codex = { ...PROFILE.codex, [field]: PROFILE.claudeCode[field] };

    assert.equal(validateProfile({ ...PROFILE, codex }), false, field);
  }
});

test('accepts a quote longer than 80 code points', () => {
  const text = 'a'.repeat(81);

  assert.ok(validateProfile(withQuotes({ frustrated: [text], repeated: [{ text, uses: 2 }] })));
});

test('refuses more quotes of a kind than the agent may pick', () => {
  const frustrated = Array.from({ length: MAX_PICKED_QUOTES + 1 }, (_, index) => `why ${index}`);

  assert.equal(validateProfile(withQuotes({ frustrated, repeated: [] })), false);
});

test('refuses a quote that holds an email, a URL or a path', () => {
  for (const text of ['mail dev@example.com', 'open https://example.com', 'fix src/cart.ts']) {
    assert.equal(validateProfile(withQuotes({ frustrated: [text], repeated: [] })), false, text);
  }
});

test('refuses a quote with a fullwidth sign, a format character or a C1 control', () => {
  const texts = [
    'mail dev＠example.com',
    'see ／etc',
    'C：＼x',
    'zero\u200Bw',
    'bidi \u202E',
    'c1 \u0085 x',
  ];

  for (const text of texts) {
    assert.equal(validateProfile(withQuotes({ frustrated: [text], repeated: [] })), false, text);
  }
});

test('counts the quote length in code points', () => {
  const text = `${'go '.repeat(20)}${'😀'.repeat(20)}`;

  assert.ok(
    validateProfile(withQuotes({ frustrated: [text], repeated: [] })),
    JSON.stringify(validateProfile.errors),
  );
});

test('accepts a 1.0.0 profile with no owner name', () => {
  const { activeDays: _activeDays, codex: _codex, ownerName: _ownerName, ...profile } = PROFILE;

  const claudeCode = withoutFields(PROFILE.claudeCode, [
    'models',
    ...FIELDS_ADDED_IN_1_3_0,
    ...FIELDS_ADDED_IN_1_4_0,
    ...FIELDS_ADDED_IN_1_5_0,
  ]);

  assert.ok(
    validateProfile({ ...profile, claudeCode, schemaVersion: '1.0.0' }),
    JSON.stringify(validateProfile.errors),
  );
});

test('accepts a profile with only the Codex CLI block', () => {
  const { claudeCode: _claudeCode, ...profile } = PROFILE;

  assert.ok(validateProfile(profile), JSON.stringify(validateProfile.errors));
});

test('refuses a profile with no agent block, even with chat blocks', () => {
  const { claudeCode: _claudeCode, codex: _codex, ...profile } = PROFILE;

  assert.equal(validateProfile(profile), false);
});

test('refuses a command or skill ranking in the Codex CLI block', () => {
  const ranking = { distinctNames: 1, top: [{ name: 'review', uses: 1 }], uses: 1 };

  assert.equal(
    validateProfile({ ...PROFILE, codex: { ...PROFILE.codex, commands: ranking } }),
    false,
  );
  assert.equal(
    validateProfile({ ...PROFILE, codex: { ...PROFILE.codex, skills: ranking } }),
    false,
  );
});

function withCodexModelName(name) {
  const models = { distinctNames: 1, top: [{ name, uses: 1 }], uses: 1 };

  return { ...PROFILE, codex: { ...PROFILE.codex, models } };
}

test('accepts the model names of known vendors and the other group', () => {
  for (const name of ['claude-opus-4-5', 'gpt-5.6-sol', 'o3', 'codex-auto-review', 'other']) {
    assert.ok(validateProfile(withCodexModelName(name)), name);
  }
});

test('refuses a model name of no known vendor or with free text', () => {
  assert.equal(validateProfile(withCodexModelName('acme-deploy-7')), false);
  assert.equal(validateProfile(withCodexModelName('gpt my model')), false);
  assert.equal(validateProfile(withCodexModelName('others')), false);
});

test('refuses an owner name that is empty, too long or holds a control character', () => {
  assert.equal(validateProfile({ ...PROFILE, ownerName: '' }), false);
  assert.equal(
    validateProfile({ ...PROFILE, ownerName: 'a'.repeat(MAX_OWNER_NAME_LENGTH + 1) }),
    false,
  );
  assert.equal(validateProfile({ ...PROFILE, ownerName: 'Ada\nLovelace' }), false);
});

test('refuses a field that the schema does not name', () => {
  const profile = { ...PROFILE, claudeCode: { ...PROFILE.claudeCode, prompt: 'fix the bug' } };

  assert.equal(validateProfile(profile), false);
});

test('refuses a skill name that holds free text or a path', () => {
  assert.equal(validateProfile(withSkillName('see the keys')), false);
  assert.equal(validateProfile(withSkillName('home/dev/keys')), false);
});

test('refuses a period day that is not a calendar date', () => {
  const transcriptPeriod = { end: '2026-10-03T08:00:00Z', start: '2026-09-30' };
  const profile = { ...PROFILE, claudeCode: { ...PROFILE.claudeCode, transcriptPeriod } };

  assert.equal(validateProfile(profile), false);
});

test('agrees with the script on the version, the name pattern and the caps', () => {
  assert.ok(SCHEMA.properties.schemaVersion.enum.includes(SCHEMA_VERSION));
  assert.ok(SCHEMA.$id.endsWith(`/${SCHEMA_VERSION}.json`), SCHEMA.$id);
  assert.equal(SCHEMA.$defs.name.pattern, NAME_PATTERN.source);
  assert.equal(SCHEMA.$defs.modelName.pattern, `${MODEL_VENDOR_PATTERN.source}|^${OTHER_MODELS}$`);
  assert.equal(SCHEMA.$defs.rankingShape.properties.top.maxItems, MAX_TOP_NAMES);
  assert.equal(SCHEMA.properties.ownerName.maxLength, MAX_OWNER_NAME_LENGTH);
  assert.equal(
    SCHEMA.$defs.quote.pattern,
    QUOTE_PATTERN.source.replace('[^', String.raw`[^\u0000-\u001f\u007f`),
  );
  assert.equal(SCHEMA.$defs.repeatedQuotes.maxItems, MAX_PICKED_QUOTES);
  assert.equal(SCHEMA.$defs.quotes.properties.frustrated.maxItems, MAX_PICKED_QUOTES);
  assert.equal(SCHEMA.$defs.recentQuotes.properties.recent.maxItems, MAX_PICKED_QUOTES);
  assert.equal(SCHEMA.$defs.legacyQuotes.properties.frustrated.maxItems, MAX_PICKED_QUOTES);
  assert.equal(SCHEMA.$defs.quote.maxLength, MAX_PROMPT_LENGTH);
  assert.equal(SCHEMA.$defs.word.maxLength, MAX_WORD_LENGTH);
  assert.equal(SCHEMA.$defs.topWords.maxItems, MAX_TOP_WORDS);
  assert.equal(SCHEMA.$defs.rankingShape.properties.distinctNames.maximum, MAX_DISTINCT_NAMES);
  assert.equal(SCHEMA.$defs.word.pattern, WORD_PATTERN.source);
  assert.equal(SCHEMA.$defs.activeHours.maximum, MAX_ACTIVE_HOURS);
  assert.equal(SCHEMA.$defs.longestSessionHours.maximum, MAX_SESSION_HOURS);
  assert.equal(SCHEMA.$defs.shellCommand.pattern, SHELL_COMMAND_PATTERN.source);
  assert.equal(SCHEMA.$defs.fileName.pattern, FILE_NAME_PATTERN.source);
  assert.equal(
    SCHEMA.$defs.fileName.not.pattern,
    SECRET_FILE_NAME_PATTERN.source.replaceAll(/[a-z]/gu, (letter) => {
      return `[${letter}${letter.toUpperCase()}]`;
    }),
  );
});
