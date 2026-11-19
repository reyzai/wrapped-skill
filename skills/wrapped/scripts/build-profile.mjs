import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { parseArgs, promisify } from 'node:util';

import { FILE_NAME_PATTERN, toFileName } from './file-names.mjs';
import { COMMAND_PATTERN, hashPrompt, isPrompt, parseRecord, readLines } from './history.mjs';
import {
  describeSample,
  PickError,
  pickQuotes,
  readQuoteSample,
  SWEAR_WORD_PATTERN,
} from './quotes.mjs';
import { isControlCharacter } from './scrub-quote.mjs';
import { listShellCommandNames, SHELL_COMMAND_PATTERN } from './shell-commands.mjs';
import { readCountableWords, WordCounter } from './top-words.mjs';

// The `$id` of `schema/profile.schema.json` holds the same version.
export const SCHEMA_VERSION = '1.5.0';

// The schema holds the same cap.
export const MAX_OWNER_NAME_LENGTH = 100;

const DEFAULT_ORIGIN = 'https://wrapped.reyz.ai';
const UPLOAD_TIMEOUT_MS = 30_000;
const CREATED = 201;
const NO_CONTENT = 204;
const NOT_FOUND = 404;

// People write skill and command names. Each name leaves the machine as typed. The schema holds
// the same pattern.
export const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/u;

export const MAX_TOP_NAMES = 10;

// A model name uploads only when it starts with the prefix of a known vendor: Anthropic or OpenAI.
// Any other name, such as a custom deployment, uploads as `other`. The schema holds the same rule.
export const MODEL_VENDOR_PATTERN = /^(?:claude-|gpt-|chatgpt-|codex-|o[0-9])/u;
export const OTHER_MODELS = 'other';

// A counter ignores a new name past this bound. Real history held fewer than 30 skill, command or
// model names, but a long history can edit more than 1000 files.
const MAX_DISTINCT_NAMES = 1000;

const HOURS_PER_DAY = 24;
const MS_PER_SECOND = 1000;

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

const PLEASE_PATTERN = /\b(?:please|pls|plz)\b/iu;
const THANKS_PATTERN = /\b(?:thanks|thank you|thx)\b/iu;

// Claude Code writes the slash command that the developer typed in this tag.
const TYPED_COMMAND_PATTERN = /<command-name>\/([^<]+)<\/command-name>/u;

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

