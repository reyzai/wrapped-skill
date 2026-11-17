import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { parseArgs, promisify } from 'node:util';

// The `$id` of `schema/profile.schema.json` holds the same version.
export const SCHEMA_VERSION = '1.1.0';

// The schema holds the same cap.
export const MAX_OWNER_NAME_LENGTH = 100;

const DEFAULT_ORIGIN = 'https://wrapped.reyz.ai';
const UPLOAD_TIMEOUT_MS = 30_000;
const CREATED = 201;
const NO_CONTENT = 204;
const NOT_FOUND = 404;
const LAST_C0_CONTROL = 0x1f;
const DELETE = 0x7f;

// People write skill and command names. Each name leaves the machine as typed. The schema holds
// the same pattern.
export const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/u;

export const MAX_TOP_NAMES = 10;

// A counter ignores a new name past this bound. Real history held fewer than 30 names of a kind.
const MAX_DISTINCT_NAMES = 1000;

// The reader skips a longer line. The longest line in real history was 4 MiB.
const MAX_LINE_BYTES = 32 * 1024 * 1024;

const NEWLINE = 0x0a;
const HOURS_PER_DAY = 24;
const TRANSCRIPT_EXTENSION = '.jsonl';

const COMMAND_PATTERN = /^\/([A-Za-z0-9][\w.:-]*)(?:\s+([\s\S]*))?$/u;
const BASH_MODE_PREFIX = '!';

// Claude Code writes the slash command that the developer typed in this tag.
const TYPED_COMMAND_PATTERN = /<command-name>\/([^<]+)<\/command-name>/u;

// Claude Code writes the text of a skill in a meta record that starts with this prefix.
const SKILL_TEXT_PREFIX = 'Base directory for this skill';

const ZERO_TOKENS = Object.freeze({
  cacheCreationInput: 0,
  cacheReadInput: 0,
  input: 0,
  output: 0,
});

class NameCounter {
  #usesByName = new Map();

  count(name) {
    if (NAME_PATTERN.test(name)) {
      this.#add(name, 1);
    }
  }

  merge(counter) {
    for (const [name, uses] of counter.#usesByName) {
      this.#add(name, uses);
    }
  }

  has(name) {
    return this.#usesByName.has(name);
  }

  rank() {
    const ranked = [...this.#usesByName]
      .map(([name, uses]) => ({ name, uses }))
      .toSorted(
        (left, right) => right.uses - left.uses || left.name.localeCompare(right.name, 'en'),
      );

    return {
      distinctNames: ranked.length,
      top: ranked.slice(0, MAX_TOP_NAMES),
      uses: ranked.reduce((total, entry) => total + entry.uses, 0),
    };
  }

  #add(name, uses) {
    const isFull = this.#usesByName.size >= MAX_DISTINCT_NAMES;

    if (isFull && !this.#usesByName.has(name)) {
      return;
    }

    this.#usesByName.set(name, (this.#usesByName.get(name) ?? 0) + uses);
  }
}

class TimeRange {
  #firstAt = Infinity;
  #lastAt = -Infinity;

  include(time) {
    if (Number.isFinite(time)) {
      this.#firstAt = Math.min(this.#firstAt, time);
      this.#lastAt = Math.max(this.#lastAt, time);
    }
  }

