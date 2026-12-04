import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream';
import zlib from 'node:zlib';

import { foldCase } from './phrases.mjs';

// The reader skips a longer line. The longest line in real history was 4 MiB.
const MAX_LINE_BYTES = 32 * 1024 * 1024;

const NEWLINE = 0x0a;

export const COMMAND_PATTERN = /^\/([A-Za-z0-9][\w.:-]*)(?:\s+([\s\S]*))?$/u;
export const BASH_MODE_PREFIX = '!';
const EXIT_COMMAND_PATTERN = /^\s*(?:exit|quit)\s*$/iu;
export const BYTE_ORDER_MARK = '\uFEFF';

// A record time outside the years 2000 to 9998 shows no valid day, so the site would refuse the
// profile. The end leaves a day of margin, because a time zone can move a day into the next year.
const FIRST_USABLE_TIME = Date.UTC(2000, 0, 1);
const END_OF_USABLE_TIME = Date.UTC(9999, 0, 1);

export const MS_PER_SECOND = 1000;

// A reader skips a file or a folder that it cannot open, so one bad entry never stops the run.
export const SKIPPED_READ_ERRORS = new Set(['EACCES', 'EISDIR', 'ENOENT', 'ENOTDIR', 'EPERM']);

// Codex compresses a rollout to one zstd frame. Node.js reads zstd from 22.15 and 23.8 on.
export const ZSTD_EXTENSION = '.zst';
export const CAN_READ_ZSTD = typeof zlib.createZstdDecompress === 'function';

export function isUsableTime(time) {
  return Number.isFinite(time) && time >= FIRST_USABLE_TIME && time < END_OF_USABLE_TIME;
}

// The pipeline destroys both streams on an error, so the reader gets the error of either one.
function openPlainOrZstdFile(path) {
  const file = createReadStream(path);

  if (!path.endsWith(ZSTD_EXTENSION)) {
    return file;
  }

  return pipeline(file, zlib.createZstdDecompress(), () => {});
}

// A zstd frame that is cut off or broken gives no more lines.
function isBrokenFrame(error) {
  return error.code === 'Z_BUF_ERROR' || String(error.code).startsWith('ZSTD_error_');
}

// A file that the reader cannot open gives no chunks, and a broken frame gives no more.
async function* readChunks(path) {
  try {
    yield* openPlainOrZstdFile(path);
  } catch (error) {
    if (SKIPPED_READ_ERRORS.has(error.code) || isBrokenFrame(error)) {
      return;
    }

    throw error;
  }
}

export async function* readLines(path) {
  let pieces = [];
  let pendingBytes = 0;

  for await (const chunk of readChunks(path)) {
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

  if (pendingBytes > 0 && pendingBytes <= MAX_LINE_BYTES) {
    yield Buffer.concat(pieces).toString('utf8');
  }
}

// A synced history can link a transcript or a folder. The entry then takes the type of its target.
// A broken link is neither a file nor a folder, so the walk skips it.
async function followLink(directory, entry) {
  if (!entry.isSymbolicLink()) {
    return entry;
  }

  try {
    const target = await stat(join(directory, entry.name));

    return {
      isDirectory: () => target.isDirectory(),
      isFile: () => target.isFile(),
      name: entry.name,
    };
  } catch {
    return entry;
  }
}

export async function listEntries(directory) {
  try {
    const entries = await readdir(directory, { withFileTypes: true });

    return await Promise.all(entries.map((entry) => followLink(directory, entry)));
  } catch (error) {
    if (SKIPPED_READ_ERRORS.has(error.code)) {
      return [];
    }

    throw error;
  }
}

export function parseRecord(line) {
  try {
    return JSON.parse(line.startsWith(BYTE_ORDER_MARK) ? line.slice(1) : line);
  } catch {
    return undefined;
  }
}

export function collapseWhitespace(text) {
  return text.replaceAll(/\s+/gu, ' ').trim();
}

// A prompt is a typed line. A slash command with text after it is a prompt too. A bare slash
// command, bash mode input and a bare `exit` or `quit`, which ends the CLI, are not.
export function isPrompt(text) {
  const command = COMMAND_PATTERN.exec(text);
  const isBareCommand = command !== null && (command[2] ?? '').trim() === '';

  return !isBareCommand && !text.startsWith(BASH_MODE_PREFIX) && !EXIT_COMMAND_PATTERN.test(text);
}

const ASCII_LETTER_BY_TURKISH_LETTER = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u' };

const TURKISH_LETTER_PATTERN = new RegExp(
  `[${Object.keys(ASCII_LETTER_BY_TURKISH_LETTER).join('')}]`,
  'gu',
);

// Many people type Turkish with no Turkish letters, as `cok` for `çok`. The fold covers every language
// on purpose: the key is the whole prompt, and the agent's `--group` joins or keeps spellings by meaning.
function toAscii(text) {
  return text.replaceAll(
    TURKISH_LETTER_PATTERN,
    (letter) => ASCII_LETTER_BY_TURKISH_LETTER[letter],
  );
}

// The lookbehind starts a match only at the first character of a run. Without it, a long run that
// does not end the prompt takes quadratic time.
const PROMPT_EDGE_PUNCTUATION_PATTERN = /^\p{P}+|(?<!\p{P})\p{P}+$/gu;

// A run of two letters stays, so `good` and `commit` keep their spelling.
const LETTER_RUN_PATTERN = /(\p{L})\1{2,}/gu;

// Case, Turkish letters typed as ASCII, runs of white space, the punctuation at either end and a run
// of three or more of one letter do not make two prompts different. So `ok`, `OK.`, ` ok ` and
// `okkkk` are one prompt. The hash keeps 44 characters for each prompt, so a long prompt costs no
// more memory than a short one.
export function hashPrompt(prompt) {
  const folded = toAscii(foldCase(collapseWhitespace(prompt)));

  const key = folded
    .replaceAll(PROMPT_EDGE_PUNCTUATION_PATTERN, '')
    .trim()
    .replaceAll(LETTER_RUN_PATTERN, '$1');

  // A prompt of punctuation only, such as `?` or `!!!`, keeps its punctuation, so two of them differ.
  return createHash('sha256')
    .update(key === '' ? folded : key)
    .digest('base64');
}