const ABSOLUTELY_RIGHT_PATTERN = /\byou(?:['’]re| are) absolutely right\b/iu;
const APOLOGY_PATTERN = /\b(?:i apologi[sz]e|my apologies|sorry)\b/iu;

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
      end: toLocalDay(this.#lastAt),
      start: toLocalDay(this.#firstAt),
    };
  }
}

// Each agent counts its prompts by the same rules. A bare slash command and bash mode input are
// not prompts.
class PromptTally {
  // One entry for each local day with a prompt.
  #days = new Set();
  #promptsByHour = Array.from({ length: HOURS_PER_DAY }, () => 0);
  #prompts = 0;
  #range = new TimeRange();
  #promptHashes = new Set();
  #repeatedPrompts = 0;
  #promptsWithPlease = 0;
  #promptsWithThanks = 0;
  #promptsWithSwearWord = 0;

  add(text, time) {
    this.#range.include(time);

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
    this.#days.add(typedAt.toDateString());
    this.#promptsWithPlease += Number(PLEASE_PATTERN.test(text));
    this.#promptsWithThanks += Number(THANKS_PATTERN.test(text));
    this.#promptsWithSwearWord += Number(SWEAR_WORD_PATTERN.test(text));
  }

  toBlockFields() {
    return {
      promptHistoryPeriod: this.#range.toPeriod(),
      prompts: this.#prompts,
      activeDays: this.#days.size,
      promptsByHour: this.#promptsByHour,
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

  static countActiveDays(tallies) {
    return new Set(tallies.flatMap((tally) => [...tally.#days])).size;
  }
}

function toUploadedModelName(model) {
  if (typeof model !== 'string' || !NAME_PATTERN.test(model)) {
    return undefined;
  }

  return MODEL_VENDOR_PATTERN.test(model) ? model : OTHER_MODELS;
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

// A slash command whose name the transcripts show as a skill, typed or started by the agent, is no
// command.
async function readClaudePromptHistory(claudeConfigDir, skillNames) {
  const commands = new NameCounter(NAME_PATTERN);
  const promptTally = new PromptTally();
  const words = new WordCounter(await readCountableWords());

  for await (const line of readLines(join(claudeConfigDir, 'history.jsonl'))) {
    const entry = parseRecord(line);

    if (typeof entry?.display !== 'string' || !Number.isFinite(entry.timestamp)) {
      continue;
    }

    const command = COMMAND_PATTERN.exec(entry.display);

    if (command !== null && !skillNames.has(command[1])) {
      commands.count(command[1]);
    }

    promptTally.add(entry.display, entry.timestamp);

    if (isPrompt(entry.display)) {
      words.count(entry.display);
    }
  }

  return { commands, promptTally, words };
}

// Codex CLI keeps no slash command in its history, and it writes `ts` in seconds.
async function readCodexPromptHistory(codexHome) {
  const promptTally = new PromptTally();

  for await (const line of readLines(join(codexHome, 'history.jsonl'))) {
    const entry = parseRecord(line);

    if (typeof entry?.text === 'string' && Number.isFinite(entry.ts)) {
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

function addTokens(total, usage) {
  return {
    cacheCreationInput: total.cacheCreationInput + usage.cacheCreationInput,
    cacheReadInput: total.cacheReadInput + usage.cacheReadInput,
    input: total.input + usage.input,
    output: total.output + usage.output,
  };
}

function subtractTokens(total, usage) {
  return {
    cacheCreationInput: total.cacheCreationInput - usage.cacheCreationInput,
    cacheReadInput: total.cacheReadInput - usage.cacheReadInput,
    input: total.input - usage.input,
    output: total.output - usage.output,
  };
}

// Each transcript file is in time order, so the activity keeps runs, not times. A run is a span of
// records with gaps of less than 15 minutes. A new run starts after an idle gap and at a time out of
// order, such as the first record of a subagent file. Thus a session holds one run for each idle
// gap and each file, never one entry for each record.
class SessionActivity {
  #closedRuns = [];
  #openRun;

  include(time) {
    if (!Number.isFinite(time)) {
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

// Each agent names the shell commands it ran and the files it edited by the same rules.
class ToolCallTally {
  #shellCommands = new NameCounter(SHELL_COMMAND_PATTERN);
  #editedFiles = new NameCounter(FILE_NAME_PATTERN);

  countShellCommand(script) {
    for (const name of listShellCommandNames(script)) {
      this.#shellCommands.count(name);
    }
  }

  countEditedFile(path) {
    this.#editedFiles.count(toFileName(path));
  }

  merge(tally) {
    this.#shellCommands.merge(tally.#shellCommands);
    this.#editedFiles.merge(tally.#editedFiles);
  }

  toBlockFields() {
    return {
      shellCommands: this.#shellCommands.rank(),
      editedFiles: this.#editedFiles.rank(),
    };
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

    if (Number.isFinite(time)) {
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

    if (ABSOLUTELY_RIGHT_PATTERN.test(text)) {
      this.#absolutelyRightIds.add(messageId);
    }

    if (APOLOGY_PATTERN.test(text)) {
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

function toTypedCommand(record) {
  const isTyped = record?.type === 'user' && record.isMeta !== true && record.isSidechain !== true;

  return isTyped ? TYPED_COMMAND_PATTERN.exec(toText(record.message))?.[1] : undefined;
}

function isSkillText(record) {
  const isMainMeta =
    record?.type === 'user' && record.isMeta === true && record.isSidechain !== true;

  return isMainMeta && toText(record.message).startsWith(SKILL_TEXT_PREFIX);
}

const FILE_EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write']);

function countClaudeToolCall(block, { calledSkills, toolCalls }) {
  if (block.name === 'Bash') {
    toolCalls.countShellCommand(block.input?.command);
  } else if (FILE_EDIT_TOOLS.has(block.name)) {
    toolCalls.countEditedFile(block.input?.file_path);
  } else if (block.name === 'Skill') {
    calledSkills.count(block.input?.skill);
  }
}

async function readSession(transcripts) {
  // Claude Code writes one record for each content block of a message. A forked subagent copies
  // the records of its parent. Each copy repeats the message id with a usage snapshot. The last
  // snapshot holds the most output tokens.
  // The maps and the sets hold one entry for each message, tool call and stop of one session. Thus
  // they do not grow with the whole history.
  const usageByMessage = new Map();
  const toolCallIds = new Set();
  const models = new NameCounter(NAME_PATTERN);
  const skills = new NameCounter(NAME_PATTERN);
  const calledSkills = new NameCounter(NAME_PATTERN);
  const toolCalls = new ToolCallTally();
  const range = new TimeRange();
  const activity = new SessionActivity();
  const stops = new StopCounter();
  const agentPhrases = new AgentPhraseCounter();

  for (const transcript of transcripts) {
    let previousCommand;

    for await (const line of readLines(transcript)) {
      const record = parseRecord(line);
      const time = Date.parse(record?.timestamp);

      range.include(time);
      activity.include(time);

      // A typed skill writes its command record and then its text record. The text record of a
      // Skill tool call comes after the tool result instead, so the agent's own skills never count.
      if (previousCommand !== undefined && isSkillText(record)) {
        skills.count(previousCommand);
      }

      previousCommand = toTypedCommand(record);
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
          countClaudeToolCall(block, { calledSkills, toolCalls });
        }
      }
    }
  }

  return {
    activeMs: activity.countActiveMs(),
    agentPhrases,
    calledSkills,
    isSession: usageByMessage.size > 0,
    models,
    range,
    skills,
    stops,
    tokens: [...usageByMessage.values()].reduce(addTokens, ZERO_TOKENS),
    toolCalls,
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
  const skills = new NameCounter(NAME_PATTERN);
  const skillNames = new NameCounter(NAME_PATTERN);
  const transcriptTally = new TranscriptTally();
  const stops = new StopCounter();
  const agentPhrases = new AgentPhraseCounter();

  for (const project of await listEntries(projectsDir)) {
    for (const transcripts of await listSessionTranscripts(join(projectsDir, project.name))) {
      const session = await readSession(transcripts);

      transcriptTally.add(session);
      skills.merge(session.skills);
      skillNames.merge(session.skills);
      skillNames.merge(session.calledSkills);
      stops.merge(session.stops);
      agentPhrases.merge(session.agentPhrases);
    }
  }

  return { agentPhrases, skillNames, skills, stops, transcriptTally };
}

async function readClaudeCode(claudeConfigDir) {
  const transcripts = await readTranscripts(claudeConfigDir);
  const promptHistory = await readClaudePromptHistory(claudeConfigDir, transcripts.skillNames);

  return {
    block: {
      ...promptHistory.promptTally.toBlockFields(),
      commands: promptHistory.commands.rank(),
      ...promptHistory.promptTally.toWordFields(),
      topWords: promptHistory.words.rank(),
      ...transcripts.transcriptTally.toBlockFields(),
      skills: transcripts.skills.rank(),
      stops: transcripts.stops.toStops(),
      agentPhrases: transcripts.agentPhrases.toPhrases(),
    },
    promptTally: promptHistory.promptTally,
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

// A deleted file is no edit.
function countCodexItem(item, toolCalls) {
  if (item?.type === 'CommandExecution') {
    toolCalls.countShellCommand(toCodexShellScript(item.command));
  }

  const changes = item?.type === 'FileChange' ? Object.entries(item.changes ?? {}) : [];

  for (const [path, change] of changes) {
    if (change?.type !== 'delete') {
      toolCalls.countEditedFile(path);
    }
  }
}

// Each thread has its own rollout file. A fork copies the records of its parent first, and a
// `thread_settings_applied` record with its own thread id ends the copy. An older Codex CLI writes
// no such record, so a fork without one counts the token counts of the whole file.
async function readRollout(rollout) {
  const fileTokens = new ThreadTokens();
  const forkTokens = new ThreadTokens();
  const fileToolCalls = new ToolCallTally();
  const forkToolCalls = new ToolCallTally();
  const range = new TimeRange();
  let activity = new SessionActivity();
  let threadMeta;
  let hasForkEnd = false;
  let model;

  for await (const line of readLines(rollout)) {
    const record = parseRecord(line);
    const payload = record?.payload;
    const time = Date.parse(record?.timestamp);

    range.include(time);

    // A fork also holds the `session_meta` of its parent, after its own.
    if (record?.type === 'session_meta' && threadMeta === undefined) {
      threadMeta = payload;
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

  // Codex CLI starts a subagent thread or an internal thread, such as a memory consolidation,
  // inside another session.
  const isRootThread =
    threadMeta?.source?.subagent === undefined && threadMeta?.source?.internal === undefined;

  return {
    activeMs: activity.countActiveMs(),
    isSession: isRootThread && threadTokens.hasResponse,
    models: threadTokens.models,
    range,
    tokens: threadTokens.tokens,
    toolCalls: hasForkEnd ? forkToolCalls : fileToolCalls,
  };
}

// Codex CLI writes `sessions/YYYY/MM/DD/rollout-*.jsonl`. The walk holds the entries of one folder
// for each level, so it never holds a list of the whole history.
async function* listRollouts(directory) {
  for (const entry of await listEntries(directory)) {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) {
      yield* listRollouts(path);
    } else if (isTranscript(entry) && entry.name.startsWith('rollout-')) {
      yield path;
    }
  }
}

async function readRollouts(codexHome) {
  const transcriptTally = new TranscriptTally();

  for await (const rollout of listRollouts(join(codexHome, 'sessions'))) {
    transcriptTally.add(await readRollout(rollout));
  }

  return transcriptTally;
}

async function readCodex(codexHome) {
  const promptTally = await readCodexPromptHistory(codexHome);
  const transcriptTally = await readRollouts(codexHome);

  return {
    block: { ...promptTally.toBlockFields(), ...transcriptTally.toBlockFields() },
    promptTally,
  };
}

class NoHistoryError extends Error {}

function hasHistory(block) {
  return block.promptHistoryPeriod !== null || block.transcriptPeriod !== null;
}

async function buildProfile({ claudeConfigDir, codexHome }) {
  const claudeCode = await readClaudeCode(claudeConfigDir);
  const codex = await readCodex(codexHome);
  const hasClaudeCode = hasHistory(claudeCode.block);
  const hasCodex = hasHistory(codex.block);

  if (!hasClaudeCode && !hasCodex) {
    throw new NoHistoryError(
      'Found no Claude Code or Codex CLI history on this machine. The script made no profile.',
    );
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    activeDays: PromptTally.countActiveDays([claudeCode.promptTally, codex.promptTally]),
    ...(hasClaudeCode && { claudeCode: claudeCode.block }),
    ...(hasCodex && { codex: codex.block }),
  };
}

class UploadError extends Error {}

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
function getConfigDir() {
  const configHome =
    process.platform === 'win32'
      ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : process.env.XDG_CONFIG_HOME || join(homedir(), '.config');

  return join(configHome, 'reyz-wrapped');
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

// Only the owner can read the file. An upload token replaces the profile, and a sample holds
// prompts.
async function writePrivateJson(path, value) {
  await mkdir(dirname(path), { mode: 0o700, recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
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

// Prints the sample for the agent and saves it. The pick reads the saved sample to map each number
// to the text that the agent saw.
async function writeSample(claudeConfigDir) {
  const candidates = await readQuoteSample(claudeConfigDir);

  await writePrivateJson(join(getConfigDir(), 'sample.json'), { candidates });

  process.stdout.write(describeSample(candidates));
}

async function readSample(samplePath) {
  try {
    const { candidates } = JSON.parse(await readFile(samplePath, 'utf8'));

    return Array.isArray(candidates) ? candidates : [];
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new PickError('No sample to pick from. Run the script with --sample first.');
    }

    throw error;
  }
}

// Prints the story link only. The upload token stays in the file, out of the agent transcript.
// The quotes come from the Claude Code history, so they join the Claude Code block.
async function uploadProfile(historyDirs, pick) {
  const origin = new URL(process.env.REYZ_WRAPPED_ORIGIN || DEFAULT_ORIGIN).origin;
  const uploadsPath = join(getConfigDir(), 'uploads.json');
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

if (import.meta.main) {
  const { values: options } = parseArgs({
    options: {
      output: { type: 'string' },
      pick: { type: 'string' },
      sample: { type: 'boolean' },
      upload: { type: 'boolean' },
    },
  });

  const historyDirs = {
    claudeConfigDir: process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
    codexHome: process.env.CODEX_HOME || join(homedir(), '.codex'),
  };

  try {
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
  } catch (error) {
    const isReported =
      error instanceof UploadError || error instanceof NoHistoryError || error instanceof PickError;

    if (!isReported) {
      throw error;
    }

    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