  merge(range) {
    this.include(range.#firstAt);
    this.include(range.#lastAt);
  }

  toPeriod() {
    if (this.#firstAt > this.#lastAt) {
      return null;
    }

    return {
      end: TimeRange.#toLocalDay(this.#lastAt),
      start: TimeRange.#toLocalDay(this.#firstAt),
    };
  }

  static #toLocalDay(time) {
    const date = new Date(time);
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');

    return `${date.getFullYear()}-${month}-${day}`;
  }
}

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

async function readPromptHistory(claudeConfigDir, skills) {
  const activeDays = new Set();
  const commands = new NameCounter();
  const promptsByHour = Array.from({ length: HOURS_PER_DAY }, () => 0);
  const range = new TimeRange();
  let prompts = 0;

  for await (const line of readLines(join(claudeConfigDir, 'history.jsonl'))) {
    const entry = parseRecord(line);

    if (typeof entry?.display !== 'string' || !Number.isFinite(entry.timestamp)) {
      continue;
    }

    range.include(entry.timestamp);

    const command = COMMAND_PATTERN.exec(entry.display);
    const isBareCommand = command !== null && (command[2] ?? '').trim() === '';

    if (command !== null && !skills.has(command[1])) {
      commands.count(command[1]);
    }

    if (isBareCommand || entry.display.startsWith(BASH_MODE_PREFIX)) {
      continue;
    }

    const typedAt = new Date(entry.timestamp);

    prompts += 1;
    promptsByHour[typedAt.getHours()] += 1;
    activeDays.add(typedAt.toDateString());
  }

  return { activeDays: activeDays.size, commands, prompts, promptsByHour, range };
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

function addTokens(total, usage) {
  return {
    cacheCreationInput: total.cacheCreationInput + usage.cacheCreationInput,
    cacheReadInput: total.cacheReadInput + usage.cacheReadInput,
    input: total.input + usage.input,
    output: total.output + usage.output,
  };
}

function toText(message) {
  if (typeof message?.content === 'string') {
    return message.content;
  }

  const blocks = Array.isArray(message?.content) ? message.content : [];

  return blocks
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('');
}

function toTypedCommand(record) {
  const isTyped = record?.type === 'user' && record.isMeta !== true && record.isSidechain !== true;

  return isTyped ? TYPED_COMMAND_PATTERN.exec(toText(record.message))?.[1] : undefined;
}

function isSkillText(record) {
  const isMainMeta =
    record?.type === 'user' && record.isMeta === true && record.isSidechain !== true;

  return isMainMeta && toText(record.message).startsWith(SKILL_TEXT_PREFIX);
}

function toSkillCall(block) {
  const isSkillCall = block?.type === 'tool_use' && block.name === 'Skill';

  if (!isSkillCall || typeof block.id !== 'string' || typeof block.input?.skill !== 'string') {
    return undefined;
  }

  return { id: block.id, skill: block.input.skill };
}

async function readSession(transcripts) {
  // Claude Code writes one record for each content block of a message. A forked subagent copies
  // the records of its parent. Each copy repeats the message id with a usage snapshot. The last
  // snapshot holds the most output tokens.
  // The map and the set hold one entry for each message and skill call of one session. Thus they
  // do not grow with the whole history.
  const usageByMessage = new Map();
  const skillCallIds = new Set();
  const skills = new NameCounter();
  const range = new TimeRange();

  for (const transcript of transcripts) {
    let previousCommand;

    for await (const line of readLines(transcript)) {
      const record = parseRecord(line);

      range.include(Date.parse(record?.timestamp));

      // A typed skill writes its command record and then its text record. The text record of a
      // Skill tool call comes after the tool result instead.
      if (previousCommand !== undefined && isSkillText(record)) {
        skills.count(previousCommand);
      }

      previousCommand = toTypedCommand(record);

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
        skills.count(skillCall.skill);
      }
    }
  }

  return {
    hasAssistantMessage: usageByMessage.size > 0,
    range,
    skills,
    tokens: [...usageByMessage.values()].reduce(addTokens, ZERO_TOKENS),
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
    if (!isTranscript(entry) && !entry.isDirectory()) {
      continue;
    }

    const sessionId = basename(entry.name, TRANSCRIPT_EXTENSION);
    const transcripts = transcriptsBySession.get(sessionId) ?? [];

    if (isTranscript(entry)) {
      transcripts.push(join(projectDir, entry.name));
    } else {
      transcripts.push(...(await listSubagentTranscripts(join(projectDir, entry.name))));
    }

    transcriptsBySession.set(sessionId, transcripts);
  }

  return transcriptsBySession.values();
}

async function readTranscripts(claudeConfigDir) {
  const projectsDir = join(claudeConfigDir, 'projects');
  const skills = new NameCounter();
  const range = new TimeRange();
  let tokens = ZERO_TOKENS;
  let sessions = 0;

  for (const project of await listEntries(projectsDir)) {
    for (const transcripts of await listSessionTranscripts(join(projectsDir, project.name))) {
      const session = await readSession(transcripts);

      sessions += Number(session.hasAssistantMessage);
      tokens = addTokens(tokens, session.tokens);
      skills.merge(session.skills);
      range.merge(session.range);
    }
  }

  return { range, sessions, skills, tokens };
}

async function buildProfile(claudeConfigDir) {
  const transcripts = await readTranscripts(claudeConfigDir);
  const promptHistory = await readPromptHistory(claudeConfigDir, transcripts.skills);

  return {
    schemaVersion: SCHEMA_VERSION,
    claudeCode: {
      promptHistoryPeriod: promptHistory.range.toPeriod(),
      prompts: promptHistory.prompts,
      activeDays: promptHistory.activeDays,
      promptsByHour: promptHistory.promptsByHour,
      commands: promptHistory.commands.rank(),
      transcriptPeriod: transcripts.range.toPeriod(),
      sessions: transcripts.sessions,
      tokens: transcripts.tokens,
      skills: transcripts.skills.rank(),
    },
  };
}

class UploadError extends Error {}

// The schema refuses these characters in the owner name.
function isControlCharacter(character) {
  const codePoint = character.codePointAt(0);

  return codePoint <= LAST_C0_CONTROL || codePoint === DELETE;
}

// Git exits with an error when the name is not set, and the spawn fails when git is missing.
// Both give no owner name.
async function readOwnerName() {
  try {
    const { stdout } = await promisify(execFile)('git', ['config', '--global', 'user.name']);
    const printable = [...stdout.trim()].filter((character) => !isControlCharacter(character));
    const capped = printable.slice(0, MAX_OWNER_NAME_LENGTH).join('').trim();

    return capped === '' ? undefined : capped;
  } catch {
    return undefined;
  }
}

// The user config folder, so that a new install of the skill keeps the saved upload tokens.
function getUploadsPath() {
  const configHome =
    process.platform === 'win32'
      ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : process.env.XDG_CONFIG_HOME || join(homedir(), '.config');

  return join(configHome, 'reyz-wrapped', 'uploads.json');
}

// The file maps each site origin to the slug and the upload token of its profile.
async function readUploads(uploadsPath) {
  try {
    return JSON.parse(await readFile(uploadsPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      return {};
    }

    throw error;
  }
}

// Only the owner can read the file, because the upload token in it replaces the profile.
async function saveUploads(uploadsPath, uploads) {
  await mkdir(dirname(uploadsPath), { mode: 0o700, recursive: true });
  await writeFile(uploadsPath, `${JSON.stringify(uploads, null, 2)}\n`, { mode: 0o600 });
}

function describeRefusal(status, uploadsPath) {
  switch (status) {
    case 401: {
      return `The site refused the saved upload token. Delete ${uploadsPath} to get a new story link.`;
    }
    case 413: {
      return 'The site refused the profile because it is too large.';
    }
    case 422: {
      return 'The site refused the profile shape. Install the latest version of the skill.';
    }
    case 429: {
      return 'The site got too many uploads from this address. Try again in one minute.';
    }
    default: {
      return `The site answered HTTP ${status}.`;
    }
  }
}

async function sendRequest(url, init) {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
  } catch (error) {
    throw new UploadError(`The upload to ${new URL(url).origin} failed: ${error.message}`);
  }
}

// A saved profile that the site no longer holds gets a new slug.
async function sendProfile({ body, origin, saved, uploadsPath }) {
  const headers = { 'content-type': 'application/json' };

  if (saved !== undefined) {
    const response = await sendRequest(`${origin}/api/profiles/${encodeURIComponent(saved.slug)}`, {
      body,
      headers: { ...headers, authorization: `Bearer ${saved.uploadToken}` },
      method: 'PUT',
    });

    if (response.status === NO_CONTENT) {
      return saved;
    }

    if (response.status !== NOT_FOUND) {
      throw new UploadError(describeRefusal(response.status, uploadsPath));
    }
  }

  const response = await sendRequest(`${origin}/api/profiles`, { body, headers, method: 'POST' });

  if (response.status !== CREATED) {
    throw new UploadError(describeRefusal(response.status, uploadsPath));
  }

  const { slug, uploadToken } = await response.json();

  if (typeof slug !== 'string' || typeof uploadToken !== 'string') {
    throw new UploadError('The site answered without a slug and an upload token.');
  }

  return { slug, uploadToken };
}

// Prints the story link only. The upload token stays in the file, out of the agent transcript.
async function uploadProfile(claudeConfigDir) {
  const origin = new URL(process.env.REYZ_WRAPPED_ORIGIN || DEFAULT_ORIGIN).origin;
  const uploadsPath = getUploadsPath();
  const uploads = await readUploads(uploadsPath);
  const ownerName = await readOwnerName();
  const profile = { ...(await buildProfile(claudeConfigDir)), ownerName };

  const sent = await sendProfile({
    body: JSON.stringify(profile),
    origin,
    saved: uploads[origin],
    uploadsPath,
  });

  await saveUploads(uploadsPath, { ...uploads, [origin]: sent });

  process.stdout.write(`Story link: ${origin}/s/${sent.slug}\n`);
  process.stdout.write(
    ownerName === undefined
      ? 'Owner name: none. Set one with `git config --global user.name`.\n'
      : `Owner name: ${ownerName}\n`,
  );
}

if (import.meta.main) {
  const { values: options } = parseArgs({
    options: { output: { type: 'string' }, upload: { type: 'boolean' } },
  });

  const claudeConfigDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');

  if (options.upload) {
    try {
      await uploadProfile(claudeConfigDir);
    } catch (error) {
      if (!(error instanceof UploadError)) {
        throw error;
      }

      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    }
  } else {
    const payload = `${JSON.stringify(await buildProfile(claudeConfigDir), null, 2)}\n`;

    if (options.output === undefined) {
      process.stdout.write(payload);
    } else {
      await writeFile(options.output, payload);
    }
  }
}
