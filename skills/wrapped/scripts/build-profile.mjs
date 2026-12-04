import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

import { BoundedCounter } from './bounded-counter.mjs';
import { CHAT_APPS, ChatExport, ChatExportError } from './chat-exports.mjs';
import { FILE_NAME_PATTERN, isSecretName, toFileName } from './file-names.mjs';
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
import { hasAbsolutelyRight, hasApology } from './phrases.mjs';
import {
  describePagePlan,
  PickError,
  pickQuotes,
  QuotePool,
  splitSampleIntoPages,
} from './quotes.mjs';
import { isControlCharacter, toSlashCommandName } from './scrub-quote.mjs';
import {
  HELPER_COMMANDS,
  listShellCommandNames,
  SHELL_COMMAND_PATTERN,
} from './shell-commands.mjs';
import { describeWordSample, readWordMarks, WORD_MARKS, WordCounter } from './top-words.mjs';

// The `$id` of `schema/profile.schema.json` holds the same version.
export const SCHEMA_VERSION = '1.11.0';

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

// Past this bound, a new name evicts a name with the fewest uses. A name holds at most 100
// characters, so a full counter holds about 20 MB. A long history can edit more than 1000 files.
export const MAX_DISTINCT_NAMES = 100_000;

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

// The counter keeps one hash for each distinct prompt. Past this bound, a new prompt evicts a prompt
// with the fewest uses.
const MAX_DISTINCT_PROMPTS = 100_000;

// The Codex reader keeps the ids of the MCP tool calls over every rollout in a set. A set keeps the order
// of insertion, so past this bound a new id drops the first one. A fork copy of a dropped call counts
// again.
const MAX_MCP_TOOL_CALL_IDS = 100_000;

// Claude Code writes the slash command that the developer typed in this tag, and its arguments in
// the next one.
const TYPED_COMMAND_PATTERN = /<command-name>\/([^<]+)<\/command-name>/u;
const TYPED_COMMAND_ARGS_TAG = '<command-args>';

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
// counts. Neither does a name that looks like a key, an IP address or a host.
class NameCounter {
  #namePattern;
  #usesByName = new BoundedCounter(MAX_DISTINCT_NAMES);
  #uses = 0;

  constructor(namePattern) {
    this.#namePattern = namePattern;
  }

  count(name) {
    const canCount =
      typeof name === 'string' && this.#namePattern.test(name) && !isSecretName(name);

    if (canCount) {
      this.#add(name, 1);
    }
  }

  merge(counter) {
    for (const [name, uses] of counter.#usesByName.entries()) {
      this.#add(name, uses);
    }
  }

  has(name) {
    return this.#usesByName.has(name);
  }

