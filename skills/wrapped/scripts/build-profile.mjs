import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

import { CHAT_APPS, ChatExport, ChatExportError } from './chat-exports.mjs';
import { FILE_NAME_PATTERN, toFileName } from './file-names.mjs';
import {
  BASH_MODE_PREFIX,
  CAN_READ_ZSTD,
  hashPrompt,
  isPrompt,
  isUsableTime,
  listEntries,
  MS_PER_SECOND,
  parseRecord,
  readLines,
  ZSTD_EXTENSION,
} from './history.mjs';
import { hasAbsolutelyRight, hasApology, hasPlease, hasSwearWord, hasThanks } from './phrases.mjs';
import { describeSample, PickError, pickQuotes, readQuoteSample } from './quotes.mjs';
import { isControlCharacter, toSlashCommandName } from './scrub-quote.mjs';
import {
  HELPER_COMMANDS,
  listShellCommandNames,
  SHELL_COMMAND_PATTERN,
} from './shell-commands.mjs';
import { readWordSets, WordCounter } from './top-words.mjs';

// The `$id` of `schema/profile.schema.json` holds the same version.
export const SCHEMA_VERSION = '1.9.0';

// The schema holds the same cap.
export const MAX_OWNER_NAME_LENGTH = 100;

const DEFAULT_ORIGIN = 'https://wrapped.reyz.ai';
const UPLOAD_TIMEOUT_MS = 30_000;
const CREATED = 201;
const NO_CONTENT = 204;
const NOT_FOUND = 404;
const FIRST_SERVER_ERROR_STATUS = 500;

// The oldest Node.js that runs the script. Older versions lack `Array.toSorted`.
const MIN_NODE_MAJOR = 20;

// The site sends a slug and an upload token in base64url. The script prints the slug, so a slug of
// another shape never reaches the agent.
const SLUG_PATTERN = /^[\w-]{1,64}$/u;
const UPLOAD_TOKEN_PATTERN = /^[\w-]{1,256}$/u;

// A plain HTTP origin is safe only on this machine, as in a test.
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

// People write skill and command names. Each name leaves the machine as typed. The schema holds
// the same pattern.
export const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/u;

export const MAX_TOP_NAMES = 10;

// A chat export holds no token counts. Four characters to a token is the common estimate for
// English.
const CHARACTERS_PER_TOKEN = 4;

// A model name uploads only when it starts with the prefix of a known vendor: Anthropic or OpenAI.
// Any other name, such as a custom deployment, uploads as `other`. The schema holds the same rule.
export const MODEL_VENDOR_PATTERN = /^(?:claude-|gpt-|chatgpt-|codex-|o[0-9])/u;
export const OTHER_MODELS = 'other';

// A counter ignores a new name past this bound. Real history held fewer than 30 skill, command or
// model names, but a long history can edit more than 1000 files.
const MAX_DISTINCT_NAMES = 1000;

const HOURS_PER_DAY = 24;
const DAYS_PER_WEEK = 7;

// Two records of a session less than 15 minutes apart mark active time between them. WakaTime
// counts its heartbeats with the same default timeout.
const IDLE_TIMEOUT_MS = 15 * 60 * MS_PER_SECOND;
const MS_PER_HOUR = 60 * 60 * MS_PER_SECOND;

// The schema holds the same caps. Sessions that run at the same time each count, so the active
// hours of an agent can pass the wall-clock hours. A session can last no longer than a leap year.
export const MAX_ACTIVE_HOURS = 1_000_000;
export const MAX_SESSION_HOURS = 8784;
const TRANSCRIPT_EXTENSION = '.jsonl';

// The set keeps one hash for each distinct prompt. It ignores a new prompt past this bound.
const MAX_DISTINCT_PROMPTS = 100_000;

// Claude Code writes the slash command that the developer typed in this tag, and its arguments in
// the next one.
const TYPED_COMMAND_PATTERN = /<command-name>\/([^<]+)<\/command-name>/u;
const TYPED_COMMAND_ARGS_PATTERN = /<command-args>([\s\S]*?)<\/command-args>/u;

// Claude Code writes bash mode input in this tag. `history.jsonl` writes it after a `!` instead.
const BASH_INPUT_PATTERN = /^<bash-input>([\s\S]*?)<\/bash-input>/u;

// Claude Code and Codex inject tags before a typed prompt or in place of one, such as the output of
// a bash mode command or a task notification.
const INJECTED_TAGS_PATTERN = /^(?:\s*<([\w-]+)[^>]*>[\s\S]*?<\/\1>)+/u;

// A program wrote the prompts of a programmatic session. So its session and its tokens count, and
// its prompts do not. Every Codex app-server client writes the same source, so only the originator
// marks a programmatic Codex session.
const PROGRAMMATIC_ENTRYPOINT_PREFIX = 'sdk-';
const PROGRAMMATIC_ORIGINATOR_PATTERN =
  /^(?:codex_exec|codex_mcp_server|codex_sdk_\w+|codex-app-server-sdk|Claude Code)$/u;

// The built-in commands of Claude Code. Some of them, such as `/resume`, write no transcript record.
// A command of `history.jsonl` counts only when it is one of these or a transcript shows it, so a
// stray slash before a value, as in `/hunter2`, never uploads.
const BUILT_IN_COMMANDS = new Set([
  'add-dir',
  'agents',
  'bashes',
  'branch',
  'bug',
  'clear',
  'compact',
  'config',
  'context',
  'copy',
  'cost',
  'doctor',
  'effort',
  'exit',
  'export',
  'fast',
  'feedback',
  'help',
  'hooks',
  'ide',
  'init',
  'install-github-app',
  'keybindings',
  'login',
  'logout',
  'mcp',
  'memory',
  'model',
  'new',
  'output-style',
  'permissions',
  'plan',
  'plugin',
  'pr-comments',
  'privacy-settings',
  'quit',
  'release-notes',
  'resume',
  'review',
  'rewind',
  'sandbox',
  'security-review',
  'skills',
  'status',
  'statusline',
  'tasks',
  'terminal-setup',
  'theme',
  'todos',
  'upgrade',
  'usage',
  'vim',
]);

// Claude Code writes the text of a skill in a meta record that starts with this prefix.
const SKILL_TEXT_PREFIX = 'Base directory for this skill';

// Claude Code writes `[Request interrupted by user]` when the user stops a turn, and adds
// ` for tool use]` when the stop ends a tool call.
const INTERRUPT_PREFIX = '[Request interrupted by user';

// Claude Code answers a tool call that the user denied with one of these error results. A denial
// by the auto mode classifier or a safety check starts with `Permission for this`.
const REJECTION_PREFIXES = [
  "The user doesn't want to proceed with this tool use",
  "The user doesn't want to take this action",
];

