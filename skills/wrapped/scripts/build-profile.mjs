import { createReadStream } from 'node:fs';
import { readdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';

// The `$id` of `schema/profile.schema.json` holds the same version.
const SCHEMA_VERSION = '1.0.0';

// The reader skips a longer line, so one record cannot exhaust memory. The longest line in real
// history was 4 MiB.
const MAX_LINE_BYTES = 32 * 1024 * 1024;

const NEWLINE = 0x0a;
const HOURS_PER_DAY = 24;
const TRANSCRIPT_EXTENSION = '.jsonl';

const COMMAND = /^\/([A-Za-z0-9][\w.:-]*)(?:\s|$)/u;
const BASH_MODE_PREFIX = '!';

// People write skill and command names, and the names leave the machine. The script drops any
// name that does not match, and the schema holds the same pattern.
const NAME = /^[A-Za-z0-9][\w.:/-]{0,99}$/u;
const MAX_TOP_NAMES = 10;

async function* readLines(path) {
  let pieces = [];
  let pendingBytes = 0;

  try {
    for await (const chunk of createReadStream(path)) {
      let start = 0;
      let end = chunk.indexOf(NEWLINE);

      while (end !== -1) {
        if (pendingBytes + end - start <= MAX_LINE_BYTES) {
          pieces.push(chunk.subarray(start, end));

          yield Buffer.concat(pieces).toString('utf8');
        }

        pieces = [];
        pendingBytes = 0;
        start = end + 1;
        end = chunk.indexOf(NEWLINE, start);
      }

      const rest = chunk.subarray(start);

      pendingBytes += rest.length;

      if (pendingBytes > MAX_LINE_BYTES) {
        pieces = [];
      } else {
        pieces.push(rest);
      }
    }
  } catch (error) {
    if (error.code === 'ENOENT') {
      return;
    }

    throw error;
  }

  if (pendingBytes > 0 && pendingBytes <= MAX_LINE_BYTES) {
    yield Buffer.concat(pieces).toString('utf8');
  }
}

function parseRecord(line) {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

async function listEntries(directory) {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return [];
    }

    throw error;
  }
}

function toLocalDay(time) {
  const date = new Date(time);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');

  return `${date.getFullYear()}-${month}-${day}`;
}

function addUses(usesByName, name, uses) {
  usesByName.set(name, (usesByName.get(name) ?? 0) + uses);
}

function rankNames(usesByName) {
  const ranked = [...usesByName]
    .map(([name, uses]) => ({ name, uses }))
    .toSorted((left, right) => right.uses - left.uses || left.name.localeCompare(right.name, 'en'));

  return {
    distinct: ranked.length,
    top: ranked.slice(0, MAX_TOP_NAMES),
    uses: ranked.reduce((total, entry) => total + entry.uses, 0),
  };
}

async function readPromptHistory(claudeConfigDir) {
  const activeDays = new Set();
  const commandUses = new Map();
  const promptsByHour = Array.from({ length: HOURS_PER_DAY }, () => 0);
  let prompts = 0;
  let firstAt = Infinity;
  let lastAt = -Infinity;

  for await (const line of readLines(join(claudeConfigDir, 'history.jsonl'))) {
    const entry = parseRecord(line);

    if (typeof entry?.display !== 'string' || !Number.isFinite(entry.timestamp)) {
      continue;
    }

    firstAt = Math.min(firstAt, entry.timestamp);
    lastAt = Math.max(lastAt, entry.timestamp);

    const command = COMMAND.exec(entry.display)?.[1];

    if (command !== undefined) {
      if (NAME.test(command)) {
        addUses(commandUses, command, 1);
      }

      continue;
    }

    if (entry.display.startsWith(BASH_MODE_PREFIX)) {
      continue;
    }

    prompts += 1;
    promptsByHour[new Date(entry.timestamp).getHours()] += 1;
    activeDays.add(toLocalDay(entry.timestamp));
  }

  return {
    activeDays: activeDays.size,
    commands: rankNames(commandUses),
    firstAt,
    lastAt,
    prompts,
    promptsByHour,
  };
}