  select(isKept) {
    const selected = new NameCounter(this.#namePattern);

    for (const [name, uses] of this.#usesByName.entries()) {
      if (isKept(name)) {
        selected.#add(name, uses);
      }
    }

    return selected;
  }

  // An evicted name leaves `distinctNames`, but its uses stay in `uses`.
  rank() {
    const ranked = [...this.#usesByName.entries()]
      .map(([name, uses]) => ({ name, uses }))
      .toSorted(
        (left, right) => right.uses - left.uses || left.name.localeCompare(right.name, 'en'),
      );

    return {
      distinctNames: ranked.length,
      top: ranked.slice(0, MAX_TOP_NAMES),
      uses: this.#uses,
    };
  }

  #add(name, uses) {
    this.#usesByName.add(name, uses);
    this.#uses += uses;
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

  add(text, time) {
    this.#range.include(time);

    if (!isPrompt(text)) {
      return;
    }

    const typedAt = new Date(time);

    this.#prompts += 1;
    this.#promptsByHour[typedAt.getHours()] += 1;
    // `getDay` starts at Sunday. The payload starts at Monday.
    this.#promptsByWeekday[(typedAt.getDay() + DAYS_PER_WEEK - 1) % DAYS_PER_WEEK] += 1;
    this.#days.add(typedAt.toDateString());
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

  static countActiveDays(tallies) {
    return new Set(tallies.flatMap((tally) => [...tally.#days])).size;
  }
}

// Counts what the person typed in the prompts of every agent: the repeats, the words and the shell
// commands after a `!`. A prompt typed in Claude Code and again in Codex counts as a repeat.
class PromptTextTally {
  #usesByPromptHash = new BoundedCounter(MAX_DISTINCT_PROMPTS);
  #repeatedPrompts = 0;
  #typedShellCommands = new NameCounter(SHELL_COMMAND_PATTERN);
  #words;

  constructor(markedWordsByNumber) {
    this.#words = new WordCounter(markedWordsByNumber);
  }

  count(text) {
    if (text.startsWith(BASH_MODE_PREFIX)) {
      this.#countTypedShellCommands(text.slice(BASH_MODE_PREFIX.length));
    }

    if (!isPrompt(text)) {
      return;
    }

    const promptHash = hashPrompt(text);

    this.#repeatedPrompts += Number(this.#usesByPromptHash.has(promptHash));
    this.#usesByPromptHash.add(promptHash);

    this.#words.count(text);
  }

  toWordSample() {
    return this.#words.toSample();
  }

  // The profile holds the typed shell commands only when a name counts.
  toProfileFields() {
    const typedShellCommands = this.#typedShellCommands.rank();
    const { skippedNumbers, ...wordFields } = this.#words.toProfileFields();

    return {
      fields: {
        ...wordFields,
        repeatedPrompts: this.#repeatedPrompts,
        ...(typedShellCommands.uses > 0 && { typedShellCommands }),
      },
      skippedWordNumbers: skippedNumbers,
    };
  }

  // A helper that reads or edits a file, such as `cat`, never counts.
  #countTypedShellCommands(script) {
    for (const name of listShellCommandNames(script)) {
      if (!HELPER_COMMANDS.has(name)) {
        this.#typedShellCommands.count(name);
      }
    }
  }
}

class AgentPromptTally extends PromptTally {
  #person;

  constructor(person) {
    super();
    this.#person = person;
  }

  add(text, time) {
    super.add(text, time);
    this.#person.addPromptText(text);
  }
}

function toUploadedModelName(model) {
  if (typeof model !== 'string' || !NAME_PATTERN.test(model)) {
    return undefined;
  }

  return MODEL_VENDOR_PATTERN.test(model) ? model : OTHER_MODELS;
}

async function readClaudePromptHistory(claudeConfigDir, person) {
  const promptTally = new AgentPromptTally(person);

  for await (const line of readLines(join(claudeConfigDir, 'history.jsonl'))) {
    const entry = parseRecord(line);

    promptTally.addHistorySessionId(entry?.sessionId);

    if (typeof entry?.display !== 'string' || !isUsableTime(entry.timestamp)) {
      continue;
    }

    person.addSlashCommand(entry.display);
    promptTally.add(entry.display, entry.timestamp);
    person.addQuote({
      hasAttachment: Object.keys(entry.pastedContents ?? {}).length > 0,
      prompt: entry.display,
      time: entry.timestamp,
    });
  }

  return promptTally;
}

// Codex CLI keeps no slash command and no paste in its history, and it writes `ts` in seconds.
async function readCodexPromptHistory(codexHome, person) {
  const promptTally = new AgentPromptTally(person);

  for await (const line of readLines(join(codexHome, 'history.jsonl'))) {
    const entry = parseRecord(line);
    const time = entry?.ts * MS_PER_SECOND;

    promptTally.addHistorySessionId(entry?.session_id);

    if (typeof entry?.text === 'string' && isUsableTime(time)) {
      promptTally.add(entry.text, time);
      person.addQuote({ hasAttachment: false, prompt: entry.text, time });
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

// A plain MCP name holds no dot, colon, slash or `@`, so a host, a port or an address never uploads.
const MCP_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;

// An MCP tool name uploads as `<server>__<tool>`, the form of a Claude Code tool name.
class ToolCallTally {
  #editedFiles = new NameCounter(FILE_NAME_PATTERN);
  #mcpTools = new NameCounter(NAME_PATTERN);
  #mcpServers = new NameCounter(NAME_PATTERN);

  countEditedFile(path) {
    this.#editedFiles.count(toFileName(path));
  }

  // A person names each server, so a server name that looks like a key or a host drops.
  countMcpToolCall(server, tool) {
    if (!ToolCallTally.#isPlainMcpName(server)) {
      return;
    }

    this.#mcpServers.count(server);

    if (ToolCallTally.#isPlainMcpName(tool)) {
      this.#mcpTools.count(`${server}__${tool}`);
    }
  }

  merge(tally) {
    this.#editedFiles.merge(tally.#editedFiles);
    this.#mcpTools.merge(tally.#mcpTools);
    this.#mcpServers.merge(tally.#mcpServers);
  }

  toProfileFields() {
    return {
      editedFiles: this.#editedFiles.rank(),
      mcpTools: this.#mcpTools.rank(),
      mcpServers: this.#mcpServers.rank(),
    };
  }

  static #isPlainMcpName(name) {
    return typeof name === 'string' && MCP_NAME_PATTERN.test(name) && !isSecretName(name);
  }
}

// Each agent adds up its transcripts by the same rules. A transcript is one Claude Code session or
// one Codex CLI thread. Its models and tool calls go to the person.
class TranscriptTally {
  #person;
  #range = new TimeRange();
  #sessions = 0;
  #tokens = ZERO_TOKENS;
  #activeMs = 0;
  #longestSessionMs = 0;

  constructor(person) {
    this.#person = person;
  }

  add(transcript) {
    this.#sessions += Number(transcript.isSession);
    this.#tokens = addTokens(this.#tokens, transcript.tokens);
    this.#person.addTranscript(transcript);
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

    this.add({ interrupts, rejections }, time);
  }

  add({ interrupts, rejections }, time) {
    this.#interrupts += interrupts;
    this.#rejections += rejections;

    if (interrupts + rejections > 0 && isUsableTime(time)) {
      this.#addDay(toLocalDay(time), interrupts + rejections);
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

  // Codex writes each agent message in one record, so the message needs no id.
  countMessage(text) {
    this.#absolutelyRight += Number(hasAbsolutelyRight(text));
    this.#apologies += Number(hasApology(text));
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

// Two `indexOf` scans read the text once. A lazy pattern scans to the end of the text from each
// opening tag that no closing tag follows, which takes quadratic time.
function toTypedCommandArgs(text) {
  const tagStart = text.indexOf(TYPED_COMMAND_ARGS_TAG);

  if (tagStart === -1) {
    return '';
  }

  const start = tagStart + TYPED_COMMAND_ARGS_TAG.length;
  const end = text.indexOf('</command-args>', start);

  return end === -1 ? '' : text.slice(start, end);
}

function stripInjectedTags(text) {
  return text.replace(INJECTED_TAGS_PATTERN, '').trim();
}

// The Agent SDK and print mode (`claude -p`) mark each record that a program wrote.
function isPersonRecord(record) {
  return !String(record?.entrypoint).startsWith(PROGRAMMATIC_ENTRYPOINT_PREFIX);
}

// A typed prompt of the main thread, as `history.jsonl` would show it. A slash command keeps its
// arguments, so `isPrompt` judges it as it judges a line of `history.jsonl`.
function toTypedPrompt(record) {
  if (!isMainUserRecord(record) || record.isMeta === true || record.isCompactSummary === true) {
    return undefined;
  }

  const text = toText(record.message);
  const command = toTypedCommand(record);

  if (command !== undefined) {
    return `/${command} ${toTypedCommandArgs(text)}`.trim();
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

// A transcript keeps no paste marker. An image or a document is a block of its own, but a pasted
// text joins the typed text.
function hasAttachment(record) {
  const blocks = Array.isArray(record.message.content) ? record.message.content : [];

  return blocks.some((block) => block?.type !== 'text');
}

function isSkillText(record) {
  const isMainMeta = isMainUserRecord(record) && record.isMeta === true;

  return isMainMeta && toText(record.message).startsWith(SKILL_TEXT_PREFIX);
}

const FILE_EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write']);

// Claude Code names an MCP tool `mcp__<server>__<tool>`. A server name holds no double underscore.
const MCP_TOOL_NAME_PATTERN = /^mcp__(.+?)__(.+)$/u;

function countClaudeToolCall(block, { skills, toolCalls }) {
  const mcpToolName = MCP_TOOL_NAME_PATTERN.exec(block.name);

  if (FILE_EDIT_TOOLS.has(block.name)) {
    toolCalls.countEditedFile(block.input?.file_path);
  } else if (block.name === 'Skill') {
    skills.count(block.input?.skill);
  } else if (mcpToolName !== null) {
    toolCalls.countMcpToolCall(mcpToolName[1], mcpToolName[2]);
  }
}

async function readSessionAndCountPrompts(sessionId, transcripts, { person, promptTally }) {
  // Claude Code writes one record for each content block of a message. A forked subagent copies
  // the records of its parent. Each copy repeats the message id with a usage snapshot. The last
  // snapshot holds the most output tokens.
  // The maps and the sets hold one entry for each message, tool call and stop of one session. Thus
  // they do not grow with the whole history.
  const usageByMessage = new Map();
  const toolCallIds = new Set();
  const skillTextUuids = new Set();
  const models = new NameCounter(NAME_PATTERN);
  const skills = new NameCounter(NAME_PATTERN);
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
      const isPersonDriven = isPersonRecord(record);
      const typedPrompt = isPromptSource && isPersonDriven ? toTypedPrompt(record) : undefined;

      range.include(time);
      activity.include(time);
      promptTally.addTypedPrompt(typedPrompt, time);

      if (typedPrompt !== undefined) {
        person.addQuote({ hasAttachment: hasAttachment(record), prompt: typedPrompt, time });
        person.addSlashCommand(typedPrompt);
      }

      // A typed skill writes its command record and then its text record. The text record of a
      // Skill tool call comes after the tool result instead, so that run counts once, by its call.
      // A forked subagent copies both records with their uuids.
      const isNewSkillText = isSkillText(record) && !skillTextUuids.has(record.uuid);

      if (previousCommand !== undefined && isPersonDriven && isNewSkillText) {
        skills.count(previousCommand);
      }

      if (isSkillText(record) && typeof record.uuid === 'string') {
        skillTextUuids.add(record.uuid);
      }

      previousCommand = toTypedCommand(record);

      if (isPersonDriven) {
        typedCommandNames.count(previousCommand);
        stops.count(record);
        agentPhrases.count(record);
      }

      const messageId = record?.message?.id;

      if (record?.type !== 'assistant' || typeof messageId !== 'string') {
        continue;
      }

      const usage = toTokens(record.message.usage);
      const kept = usageByMessage.get(messageId);

      if (kept === undefined && isPersonDriven) {
        models.count(toUploadedModelName(record.message.model));
      }

      if (kept === undefined || usage.output >= kept.output) {
        usageByMessage.set(messageId, usage);
      }

      const blocks = Array.isArray(record.message.content) ? record.message.content : [];

      for (const block of blocks) {
        const isNewToolCall =
          block?.type === 'tool_use' && typeof block.id === 'string' && !toolCallIds.has(block.id);

        if (isNewToolCall && isPersonDriven) {
          countClaudeToolCall(block, { skills, toolCalls });
        }

        if (isNewToolCall) {
          toolCallIds.add(block.id);
        }
      }
    }
  }

  return {
    activeMs: activity.countActiveMs(),
    agentPhrases,
    isSession: usageByMessage.size > 0,
    models,
    range,
    skills,
    stops,
    tokens: [...usageByMessage.values()].reduce(addTokens, ZERO_TOKENS),
    toolCalls,
    typedCommandNames,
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

async function readTranscriptsAndCountPrompts(projectsDirs, tallies) {
  const transcriptTally = new TranscriptTally(tallies.person);
  const stops = new StopCounter();
  const agentPhrases = new AgentPhraseCounter();

  for (const projectsDir of projectsDirs) {
    for (const projectDir of await listSubfolders(projectsDir)) {
      for (const [sessionId, transcripts] of await listSessionTranscripts(projectDir)) {
        const session = await readSessionAndCountPrompts(sessionId, transcripts, tallies);

        transcriptTally.add(session);
        stops.merge(session.stops);
        agentPhrases.merge(session.agentPhrases);
      }
    }
  }

  return { agentPhrases, stops, transcriptTally };
}

async function readClaudeCode(claudeConfigDir, coworkSessionsDir, person) {
  const promptTally = await readClaudePromptHistory(claudeConfigDir, person);
  const projectsDirs = [
    join(claudeConfigDir, 'projects'),
    ...(await listCoworkProjectsDirs(coworkSessionsDir)),
  ];

  const transcripts = await readTranscriptsAndCountPrompts(projectsDirs, { person, promptTally });

  return {
    block: {
      ...promptTally.toBlockFields(),
      ...transcripts.transcriptTally.toBlockFields(),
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

function isProgrammaticThread(threadMeta) {
  return PROGRAMMATIC_ORIGINATOR_PATTERN.test(threadMeta?.originator);
}

// A person types, stops and reads in a root thread that no program started.
function isPersonThread(threadMeta) {
  return isRootThread(threadMeta) && !isProgrammaticThread(threadMeta);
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

// The app and the TUI attach an image as a path or a data URL beside the typed text.
function hasCodexAttachment(record) {
  const { images, local_images: localImages } = record.payload;

  return [images, localImages].some((list) => Array.isArray(list) && list.length > 0);
}

// Codex writes an MCP tool call as a completed item or as an end event. A call counts once, by its
// id.
function toCodexMcpToolCall(record) {
  const payload = record?.payload;

  if (record?.type !== 'event_msg') {
    return undefined;
  }

  if (payload?.type === 'item_completed' && payload.item?.type === 'McpToolCall') {
    return { id: payload.item.id, server: payload.item.server, tool: payload.item.tool };
  }

  if (payload?.type === 'mcp_tool_call_end') {
    return {
      id: payload.call_id,
      server: payload.invocation?.server,
      tool: payload.invocation?.tool,
    };
  }

  return undefined;
}

// Codex adds the text of each skill that a prompt names with `$`, as a user message that starts
// with this block.
const CODEX_SKILL_PATTERN = /^\s*<skill>\s*<name>([^<]+)<\/name>/u;

function listCodexSkillNames(record) {
  const payload = record?.payload;

  const isUserMessage =
    record?.type === 'response_item' && payload?.type === 'message' && payload.role === 'user';

  const blocks = isUserMessage && Array.isArray(payload.content) ? payload.content : [];

  return blocks
    .map((block) => CODEX_SKILL_PATTERN.exec(String(block?.text))?.[1])
    .filter((name) => name !== undefined);
}

// Codex answers an approval that the person denied with one of these tool outputs. A tool that
// fails for another reason can answer `rejected by user` too, so that answer does not count.
const CODEX_REJECTION_OUTPUTS = new Set([
  'exec command rejected by user',
  'patch rejected by user',
]);
const CODEX_TOOL_OUTPUT_TYPES = new Set(['function_call_output', 'custom_tool_call_output']);

function toCodexOutputText(output) {
  if (typeof output === 'string') {
    return output;
  }

  const items = Array.isArray(output) ? output : [];

  return items
    .filter((item) => typeof item?.text === 'string')
    .map((item) => item.text)
    .join('');
}

function toCodexStops(record) {
  const payload = record?.payload;

  const isInterrupt =
    record?.type === 'event_msg' &&
    payload?.type === 'turn_aborted' &&
    payload.reason === 'interrupted';

  const isRejection =
    record?.type === 'response_item' &&
    CODEX_TOOL_OUTPUT_TYPES.has(payload?.type) &&
    CODEX_REJECTION_OUTPUTS.has(toCodexOutputText(payload.output).trim());

  return { interrupts: Number(isInterrupt), rejections: Number(isRejection) };
}

function countCodexPersonRecord(record, time, { agentPhrases, person, stops }) {
  const payload = record?.payload;

  for (const name of listCodexSkillNames(record)) {
    person.addSkillRun(name);
  }

  stops.add(toCodexStops(record), time);

  if (payload?.type === 'agent_message' && typeof payload.message === 'string') {
    agentPhrases.countMessage(payload.message);
  }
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
async function readRolloutAndCountPrompts(rollout, tallies) {
  const { mcpToolCallIds, person, promptTally } = tallies;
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
        isPersonThread(threadMeta) && !promptTally.hasHistorySessionId(threadMeta?.id);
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
    const mcpToolCall = toCodexMcpToolCall(record);
    const isPersonDriven = !isProgrammaticThread(threadMeta);

    promptTally.addTypedPrompt(typedPrompt, time);

    if (typedPrompt !== undefined) {
      person.addQuote({ hasAttachment: hasCodexAttachment(record), prompt: typedPrompt, time });
    }

    if (isOwnRecord && isPersonThread(threadMeta)) {
      countCodexPersonRecord(record, time, tallies);
    }

    // The ids span every rollout, so a fork that copies a call with no end of its copy counts it
    // once. Thus the call counts in either tally of the thread.
    const isNewMcpToolCall =
      typeof mcpToolCall?.id === 'string' && !mcpToolCallIds.has(mcpToolCall.id);

    if (isNewMcpToolCall && isPersonDriven) {
      fileToolCalls.countMcpToolCall(mcpToolCall.server, mcpToolCall.tool);
      forkToolCalls.countMcpToolCall(mcpToolCall.server, mcpToolCall.tool);
    }

    if (isNewMcpToolCall && mcpToolCallIds.size >= MAX_MCP_TOOL_CALL_IDS) {
      mcpToolCallIds.delete(mcpToolCallIds.values().next().value);
    }

    if (isNewMcpToolCall) {
      mcpToolCallIds.add(mcpToolCall.id);
    }

    if (record?.type === 'turn_context') {
      model = payload?.model;
    }

    if (record?.type === 'event_msg' && payload?.type === 'token_count') {
      fileTokens.addTokenCount(payload.info, model);

      if (hasForkEnd) {
        forkTokens.addTokenCount(payload.info, model);
      }
    }

    if (record?.type === 'event_msg' && payload?.type === 'item_completed' && isPersonDriven) {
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
    // A program picks the model of its thread, so the model is no choice of the person.
    models: isProgrammaticThread(threadMeta) ? new NameCounter(NAME_PATTERN) : threadTokens.models,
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

async function readRolloutsAndCountPrompts(codexHome, tallies) {
  const transcriptTally = new TranscriptTally(tallies.person);
  let skippedRolloutCount = 0;

  for await (const rollout of listRolloutsInBothFolders(codexHome)) {
    if (!CAN_READ_ZSTD && isCompressed(rollout)) {
      skippedRolloutCount += 1;
      continue;
    }

    transcriptTally.add(await readRolloutAndCountPrompts(rollout, tallies));
  }

  return { skippedRolloutCount, transcriptTally };
}

async function readCodex(codexHome, person) {
  const promptTally = await readCodexPromptHistory(codexHome, person);
  const stops = new StopCounter();
  const agentPhrases = new AgentPhraseCounter();
  // A fork copies the MCP tool calls of its parent into its own rollout with the same ids.
  const mcpToolCallIds = new Set();
  const rollouts = await readRolloutsAndCountPrompts(codexHome, {
    agentPhrases,
    mcpToolCallIds,
    person,
    promptTally,
    stops,
  });

  return {
    block: {
      ...promptTally.toBlockFields(),
      ...rollouts.transcriptTally.toBlockFields(),
      stops: stops.toStops(),
      agentPhrases: agentPhrases.toPhrases(),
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

// The counts of the person over every agent. A ranking over the agents comes from these merged
// counts, never from the top names of each agent.
class PersonTally {
  #models = new NameCounter(NAME_PATTERN);
  #skills = new NameCounter(NAME_PATTERN);
  #slashCommands = new NameCounter(NAME_PATTERN);
  #typedCommandNames = new NameCounter(NAME_PATTERN);
  #toolCalls = new ToolCallTally();
  #promptText;
  #quotePool = new QuotePool();

  constructor(markedWordsByNumber) {
    this.#promptText = new PromptTextTally(markedWordsByNumber);
  }

  addPromptText(text) {
    this.#promptText.count(text);
  }

  addQuote(quote) {
    this.#quotePool.add(quote);
  }

  addSlashCommand(prompt) {
    this.#slashCommands.count(toSlashCommandName(prompt));
  }

  addSkillRun(name) {
    this.#skills.count(name);
  }

  // A Codex thread names no typed command, and a typed Codex skill counts by its own record.
  addTranscript({ models, skills, toolCalls, typedCommandNames }) {
    this.#models.merge(models);
    this.#toolCalls.merge(toolCalls);

    if (skills !== undefined) {
      this.#skills.merge(skills);
      this.#typedCommandNames.merge(typedCommandNames);
    }
  }

  toQuoteSample() {
    return this.#quotePool.toSample();
  }

  toWordSample() {
    return this.#promptText.toWordSample();
  }

  toProfileFields() {
    const { fields, skippedWordNumbers } = this.#promptText.toProfileFields();

    return {
      fields: {
        ...fields,
        skills: this.#skills.rank(),
        commands: this.#selectCommands().rank(),
        models: this.#models.rank(),
        ...this.#toolCalls.toProfileFields(),
      },
      skippedWordNumbers,
    };
  }

  // A name counts as a command when Claude Code has it built in or a transcript shows it typed. A
  // skill typed as a slash command never counts as a command.
  #selectCommands() {
    return this.#slashCommands.select(
      (name) =>
        (BUILT_IN_COMMANDS.has(name) || this.#typedCommandNames.has(name)) &&
        !this.#skills.has(name),
    );
  }
}

async function readAgents({ claudeConfigDir, codexHome, coworkSessionsDir }, markedWordsByNumber) {
  const person = new PersonTally(markedWordsByNumber);

  const claudeCode = await readClaudeCode(claudeConfigDir, coworkSessionsDir, person);
  const codex = await readCodex(codexHome, person);

  return { claudeCode, codex, person };
}

async function buildProfile({ chatExportDirs, ...agentHistoryDirs }, markedWordsByNumber) {
  const { claudeCode, codex, person } = await readAgents(agentHistoryDirs, markedWordsByNumber);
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

  const { fields, skippedWordNumbers } = person.toProfileFields();

  const profile = {
    schemaVersion: SCHEMA_VERSION,
    activeDays: PromptTally.countActiveDays([
      claudeCode.promptTally,
      codex.promptTally,
      ...chats.map((chat) => chat.promptTally),
    ]),
    ...fields,
    ...(hasClaudeCode && { claudeCode: claudeCode.block }),
    ...(hasCodex && { codex: codex.block }),
    ...Object.fromEntries(
      chats
        .filter((chat) => chat.block.promptHistoryPeriod !== null)
        .map((chat) => [chat.key, chat.block]),
    ),
  };

  return { profile, quoteCandidates: person.toQuoteSample(), skippedWordNumbers };
}

class UploadError extends Error {}

// The upload got no answer. A sandbox can block the network, and the skill then runs the same
// command once more, so the sample stays.
class NetworkError extends UploadError {}

// Git exits with an error when the name is not set, and the spawn fails when git is missing.
// Both give no owner name.
// A format character, such as a bidi override, could change how the story shows the name.
function cleanOwnerName(text) {
  const printable = [...text.trim()].filter(
    (character) => !isControlCharacter(character) && !/\p{Cf}/u.test(character),
  );
  const capped = printable.slice(0, MAX_OWNER_NAME_LENGTH).join('').trim();

  return capped === '' ? undefined : capped;
}

// `--global` alone skips an `[include]` file, where a dotfile setup often keeps the user name.
async function readOwnerName() {
  try {
    const { stdout } = await promisify(execFile)('git', [
      'config',
      '--global',
      '--includes',
      'user.name',
    ]);

    return cleanOwnerName(stdout);
  } catch {
    return undefined;
  }
}

function describeOwnerName(ownerName) {
  return ownerName === undefined
    ? 'Owner name: none. Set one with `git config --global user.name`.\n'
    : `Owner name: ${ownerName}\n`;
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
    throw new NetworkError(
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

// Saves the sample, and prints the words and the numbers of each page. Each page of quotes is a run of
// its own, so each output stays inline. The pick reads the saved sample to map each number to the text
// that a subagent saw.
async function writeSample(historyDirs) {
  const { person } = await readAgents(historyDirs);
  const candidates = person.toQuoteSample();
  const words = person.toWordSample();

  await writePrivateJson(join(getConfigDir(), 'sample.json'), {
    candidates,
    words: words.map(({ word }) => word),
  });

  process.stdout.write(describeOwnerName(await readOwnerName()));
  process.stdout.write(describeWordSample(words));
  process.stdout.write(describePagePlan(splitSampleIntoPages(candidates)));
}

async function readSample(samplePath) {
  const { isBroken, isMissing, value } = await readJsonFile(samplePath);

  if (isMissing) {
    throw new PickError('No sample to pick from. Run the script with --sample first.');
  }

  if (isBroken) {
    throw new PickError('The sample file is broken. Run the script with --sample again.');
  }

  return {
    candidates: Array.isArray(value?.candidates) ? value.candidates : [],
    words: Array.isArray(value?.words) ? value.words : [],
  };
}

// Reads no history, so each page keeps the numbers of the saved sample.
async function printSamplePage(pageFlag) {
  if (!/^[1-9]\d*$/u.test(pageFlag)) {
    throw new PickError('Name a page by its number, such as --page 2.');
  }

  const { candidates } = await readSample(join(getConfigDir(), 'sample.json'));
  const pages = splitSampleIntoPages(candidates);
  const pageNumber = Number(pageFlag);

  if (pageNumber > pages.length) {
    throw new PickError(`The sample has no page ${pageNumber}.`);
  }

  process.stdout.write(pages[pageNumber - 1].text);
  process.stdout.write(`Page ${pageNumber} of ${pages.length}.\n`);
}

// Prints the story link only. The upload token stays in the file, out of the agent transcript.
async function uploadProfile(historyDirs, { groups, ownerNameFlag, pick, ...wordMarkFlags }) {
  const origin = readOrigin();
  const uploadsPath = join(getConfigDir(), 'uploads.json');

  if (origin !== DEFAULT_ORIGIN) {
    process.stderr.write(
      `REYZ_WRAPPED_ORIGIN is set, so the profile goes to ${origin}, not ${DEFAULT_ORIGIN}.\n`,
    );
  }

  const samplePath = join(getConfigDir(), 'sample.json');
  const hasWordMarks = WORD_MARKS.some((mark) => wordMarkFlags[mark] !== undefined);
  const shown =
    pick === undefined && !hasWordMarks
      ? { candidates: [], words: [] }
      : await readSample(samplePath);

  const { profile, quoteCandidates, skippedWordNumbers } = await buildProfile(
    historyDirs,
    readWordMarks(wordMarkFlags, shown.words),
  );

  const { quotes, skippedNumbers } =
    pick === undefined
      ? { quotes: { frustrated: [], repeated: [] }, skippedNumbers: [] }
      : pickQuotes({ groups, pick }, shown.candidates, quoteCandidates);

  for (const number of skippedNumbers) {
    process.stderr.write(`Quote ${number} is not in the history now, so it does not upload.\n`);
  }

  for (const number of skippedWordNumbers) {
    process.stderr.write(`Word ${number} is not in the history now, so its mark counts nothing.\n`);
  }

  const uploads = await readUploads(uploadsPath);
  const ownerName =
    ownerNameFlag === undefined ? await readOwnerName() : cleanOwnerName(ownerNameFlag);

  const payload = { ...profile, quotes, ownerName };

  const sent = await sendProfile({
    body: JSON.stringify(payload),
    origin,
    saved: uploads[origin],
    uploadsPath,
  }).catch(async (error) => {
    if (!(error instanceof NetworkError)) {
      await rm(samplePath, { force: true });
    }

    throw error;
  });

  await writePrivateJson(uploadsPath, { ...uploads, [origin]: sent });
  await rm(samplePath, { force: true });

  process.stdout.write(`Story link: ${origin}/s/${sent.slug}\n`);
  process.stdout.write(describeOwnerName(ownerName));
}

async function runRequestedMode() {
  const { values: options } = parseArgs({
    options: {
      ...Object.fromEntries(CHAT_APPS.map((chatApp) => [chatApp.flag, { type: 'string' }])),
      output: { type: 'string' },
      'owner-name': { type: 'string' },
      page: { type: 'string' },
      group: { default: [], multiple: true, type: 'string' },
      pick: { type: 'string' },
      ...Object.fromEntries(WORD_MARKS.map((mark) => [mark, { type: 'string' }])),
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

  if (options.sample && options.page !== undefined) {
    await printSamplePage(options.page);
  } else if (options.sample) {
    await writeSample(historyDirs);
  } else if (options.upload) {
    await uploadProfile(historyDirs, {
      groups: options.group,
      ownerNameFlag: options['owner-name'],
      pick: options.pick,
      ...Object.fromEntries(WORD_MARKS.map((mark) => [mark, options[mark]])),
    });
  } else {
    const { profile } = await buildProfile(historyDirs);
    const payload = `${JSON.stringify(profile, null, 2)}\n`;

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