const ZERO_TOKENS = Object.freeze({
  cacheCreationInput: 0,
  cacheReadInput: 0,
  input: 0,
  output: 0,
});

// The pattern of a counter is the schema pattern of its names. A name that does not match never
// counts.
class NameCounter {
  #namePattern;
  #usesByName = new Map();

  constructor(namePattern) {
    this.#namePattern = namePattern;
  }

  count(name) {
    if (typeof name === 'string' && this.#namePattern.test(name)) {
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

  select(isKept) {
    const selected = new NameCounter(this.#namePattern);

    for (const [name, uses] of this.#usesByName) {
      if (isKept(name)) {
        selected.#add(name, uses);
      }
    }

    return selected;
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

function toLocalDay(time) {
  const date = new Date(time);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');

  return `${date.getFullYear()}-${month}-${day}`;
}

class TimeRange {
  #firstAt = Infinity;
  #lastAt = -Infinity;

  include(time) {
    if (isUsableTime(time)) {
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
      end: toLocalDay(this.#lastAt),
      start: toLocalDay(this.#firstAt),
    };
  }
}

// Each agent counts its prompts by the same rules. A bare slash command, bash mode input and a
// bare `exit` or `quit` are not prompts. A session that `history.jsonl` holds takes its prompts from
// there. Any other session, such as one of a desktop app, takes them from its transcript.
class PromptTally {
  // Bound: one id for each session in `history.jsonl`.
  #historySessionIds = new Set();
  // One entry for each local day with a prompt.
  #days = new Set();
  #promptsByHour = Array.from({ length: HOURS_PER_DAY }, () => 0);
  #promptsByWeekday = Array.from({ length: DAYS_PER_WEEK }, () => 0);
  #prompts = 0;
  #range = new TimeRange();
  #promptHashes = new Set();
  #repeatedPrompts = 0;
  #promptsWithPlease = 0;
  #promptsWithThanks = 0;
  #promptsWithSwearWord = 0;
  #typedShellCommands = new NameCounter(SHELL_COMMAND_PATTERN);

  add(text, time) {
    this.#range.include(time);

    if (text.startsWith(BASH_MODE_PREFIX)) {
      this.#countTypedShellCommands(text.slice(BASH_MODE_PREFIX.length));
    }

    if (!isPrompt(text)) {
      return;
    }

    const typedAt = new Date(time);
    const promptHash = hashPrompt(text);

    if (this.#promptHashes.has(promptHash)) {
      this.#repeatedPrompts += 1;
    } else if (this.#promptHashes.size < MAX_DISTINCT_PROMPTS) {
      this.#promptHashes.add(promptHash);
    }

    this.#prompts += 1;
    this.#promptsByHour[typedAt.getHours()] += 1;
    // `getDay` starts at Sunday. The payload starts at Monday.
    this.#promptsByWeekday[(typedAt.getDay() + DAYS_PER_WEEK - 1) % DAYS_PER_WEEK] += 1;
    this.#days.add(typedAt.toDateString());
    this.#promptsWithPlease += Number(hasPlease(text));
    this.#promptsWithThanks += Number(hasThanks(text));
    this.#promptsWithSwearWord += Number(hasSwearWord(text));
  }

  // A transcript or an export can give no typed text, or a time with no valid day.
  addTypedPrompt(typedPrompt, time) {
    if (typedPrompt === undefined || typedPrompt.trim() === '' || !isUsableTime(time)) {
      return;
    }

    this.add(typedPrompt, time);
  }

  addHistorySessionId(sessionId) {
    if (typeof sessionId === 'string') {
      this.#historySessionIds.add(sessionId);
    }
  }

  hasHistorySessionId(sessionId) {
    return this.#historySessionIds.has(sessionId);
  }

  toBlockFields() {
    return {
      promptHistoryPeriod: this.#range.toPeriod(),
      prompts: this.#prompts,
      activeDays: this.#days.size,
      promptsByHour: this.#promptsByHour,
      promptsByWeekday: this.#promptsByWeekday,
    };
  }

  // Only the Claude Code block carries these counts so far.
  toWordFields() {
    return {
      repeatedPrompts: this.#repeatedPrompts,
      promptsWithPlease: this.#promptsWithPlease,
      promptsWithThanks: this.#promptsWithThanks,
      promptsWithSwearWord: this.#promptsWithSwearWord,
    };
  }

  // Only the agent blocks carry them. A block holds the field only when a name counts.
  toTypedShellCommandFields() {
    const ranking = this.#typedShellCommands.rank();

    return ranking.uses > 0 ? { typedShellCommands: ranking } : {};
  }

  // A helper that reads or edits a file, such as `cat`, never counts.
  #countTypedShellCommands(script) {
    for (const name of listShellCommandNames(script)) {
      if (!HELPER_COMMANDS.has(name)) {
        this.#typedShellCommands.count(name);
      }
    }
  }

  static countActiveDays(tallies) {
    return new Set(tallies.flatMap((tally) => [...tally.#days])).size;
  }
}

class PromptAndWordTally extends PromptTally {
  #words;

  constructor(wordSets) {
    super();
    this.#words = new WordCounter(wordSets);
  }

  add(text, time) {
    super.add(text, time);

    if (isPrompt(text)) {
      this.#words.count(text);
    }
  }

  toWordFields() {
    return { ...super.toWordFields(), topWords: this.#words.rank() };
  }
}

function toUploadedModelName(model) {
  if (typeof model !== 'string' || !NAME_PATTERN.test(model)) {
    return undefined;
  }

  return MODEL_VENDOR_PATTERN.test(model) ? model : OTHER_MODELS;
}

async function readClaudePromptHistory(claudeConfigDir) {
  const slashCommands = new NameCounter(NAME_PATTERN);
  const promptTally = new PromptAndWordTally(await readWordSets());

  for await (const line of readLines(join(claudeConfigDir, 'history.jsonl'))) {
    const entry = parseRecord(line);

    promptTally.addHistorySessionId(entry?.sessionId);

    if (typeof entry?.display !== 'string' || !isUsableTime(entry.timestamp)) {
      continue;
    }

    slashCommands.count(toSlashCommandName(entry.display));
    promptTally.add(entry.display, entry.timestamp);
  }

  return { promptTally, slashCommands };
}

// Codex CLI keeps no slash command in its history, and it writes `ts` in seconds.
async function readCodexPromptHistory(codexHome) {
  const promptTally = new PromptTally();

  for await (const line of readLines(join(codexHome, 'history.jsonl'))) {
    const entry = parseRecord(line);

    promptTally.addHistorySessionId(entry?.session_id);

    if (typeof entry?.text === 'string' && isUsableTime(entry.ts * MS_PER_SECOND)) {
      promptTally.add(entry.text, entry.ts * MS_PER_SECOND);
    }
  }

  return promptTally;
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

// The schema counts each kind from zero to the largest safe integer. A record can leave out a kind
// that an earlier record held, so a difference can go below zero.
function combineTokens(left, right, combine) {
  return Object.fromEntries(
    Object.keys(ZERO_TOKENS).map((kind) => [
      kind,
      Math.min(Math.max(combine(left[kind], right[kind]), 0), Number.MAX_SAFE_INTEGER),
    ]),
  );
}

function addTokens(total, usage) {
  return combineTokens(total, usage, (left, right) => left + right);
}

function subtractTokens(total, usage) {
  return combineTokens(total, usage, (left, right) => left - right);
}

// Each transcript file is in time order, so the activity keeps runs, not times. A run is a span of
// records with gaps of less than 15 minutes. A new run starts after an idle gap and at a time out of
// order, such as the first record of a subagent file. Thus a session holds one run for each idle
// gap and each file, never one entry for each record.
class SessionActivity {
  #closedRuns = [];
  #openRun;

  include(time) {
    if (!isUsableTime(time)) {
      return;
    }

    const run = this.#openRun;
    const continuesRun = run !== undefined && time >= run.end && time - run.end < IDLE_TIMEOUT_MS;

    if (continuesRun) {
      run.end = time;

      return;
    }

    if (run !== undefined) {
      this.#closedRuns.push(run);
    }

    this.#openRun = { end: time, start: time };
  }

  // Joins the runs that overlap or lie less than 15 minutes apart. The sum of the joined spans then
  // equals the sum of the short gaps between all the times in order.
  countActiveMs() {
    const runs = [...this.#closedRuns, this.#openRun]
      .filter((run) => run !== undefined)
      .toSorted((left, right) => left.start - right.start);

    let activeMs = 0;
    let joined;

    for (const run of runs) {
      if (joined !== undefined && run.start - joined.end < IDLE_TIMEOUT_MS) {
        joined.end = Math.max(joined.end, run.end);
        continue;
      }

      activeMs += joined === undefined ? 0 : joined.end - joined.start;
      joined = { ...run };
    }

    return activeMs + (joined === undefined ? 0 : joined.end - joined.start);
  }
}

class ToolCallTally {
  #editedFiles = new NameCounter(FILE_NAME_PATTERN);

  countEditedFile(path) {
    this.#editedFiles.count(toFileName(path));
  }

  merge(tally) {
    this.#editedFiles.merge(tally.#editedFiles);
  }

  toBlockFields() {
    return { editedFiles: this.#editedFiles.rank() };
  }
}

// Each agent adds up its transcripts by the same rules. A transcript is one Claude Code session or
// one Codex CLI thread.
class TranscriptTally {
  #models = new NameCounter(NAME_PATTERN);
  #toolCalls = new ToolCallTally();
  #range = new TimeRange();
  #sessions = 0;
  #tokens = ZERO_TOKENS;
  #activeMs = 0;
  #longestSessionMs = 0;

  add(transcript) {
    this.#sessions += Number(transcript.isSession);
    this.#tokens = addTokens(this.#tokens, transcript.tokens);
    this.#models.merge(transcript.models);
    this.#toolCalls.merge(transcript.toolCalls);
    this.#range.merge(transcript.range);

    if (transcript.isSession) {
      this.#activeMs += transcript.activeMs;
      this.#longestSessionMs = Math.max(this.#longestSessionMs, transcript.activeMs);
    }
  }

  toBlockFields() {
    return {
      transcriptPeriod: this.#range.toPeriod(),
      sessions: this.#sessions,
      activeHours: this.#toHours(this.#activeMs, MAX_ACTIVE_HOURS),
      longestSessionHours: this.#toHours(this.#longestSessionMs, MAX_SESSION_HOURS),
      tokens: this.#tokens,
      models: this.#models.rank(),
      ...this.#toolCalls.toBlockFields(),
    };
  }

  #toHours(ms, maxHours) {
    const hoursToOneDecimal = Number((ms / MS_PER_HOUR).toFixed(1));

    return Math.min(hoursToOneDecimal, maxHours);
  }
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

// A rejection ends the turn with an interrupt record too. That record counts as the rejection only.
class StopCounter {
  #interrupts = 0;
  #rejections = 0;
  #stopsByDay = new Map();
  #countedUuids = new Set();
  #followsRejection = false;

  count(record) {
    const isTurn = record?.type === 'user' || record?.type === 'assistant';

    if (!isTurn || record.isSidechain === true) {
      return;
    }

    const blocks = Array.isArray(record.message?.content) ? record.message.content : [];
    const rejections =
      record.type === 'user' ? blocks.filter((block) => this.#isRejection(block)).length : 0;

    const interrupts = Number(
      record.type === 'user' &&
        !this.#followsRejection &&
        toText(record.message).startsWith(INTERRUPT_PREFIX),
    );

    this.#followsRejection = rejections > 0;

    const hasUuid = typeof record.uuid === 'string';
    const time = Date.parse(record.timestamp);

    // A copied record repeats the uuid of its source.
    if (rejections + interrupts === 0 || (hasUuid && this.#countedUuids.has(record.uuid))) {
      return;
    }

    if (hasUuid) {
      this.#countedUuids.add(record.uuid);
    }

    this.#interrupts += interrupts;
    this.#rejections += rejections;

    if (isUsableTime(time)) {
      this.#addDay(toLocalDay(time), rejections + interrupts);
    }
  }

  merge(counter) {
    this.#interrupts += counter.#interrupts;
    this.#rejections += counter.#rejections;

    for (const [day, stops] of counter.#stopsByDay) {
      this.#addDay(day, stops);
    }
  }

  toStops() {
    const [worstDay] = [...this.#stopsByDay]
      .map(([day, stops]) => ({ day, stops }))
      .toSorted((left, right) => right.stops - left.stops || left.day.localeCompare(right.day));

    return {
      interrupts: this.#interrupts,
      rejections: this.#rejections,
      worstDay: worstDay ?? null,
    };
  }

  #addDay(day, stops) {
    this.#stopsByDay.set(day, (this.#stopsByDay.get(day) ?? 0) + stops);
  }

  #isRejection(block) {
    if (block?.type !== 'tool_result' || block.is_error !== true) {
      return false;
    }

    const text = typeof block.content === 'string' ? block.content : toText(block);

    return REJECTION_PREFIXES.some((prefix) => text.startsWith(prefix));
  }
}

// Counts each assistant message of the main thread once, by its message id.
class AgentPhraseCounter {
  #absolutelyRightIds = new Set();
  #apologyIds = new Set();
  #absolutelyRight = 0;
  #apologies = 0;

  count(record) {
    const messageId = record?.message?.id;
    const isMainMessage = record?.type === 'assistant' && record.isSidechain !== true;

    if (!isMainMessage || typeof messageId !== 'string') {
      return;
    }

    const text = toText(record.message);

    if (hasAbsolutelyRight(text)) {
      this.#absolutelyRightIds.add(messageId);
    }

    if (hasApology(text)) {
      this.#apologyIds.add(messageId);
    }
  }

  merge(counter) {
    const phrases = counter.toPhrases();

    this.#absolutelyRight += phrases.absolutelyRight;
    this.#apologies += phrases.apologies;
  }

  toPhrases() {
    return {
      absolutelyRight: this.#absolutelyRight + this.#absolutelyRightIds.size,
      apologies: this.#apologies + this.#apologyIds.size,
    };
  }
}

function isMainUserRecord(record) {
  return record?.type === 'user' && record.isSidechain !== true;
}

function toTypedCommand(record) {
  const isTyped = isMainUserRecord(record) && record.isMeta !== true;

  return isTyped ? TYPED_COMMAND_PATTERN.exec(toText(record.message))?.[1] : undefined;
}

function stripInjectedTags(text) {
  return text.replace(INJECTED_TAGS_PATTERN, '').trim();
}

// A typed prompt of the main thread, as `history.jsonl` would show it. A slash command keeps its
// arguments, so `isPrompt` judges it as it judges a line of `history.jsonl`.
function toTypedPrompt(record) {
  if (!isMainUserRecord(record) || record.isMeta === true || record.isCompactSummary === true) {
    return undefined;
  }

  if (String(record.entrypoint).startsWith(PROGRAMMATIC_ENTRYPOINT_PREFIX)) {
    return undefined;
  }

  const text = toText(record.message);
  const command = toTypedCommand(record);

  if (command !== undefined) {
    return `/${command} ${TYPED_COMMAND_ARGS_PATTERN.exec(text)?.[1] ?? ''}`.trim();
  }

  if (text.startsWith(INTERRUPT_PREFIX)) {
    return undefined;
  }

  const bashInput = BASH_INPUT_PATTERN.exec(text)?.[1];

  if (bashInput !== undefined) {
    return `${BASH_MODE_PREFIX}${bashInput}`;
  }

  return stripInjectedTags(text);
}

function isSkillText(record) {
  const isMainMeta = isMainUserRecord(record) && record.isMeta === true;

  return isMainMeta && toText(record.message).startsWith(SKILL_TEXT_PREFIX);
}

const FILE_EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write']);

function countClaudeToolCall(block, { calledSkillNames, toolCalls }) {
  if (FILE_EDIT_TOOLS.has(block.name)) {
    toolCalls.countEditedFile(block.input?.file_path);
  } else if (block.name === 'Skill') {
    calledSkillNames.count(block.input?.skill);
  }
}

async function readSessionAndCountPrompts(sessionId, transcripts, promptTally) {
  // Claude Code writes one record for each content block of a message. A forked subagent copies
  // the records of its parent. Each copy repeats the message id with a usage snapshot. The last
  // snapshot holds the most output tokens.
  // The maps and the sets hold one entry for each message, tool call and stop of one session. Thus
  // they do not grow with the whole history.
  const usageByMessage = new Map();
  const toolCallIds = new Set();
  const models = new NameCounter(NAME_PATTERN);
  const typedSkills = new NameCounter(NAME_PATTERN);
  const calledSkillNames = new NameCounter(NAME_PATTERN);
  const typedCommandNames = new NameCounter(NAME_PATTERN);
  const toolCalls = new ToolCallTally();
  const range = new TimeRange();
  const activity = new SessionActivity();
  const stops = new StopCounter();
  const agentPhrases = new AgentPhraseCounter();
  const isPromptSource = !promptTally.hasHistorySessionId(sessionId);

  for (const transcript of transcripts) {
    let previousCommand;

    for await (const line of readLines(transcript)) {
      const record = parseRecord(line);
      const time = Date.parse(record?.timestamp);
      const typedPrompt = isPromptSource ? toTypedPrompt(record) : undefined;

      range.include(time);
      activity.include(time);
      promptTally.addTypedPrompt(typedPrompt, time);

      // A typed skill writes its command record and then its text record. The text record of a
      // Skill tool call comes after the tool result instead, so the agent's own skills never count.
      if (previousCommand !== undefined && isSkillText(record)) {
        typedSkills.count(previousCommand);
      }

      previousCommand = toTypedCommand(record);
      typedCommandNames.count(previousCommand);
      stops.count(record);
      agentPhrases.count(record);

      const messageId = record?.message?.id;

      if (record?.type !== 'assistant' || typeof messageId !== 'string') {
        continue;
      }

      const usage = toTokens(record.message.usage);
      const kept = usageByMessage.get(messageId);

      if (kept === undefined) {
        models.count(toUploadedModelName(record.message.model));
      }

      if (kept === undefined || usage.output >= kept.output) {
        usageByMessage.set(messageId, usage);
      }

      const blocks = Array.isArray(record.message.content) ? record.message.content : [];

      for (const block of blocks) {
        const isNewToolCall =
          block?.type === 'tool_use' && typeof block.id === 'string' && !toolCallIds.has(block.id);

        if (isNewToolCall) {
          toolCallIds.add(block.id);
          countClaudeToolCall(block, { calledSkillNames, toolCalls });
        }
      }
    }
  }

  return {
    activeMs: activity.countActiveMs(),
    agentPhrases,
    calledSkillNames,
    isSession: usageByMessage.size > 0,
    models,
    range,
    stops,
    tokens: [...usageByMessage.values()].reduce(addTokens, ZERO_TOKENS),
    toolCalls,
    typedCommandNames,
    typedSkills,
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

  return transcriptsBySession.entries();
}

async function listSubfolders(directory) {
  const entries = await listEntries(directory);

  return entries.filter((entry) => entry.isDirectory()).map((entry) => join(directory, entry.name));
}

// Claude Desktop runs each Cowork session, and its Dispatch agent in `agent/`, in its own Claude Code
// config folder. A person types the Dispatch prompts too. The `audit.jsonl` beside that folder
// repeats the transcript, so the walk skips it.
async function listCoworkProjectsDirs(coworkSessionsDir) {
  const projectsDirs = [];

  for (const accountDir of await listSubfolders(coworkSessionsDir)) {
    for (const orgDir of await listSubfolders(accountDir)) {
      const sessionDirs = [
        ...(await listSubfolders(orgDir)),
        ...(await listSubfolders(join(orgDir, 'agent'))),
      ];

      for (const sessionDir of sessionDirs) {
        if (basename(sessionDir).startsWith('local_')) {
          projectsDirs.push(join(sessionDir, '.claude', 'projects'));
        }
      }
    }
  }

  return projectsDirs;
}

async function readTranscriptsAndCountPrompts(projectsDirs, promptTally) {
  const typedSkills = new NameCounter(NAME_PATTERN);
  const knownSkillNames = new NameCounter(NAME_PATTERN);
  const typedCommandNames = new NameCounter(NAME_PATTERN);
  const transcriptTally = new TranscriptTally();
  const stops = new StopCounter();
  const agentPhrases = new AgentPhraseCounter();

  for (const projectsDir of projectsDirs) {
    for (const projectDir of await listSubfolders(projectsDir)) {
      for (const [sessionId, transcripts] of await listSessionTranscripts(projectDir)) {
        const session = await readSessionAndCountPrompts(sessionId, transcripts, promptTally);

        transcriptTally.add(session);
        typedSkills.merge(session.typedSkills);
        knownSkillNames.merge(session.typedSkills);
        knownSkillNames.merge(session.calledSkillNames);
        typedCommandNames.merge(session.typedCommandNames);
        stops.merge(session.stops);
        agentPhrases.merge(session.agentPhrases);
      }
    }
  }

  return { agentPhrases, knownSkillNames, stops, transcriptTally, typedCommandNames, typedSkills };
}

function selectCommands(slashCommands, { knownSkillNames, typedCommandNames }) {
  return slashCommands.select(
    (name) =>
      (BUILT_IN_COMMANDS.has(name) || typedCommandNames.has(name)) && !knownSkillNames.has(name),
  );
}

async function readClaudeCode(claudeConfigDir, coworkSessionsDir) {
  const { promptTally, slashCommands } = await readClaudePromptHistory(claudeConfigDir);
  const projectsDirs = [
    join(claudeConfigDir, 'projects'),
    ...(await listCoworkProjectsDirs(coworkSessionsDir)),
  ];

  const transcripts = await readTranscriptsAndCountPrompts(projectsDirs, promptTally);

  const commands = selectCommands(slashCommands, {
    knownSkillNames: transcripts.knownSkillNames,
    typedCommandNames: transcripts.typedCommandNames,
  });

  return {
    block: {
      ...promptTally.toBlockFields(),
      commands: commands.rank(),
      ...promptTally.toWordFields(),
      ...promptTally.toTypedShellCommandFields(),
      ...transcripts.transcriptTally.toBlockFields(),
      skills: transcripts.typedSkills.rank(),
      stops: transcripts.stops.toStops(),
      agentPhrases: transcripts.agentPhrases.toPhrases(),
    },
    promptTally,
  };
}

// OpenAI counts the cache reads and the cache writes in `input_tokens`. The Anthropic kinds keep
// them apart.
function toCodexTokens(usage) {
  const cacheReadInput = toTokenCount(usage?.cached_input_tokens);
  const cacheCreationInput = toTokenCount(usage?.cache_write_input_tokens);
  const input = toTokenCount(usage?.input_tokens) - cacheReadInput - cacheCreationInput;

  return {
    cacheCreationInput,
    cacheReadInput,
    input: Math.max(input, 0),
    output: toTokenCount(usage?.output_tokens),
  };
}

// Codex CLI writes the running token total of a thread in each `token_count` record, and sometimes
// the same total twice. A thread that starts from the history of another thread starts its running
// total at the last total of that history, which `total_token_usage` minus `last_token_usage` gives.
// On a context overflow, Codex CLI writes a context fill: a total of the context window with no
// input and no output. The running total then restarts from that fill.
class ThreadTokens {
  #models = new NameCounter(NAME_PATTERN);
  #closedTokens = ZERO_TOKENS;
  #startTokens = ZERO_TOKENS;
  #lastTokens = ZERO_TOKENS;
  #lastTotalTokens = 0;
  #responses = 0;

  addTokenCount(info, model) {
    const total = info?.total_token_usage;
    const totalTokens = toTokenCount(total?.total_tokens);
    const hasNoWork =
      toTokenCount(total?.input_tokens) === 0 && toTokenCount(total?.output_tokens) === 0;
    const isContextFill = hasNoWork && totalTokens > 0;

    if (isContextFill) {
      this.#closedTokens = addTokens(this.#closedTokens, this.#countSegmentTokens());
      this.#startTokens = ZERO_TOKENS;
      this.#lastTokens = ZERO_TOKENS;
      this.#lastTotalTokens = totalTokens;

      return;
    }

    if (totalTokens <= this.#lastTotalTokens) {
      return;
    }

    if (this.#responses === 0) {
      this.#startTokens = subtractTokens(
        toCodexTokens(total),
        toCodexTokens(info.last_token_usage),
      );
    }

    this.#responses += 1;
    this.#models.count(toUploadedModelName(model));
    this.#lastTokens = toCodexTokens(total);
    this.#lastTotalTokens = totalTokens;
  }

  get hasResponse() {
    return this.#responses > 0;
  }

  get models() {
    return this.#models;
  }

  get tokens() {
    return addTokens(this.#closedTokens, this.#countSegmentTokens());
  }

  #countSegmentTokens() {
    return subtractTokens(this.#lastTokens, this.#startTokens);
  }
}

const CODEX_SHELLS = new Set(['bash', 'dash', 'sh', 'zsh']);

// Codex CLI runs each command as `[shell, '-lc', script]`. Any other form gives no command.
function toCodexShellScript(command) {
  if (!Array.isArray(command) || command.length !== 3) {
    return undefined;
  }

  const [shell, flag, script] = command;
  const isShellScript =
    typeof shell === 'string' && CODEX_SHELLS.has(basename(shell)) && ['-c', '-lc'].includes(flag);

  return isShellScript ? script : undefined;
}

function countCodexItem(item, toolCalls) {
  const changes = item?.type === 'FileChange' ? Object.entries(item.changes ?? {}) : [];

  for (const [path, change] of changes) {
    if (change?.type !== 'delete') {
      toolCalls.countEditedFile(path);
    }
  }
}

// Codex CLI starts a subagent thread or an internal thread, such as a memory consolidation,
// inside another session.
function isRootThread(threadMeta) {
  return threadMeta?.source?.subagent === undefined && threadMeta?.source?.internal === undefined;
}

// Codex CLI runs a `!` command of the developer as a command item with the source `user_shell`. It
// writes no user message for it, and `history.jsonl` holds it after a `!`.
function toCodexBashModeInput(item) {
  if (item?.type !== 'CommandExecution' || item.source !== 'user_shell') {
    return undefined;
  }

  const script = toCodexShellScript(item.command);

  return script === undefined ? undefined : `${BASH_MODE_PREFIX}${script}`;
}

function toCodexTypedPrompt(record) {
  const message = record?.payload?.message;

  if (record?.type === 'event_msg' && record.payload?.type === 'item_completed') {
    return toCodexBashModeInput(record.payload.item);
  }

  if (record?.type !== 'event_msg' || record.payload?.type !== 'user_message') {
    return undefined;
  }

  if (typeof message !== 'string') {
    return undefined;
  }

  return stripInjectedTags(message);
}

// Each thread has its own rollout file. A fork copies the records of its parent first, and a
// `thread_settings_applied` record with its own thread id ends the copy. An older Codex CLI writes
// no such record, so a fork without one counts the token counts of the whole file.
async function readRolloutAndCountPrompts(rollout, promptTally) {
  const fileTokens = new ThreadTokens();
  const forkTokens = new ThreadTokens();
  const fileToolCalls = new ToolCallTally();
  const forkToolCalls = new ToolCallTally();
  const range = new TimeRange();
  let activity = new SessionActivity();
  let threadMeta;
  let hasForkEnd = false;
  let isPromptSource = false;
  let model;

  for await (const line of readLines(rollout)) {
    const record = parseRecord(line);
    const payload = record?.payload;
    const time = Date.parse(record?.timestamp);

    range.include(time);

    // A fork also holds the `session_meta` of its parent, after its own.
    if (record?.type === 'session_meta' && threadMeta === undefined) {
      threadMeta = payload;

      isPromptSource =
        isRootThread(threadMeta) &&
        !PROGRAMMATIC_ORIGINATOR_PATTERN.test(threadMeta?.originator) &&
        !promptTally.hasHistorySessionId(threadMeta?.id);
    }

    const endsFork =
      threadMeta?.forked_from_id !== undefined &&
      payload?.type === 'thread_settings_applied' &&
      payload.thread_id === threadMeta.id;

    // The active time of a fork starts at the end of its copy.
    if (endsFork && !hasForkEnd) {
      activity = new SessionActivity();
    }

    hasForkEnd ||= endsFork;
    activity.include(time);

    const isOwnRecord = threadMeta?.forked_from_id === undefined || hasForkEnd;
    const typedPrompt = isPromptSource && isOwnRecord ? toCodexTypedPrompt(record) : undefined;

    promptTally.addTypedPrompt(typedPrompt, time);

    if (record?.type === 'turn_context') {
      model = payload?.model;
    }

    if (record?.type === 'event_msg' && payload?.type === 'token_count') {
      fileTokens.addTokenCount(payload.info, model);

      if (hasForkEnd) {
        forkTokens.addTokenCount(payload.info, model);
      }
    }

    if (record?.type === 'event_msg' && payload?.type === 'item_completed') {
      countCodexItem(payload.item, fileToolCalls);

      if (hasForkEnd) {
        countCodexItem(payload.item, forkToolCalls);
      }
    }
  }

  const threadTokens = hasForkEnd ? forkTokens : fileTokens;

  return {
    activeMs: activity.countActiveMs(),
    isSession: isRootThread(threadMeta) && threadTokens.hasResponse,
    models: threadTokens.models,
    range,
    tokens: threadTokens.tokens,
    toolCalls: hasForkEnd ? forkToolCalls : fileToolCalls,
  };
}

// The day folder of `sessions/YYYY/MM/DD`.
const MAX_ROLLOUT_FOLDER_DEPTH = 3;

function isCompressed(path) {
  return path.endsWith(ZSTD_EXTENSION);
}

function toPlainName(path) {
  return basename(path, ZSTD_EXTENSION);
}

function isRollout(entry) {
  const plainEntry = { isFile: () => entry.isFile(), name: toPlainName(entry.name) };

  return isTranscript(plainEntry) && plainEntry.name.startsWith('rollout-');
}

// Codex CLI writes `sessions/YYYY/MM/DD/rollout-*.jsonl`, and compresses an idle one to
// `rollout-*.jsonl.zst`. While it changes the form, both files can exist, and Codex reads the plain
// one. The walk holds the entries of one folder for each level, so it never holds a list of the
// whole history. It goes no deeper than the day folder, so a linked folder that points back up
// cannot loop.
async function* listRollouts(directory, depth = 0) {
  const entries = await listEntries(directory);
  const names = new Set(entries.map((entry) => entry.name));

  for (const entry of entries) {
    const path = join(directory, entry.name);
    const hasPlainCopy = isCompressed(entry.name) && names.has(toPlainName(entry.name));

    if (entry.isDirectory() && depth < MAX_ROLLOUT_FOLDER_DEPTH) {
      yield* listRollouts(path, depth + 1);
    } else if (isRollout(entry) && !hasPlainCopy) {
      yield path;
    }
  }
}

// The Codex app moves an archived thread to `archived_sessions/`, with no day folders. A thread
// that shows in both folders counts once, and a plain file wins over a compressed one.
async function* listRolloutsInBothFolders(codexHome) {
  // Bound: one path for each archived thread.
  const archivedRolloutsByName = new Map();

  for await (const rollout of listRollouts(join(codexHome, 'archived_sessions'))) {
    archivedRolloutsByName.set(toPlainName(rollout), rollout);
  }

  for await (const rollout of listRollouts(join(codexHome, 'sessions'))) {
    const plainName = toPlainName(rollout);
    const archivedRollout = archivedRolloutsByName.get(plainName);

    const winsOverArchive =
      archivedRollout === undefined || (isCompressed(archivedRollout) && !isCompressed(rollout));

    if (winsOverArchive) {
      archivedRolloutsByName.delete(plainName);

      yield rollout;
    }
  }

  yield* archivedRolloutsByName.values();
}

async function readRolloutsAndCountPrompts(codexHome, promptTally) {
  const transcriptTally = new TranscriptTally();
  let skippedRolloutCount = 0;

  for await (const rollout of listRolloutsInBothFolders(codexHome)) {
    if (!CAN_READ_ZSTD && isCompressed(rollout)) {
      skippedRolloutCount += 1;
      continue;
    }

    transcriptTally.add(await readRolloutAndCountPrompts(rollout, promptTally));
  }

  return { skippedRolloutCount, transcriptTally };
}

async function readCodex(codexHome) {
  const promptTally = await readCodexPromptHistory(codexHome);
  const rollouts = await readRolloutsAndCountPrompts(codexHome, promptTally);

  return {
    block: {
      ...promptTally.toBlockFields(),
      ...promptTally.toTypedShellCommandFields(),
      ...rollouts.transcriptTally.toBlockFields(),
    },
    promptTally,
    skippedRolloutCount: rollouts.skippedRolloutCount,
  };
}

class NoHistoryError extends Error {}

function hasAgentHistory(block) {
  return block.promptHistoryPeriod !== null || block.transcriptPeriod !== null;
}

async function readChatExport(chatApp, exportDir) {
  const promptTally = new PromptTally();
  const skills = new NameCounter(NAME_PATTERN);
  const chatExport = new ChatExport(chatApp, exportDir);
  let replyCharacters = 0;

  for await (const message of chatExport.readMessages()) {
    if (message.role === 'assistant') {
      // A spread string splits by code point, so an emoji counts as one character.
      replyCharacters += [...message.text].length;
    } else {
      promptTally.addTypedPrompt(message.text, message.time);
      skills.count(message.skillName);
    }
  }

  const skillRanking = skills.rank();

  return {
    block: {
      ...promptTally.toBlockFields(),
      estimatedOutputTokens: Math.round(replyCharacters / CHARACTERS_PER_TOKEN),
      ...(skillRanking.uses > 0 && { skills: skillRanking }),
    },
    key: chatApp.key,
    promptTally,
    skipWarnings: chatExport.toSkipWarnings(),
  };
}

async function buildProfile({ chatExportDirs, claudeConfigDir, codexHome, coworkSessionsDir }) {
  const claudeCode = await readClaudeCode(claudeConfigDir, coworkSessionsDir);
  const codex = await readCodex(codexHome);
  const hasClaudeCode = hasAgentHistory(claudeCode.block);
  const hasCodex = hasAgentHistory(codex.block);
  const chats = [];

  if (codex.skippedRolloutCount > 0) {
    process.stderr.write(
      `Skipped compressed Codex session files: ${codex.skippedRolloutCount}. Node.js 22.15 or newer reads them.\n`,
    );
  }

  if (!hasClaudeCode && !hasCodex) {
    throw new NoHistoryError(
      'Found no Claude Code or Codex history on this machine. The script made no profile.',
    );
  }

  for (const [chatApp, exportDir] of chatExportDirs) {
    const chat = await readChatExport(chatApp, exportDir);

    process.stderr.write(chat.skipWarnings.map((warning) => `${warning}\n`).join(''));
    chats.push(chat);
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    activeDays: PromptTally.countActiveDays([
      claudeCode.promptTally,
      codex.promptTally,
      ...chats.map((chat) => chat.promptTally),
    ]),
    ...(hasClaudeCode && { claudeCode: claudeCode.block }),
    ...(hasCodex && { codex: codex.block }),
    ...Object.fromEntries(
      chats
        .filter((chat) => chat.block.promptHistoryPeriod !== null)
        .map((chat) => [chat.key, chat.block]),
    ),
  };
}

class UploadError extends Error {}

// Git exits with an error when the name is not set, and the spawn fails when git is missing.
// Both give no owner name.
async function readOwnerName() {
  try {
    const { stdout } = await promisify(execFile)('git', ['config', '--global', 'user.name']);
    // A format character, such as a bidi override, could change how the story shows the name.
    const printable = [...stdout.trim()].filter(
      (character) => !isControlCharacter(character) && !/\p{Cf}/u.test(character),
    );
    const capped = printable.slice(0, MAX_OWNER_NAME_LENGTH).join('').trim();

    return capped === '' ? undefined : capped;
  } catch {
    return undefined;
  }
}

function getRoamingAppDataDir() {
  return process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
}

// The user config folder, so that a new install of the skill keeps the saved upload tokens.
function getConfigDir() {
  const configHome =
    process.platform === 'win32'
      ? getRoamingAppDataDir()
      : process.env.XDG_CONFIG_HOME || join(homedir(), '.config');

  return join(configHome, 'reyz-wrapped');
}

// Claude Desktop has no Linux build, so only the macOS and the Windows folders exist.
function getCoworkSessionsDir() {
  const appDataDir =
    process.platform === 'win32'
      ? getRoamingAppDataDir()
      : join(homedir(), 'Library', 'Application Support');

  return join(appDataDir, 'Claude', 'local-agent-mode-sessions');
}

// Gives `{ isMissing }` for no file and `{ isBroken }` for a file that holds no JSON. A caller never
// quotes the file in an error, because `uploads.json` holds the upload tokens.
async function readJsonFile(path) {
  let text;

  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { isMissing: true };
    }

    throw error;
  }

  try {
    return { value: JSON.parse(text) };
  } catch {
    return { isBroken: true };
  }
}

// The file maps each site origin to the slug and the upload token of its profile.
async function readUploads(uploadsPath) {
  const { isMissing, value } = await readJsonFile(uploadsPath);

  if (isMissing) {
    return {};
  }

  const isMap = typeof value === 'object' && value !== null && !Array.isArray(value);

  if (!isMap) {
    throw new UploadError(`${uploadsPath} is broken. Delete it to get a new story link.`);
  }

  return value;
}

function hasValidSlugAndToken(profile) {
  return (
    typeof profile?.slug === 'string' &&
    SLUG_PATTERN.test(profile.slug) &&
    typeof profile.uploadToken === 'string' &&
    UPLOAD_TOKEN_PATTERN.test(profile.uploadToken)
  );
}

// Antivirus software or the search index on Windows can hold a new file open for a moment, so the
// rename tries again.
const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_MS = 100;
const BUSY_FILE_ERRORS = new Set(['EACCES', 'EBUSY', 'EPERM']);

async function renameWithRetry(fromPath, toPath) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await rename(fromPath, toPath);
    } catch (error) {
      if (attempt >= RENAME_ATTEMPTS || !BUSY_FILE_ERRORS.has(error.code)) {
        throw error;
      }

      await new Promise((resolve) => setTimeout(resolve, RENAME_RETRY_MS * attempt));
    }
  }
}

// Only the owner can read the file. An upload token replaces the profile, and a sample holds
// prompts. The script writes a new file and renames it over the old one. Thus a stopped run never
// leaves half a file, a link at the path is replaced and not followed, and the mode applies also
// when an older run made the file. On Windows the mode has no effect, and the ACL of the user
// config folder protects the file. A failed write deletes its new file, which holds the same data.
async function writePrivateJson(path, value) {
  const directory = dirname(path);
  const partPath = `${path}.${process.pid}.part`;

  await mkdir(directory, { mode: 0o700, recursive: true });
  await chmod(directory, 0o700);

  try {
    await rm(partPath, { force: true });
    await writeFile(partPath, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    await renameWithRetry(partPath, path);
  } catch (error) {
    await rm(partPath, { force: true });

    throw error;
  }
}

function describeRefusal(status, uploadsPath) {
  if (status >= FIRST_SERVER_ERROR_STATUS) {
    return `The site is down (HTTP ${status}). Try again later.`;
  }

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

const PROXY_VARIABLES = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'];

// `fetch` reads the proxy variables only with `NODE_USE_ENV_PROXY=1`, from Node.js 22.21 and 24.5.
function canReadProxyVariables() {
  const [major, minor] = process.versions.node.split('.').map(Number);

  return major > 24 || (major === 24 && minor >= 5) || (major === 22 && minor >= 21);
}

function describeProxyHint() {
  if (
    !PROXY_VARIABLES.some((name) => process.env[name]) ||
    process.env.NODE_USE_ENV_PROXY === '1'
  ) {
    return '';
  }

  return canReadProxyVariables()
    ? ' Node.js reads the proxy variables only when NODE_USE_ENV_PROXY=1 is set.'
    : ' This Node.js ignores the proxy variables. Node.js 22.21 or 24.5 and newer read them when NODE_USE_ENV_PROXY=1 is set.';
}

// `fetch` names only `fetch failed`. The cause holds the code, such as `ENOTFOUND`.
function describeNetworkError(error) {
  const cause = error.cause?.code ?? error.cause?.message;
  const reason = cause === undefined ? error.message : `${error.message} (${cause})`;

  return `${reason}.${describeProxyHint()}`;
}

// A redirect could send the profile to another host, so the upload refuses it.
async function sendRequest(url, init) {
  try {
    return await fetch(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
  } catch (error) {
    throw new UploadError(
      `The upload to ${new URL(url).origin} failed: ${describeNetworkError(error)}`,
    );
  }
}

// The script prints the slug, so it takes only a slug and a token of the shape that the site sends.
async function readCreatedProfile(response) {
  const answer = await response.json().catch(() => undefined);
  const created = { slug: answer?.slug, uploadToken: answer?.uploadToken };

  if (!hasValidSlugAndToken(created)) {
    throw new UploadError('The site answered without a valid slug and upload token.');
  }

  return created;
}

// A saved profile that the site no longer holds gets a new slug.
async function sendProfile({ body, origin, saved, uploadsPath }) {
  const headers = { 'content-type': 'application/json' };

  if (hasValidSlugAndToken(saved)) {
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

  return readCreatedProfile(response);
}

// The consent text names wrapped.reyz.ai. Another origin, such as staging, works only over HTTPS or
// on this machine.
function readOrigin() {
  const configured = process.env.REYZ_WRAPPED_ORIGIN;

  if (!configured) {
    return DEFAULT_ORIGIN;
  }

  let url;

  try {
    url = new URL(configured);
  } catch {
    throw new UploadError('REYZ_WRAPPED_ORIGIN is not a URL.');
  }

  const isSecure =
    url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname));

  if (!isSecure) {
    throw new UploadError(`REYZ_WRAPPED_ORIGIN must use HTTPS: ${url.origin}`);
  }

  return url.origin;
}

// Prints the sample for the agent and saves it. The pick reads the saved sample to map each number
// to the text that the agent saw.
async function writeSample(claudeConfigDir) {
  const candidates = await readQuoteSample(claudeConfigDir);

  await writePrivateJson(join(getConfigDir(), 'sample.json'), { candidates });

  process.stdout.write(describeSample(candidates));
}

async function readSample(samplePath) {
  const { isBroken, isMissing, value } = await readJsonFile(samplePath);

  if (isMissing) {
    throw new PickError('No sample to pick from. Run the script with --sample first.');
  }

  if (isBroken) {
    throw new PickError('The sample file is broken. Run the script with --sample again.');
  }

  return Array.isArray(value?.candidates) ? value.candidates : [];
}

// Prints the story link only. The upload token stays in the file, out of the agent transcript.
// The quotes come from the Claude Code history, so they join the Claude Code block.
async function uploadProfile(historyDirs, pick) {
  const origin = readOrigin();
  const uploadsPath = join(getConfigDir(), 'uploads.json');

  if (origin !== DEFAULT_ORIGIN) {
    process.stderr.write(
      `REYZ_WRAPPED_ORIGIN is set, so the profile goes to ${origin}, not ${DEFAULT_ORIGIN}.\n`,
    );
  }

  const samplePath = join(getConfigDir(), 'sample.json');

  const { quotes, skippedNumbers } =
    pick === undefined
      ? { quotes: { frustrated: [], repeated: [] }, skippedNumbers: [] }
      : pickQuotes(
          pick,
          await readSample(samplePath),
          await readQuoteSample(historyDirs.claudeConfigDir),
        );

  for (const number of skippedNumbers) {
    process.stderr.write(`Quote ${number} is not in the history now, so it does not upload.\n`);
  }

  const uploads = await readUploads(uploadsPath);
  const ownerName = await readOwnerName();
  const profile = await buildProfile(historyDirs);

  const payload = {
    ...profile,
    ...(profile.claudeCode && { claudeCode: { ...profile.claudeCode, quotes } }),
    ownerName,
  };

  const sent = await sendProfile({
    body: JSON.stringify(payload),
    origin,
    saved: uploads[origin],
    uploadsPath,
  });

  await writePrivateJson(uploadsPath, { ...uploads, [origin]: sent });
  await rm(samplePath, { force: true });

  process.stdout.write(`Story link: ${origin}/s/${sent.slug}\n`);
  process.stdout.write(
    ownerName === undefined
      ? 'Owner name: none. Set one with `git config --global user.name`.\n'
      : `Owner name: ${ownerName}\n`,
  );
}

async function runRequestedMode() {
  const { values: options } = parseArgs({
    options: {
      ...Object.fromEntries(CHAT_APPS.map((chatApp) => [chatApp.flag, { type: 'string' }])),
      output: { type: 'string' },
      pick: { type: 'string' },
      sample: { type: 'boolean' },
      upload: { type: 'boolean' },
    },
  });

  const historyDirs = {
    chatExportDirs: CHAT_APPS.filter((chatApp) => options[chatApp.flag] !== undefined).map(
      (chatApp) => [chatApp, options[chatApp.flag]],
    ),
    claudeConfigDir: process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
    codexHome: process.env.CODEX_HOME || join(homedir(), '.codex'),
    coworkSessionsDir: getCoworkSessionsDir(),
  };

  if (options.sample) {
    await writeSample(historyDirs.claudeConfigDir);
  } else if (options.upload) {
    await uploadProfile(historyDirs, options.pick);
  } else {
    const payload = `${JSON.stringify(await buildProfile(historyDirs), null, 2)}\n`;

    if (options.output === undefined) {
      process.stdout.write(payload);
    } else {
      await writeFile(options.output, payload);
    }
  }
}

// `import.meta.main` needs Node.js 22.18 or 24.2. Node.js runs the main module from its real path,
// so the check resolves a linked skill folder too.
function isEntryPoint() {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

// Every failure prints one line and exits with code 1, so the agent can show it as written.
async function runAsEntryPoint() {
  const nodeMajor = Number(process.versions.node.split('.')[0]);

  if (nodeMajor < MIN_NODE_MAJOR) {
    throw new Error(
      `the script needs Node.js ${MIN_NODE_MAJOR} or newer. This is Node.js ${process.versions.node}.`,
    );
  }

  await runRequestedMode();
}

if (isEntryPoint()) {
  try {
    await runAsEntryPoint();
  } catch (error) {
    const isReported =
      error instanceof UploadError ||
      error instanceof NoHistoryError ||
      error instanceof PickError ||
      error instanceof ChatExportError;

    process.stderr.write(
      isReported ? `${error.message}\n` : `Reyz Wrapped failed: ${error.message}\n`,
    );
    process.exitCode = 1;
  }
}