function toTokenCount(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function toTokens(usage) {
  return {
    cacheCreationInput: toTokenCount(usage?.cache_creation_input_tokens),
    cacheReadInput: toTokenCount(usage?.cache_read_input_tokens),
    input: toTokenCount(usage?.input_tokens),
    output: toTokenCount(usage?.output_tokens),
  };
}

function sumTokens(usages) {
  const tokens = { cacheCreationInput: 0, cacheReadInput: 0, input: 0, output: 0 };

  for (const usage of usages) {
    for (const kind of Object.keys(tokens)) {
      tokens[kind] += usage[kind];
    }
  }

  return tokens;
}

function toSkillCall(block) {
  const isToolCall = block?.type === 'tool_use' && typeof block.id === 'string';
  const skill = block?.input?.skill;

  if (!isToolCall || block.name !== 'Skill' || typeof skill !== 'string' || !NAME.test(skill)) {
    return undefined;
  }

  return { id: block.id, skill };
}

async function readSession(transcripts) {
  // Claude Code writes one record for each content block of a message, and a forked subagent
  // copies the records of its parent. Each record repeats the message id with a usage snapshot,
  // and the last snapshot holds the most output tokens. The map holds one entry for each
  // assistant message of one session, so it does not grow with the whole history. A copied
  // record repeats its tool calls too, so the set holds the id of each skill call of the session.
  const usageByMessage = new Map();
  const skillCallIds = new Set();
  const skillUses = new Map();
  let firstAt = Infinity;
  let lastAt = -Infinity;

  for (const transcript of transcripts) {
    for await (const line of readLines(transcript)) {
      const record = parseRecord(line);
      const time = Date.parse(record?.timestamp);

      if (Number.isFinite(time)) {
        firstAt = Math.min(firstAt, time);
        lastAt = Math.max(lastAt, time);
      }

      const messageId = record?.message?.id;

      if (record?.type !== 'assistant' || typeof messageId !== 'string') {
        continue;
      }

      const usage = toTokens(record.message.usage);
      const kept = usageByMessage.get(messageId);

      if (kept === undefined || usage.output >= kept.output) {
        usageByMessage.set(messageId, usage);
      }

      const blocks = Array.isArray(record.message.content) ? record.message.content : [];

      for (const skillCall of blocks.map(toSkillCall)) {
        if (skillCall === undefined || skillCallIds.has(skillCall.id)) {
          continue;
        }

        skillCallIds.add(skillCall.id);
        addUses(skillUses, skillCall.skill, 1);
      }
    }
  }

  return {
    firstAt,
    hasAssistantMessage: usageByMessage.size > 0,
    lastAt,
    skillUses,
    tokens: sumTokens(usageByMessage.values()),
  };
}

function isTranscript(entry) {
  return entry.isFile() && entry.name.endsWith(TRANSCRIPT_EXTENSION);
}

async function listSubagentTranscripts(sessionDir) {
  const subagentsDir = join(sessionDir, 'subagents');
  const entries = await listEntries(subagentsDir);

  return entries.filter(isTranscript).map((entry) => join(subagentsDir, entry.name));
}

async function listSessionTranscripts(projectDir) {
  const transcriptsBySession = new Map();

  for (const entry of await listEntries(projectDir)) {
    const sessionId = basename(entry.name, TRANSCRIPT_EXTENSION);
    const transcripts = transcriptsBySession.get(sessionId) ?? [];

    if (isTranscript(entry)) {
      transcripts.push(join(projectDir, entry.name));
    }

    if (entry.isDirectory()) {
      transcripts.push(...(await listSubagentTranscripts(join(projectDir, entry.name))));
    }

    transcriptsBySession.set(sessionId, transcripts);
  }

  return transcriptsBySession.values();
}

async function readTranscripts(claudeConfigDir) {
  const projectsDir = join(claudeConfigDir, 'projects');
  const skillUses = new Map();
  let tokens = sumTokens([]);
  let sessions = 0;
  let firstAt = Infinity;
  let lastAt = -Infinity;

  for (const project of await listEntries(projectsDir)) {
    for (const transcripts of await listSessionTranscripts(join(projectsDir, project.name))) {
      const session = await readSession(transcripts);

      sessions += Number(session.hasAssistantMessage);
      tokens = sumTokens([tokens, session.tokens]);

      for (const [skill, uses] of session.skillUses) {
        addUses(skillUses, skill, uses);
      }

      firstAt = Math.min(firstAt, session.firstAt);
      lastAt = Math.max(lastAt, session.lastAt);
    }
  }

  return { firstAt, lastAt, sessions, skills: rankNames(skillUses), tokens };
}

function toPeriod(firstAt, lastAt) {
  if (firstAt > lastAt) {
    return null;
  }

  return { end: toLocalDay(lastAt), start: toLocalDay(firstAt) };
}

async function buildProfile(claudeConfigDir) {
  const promptHistory = await readPromptHistory(claudeConfigDir);
  const transcripts = await readTranscripts(claudeConfigDir);

  return {
    schemaVersion: SCHEMA_VERSION,
    period: toPeriod(
      Math.min(promptHistory.firstAt, transcripts.firstAt),
      Math.max(promptHistory.lastAt, transcripts.lastAt),
    ),
    claudeCode: {
      sessions: transcripts.sessions,
      prompts: promptHistory.prompts,
      activeDays: promptHistory.activeDays,
      promptsByHour: promptHistory.promptsByHour,
      tokens: transcripts.tokens,
      skills: transcripts.skills,
      commands: promptHistory.commands,
    },
  };
}

const { values: options } = parseArgs({ options: { output: { type: 'string' } } });
const claudeConfigDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
const json = `${JSON.stringify(await buildProfile(claudeConfigDir), null, 2)}\n`;

if (options.output === undefined) {
  process.stdout.write(json);
} else {
  await writeFile(options.output, json);
}
