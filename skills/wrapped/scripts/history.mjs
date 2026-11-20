import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

// The reader skips a longer line. The longest line in real history was 4 MiB.
const MAX_LINE_BYTES = 32 * 1024 * 1024;

const NEWLINE = 0x0a;

export const COMMAND_PATTERN = /^\/([A-Za-z0-9][\w.:-]*)(?:\s+([\s\S]*))?$/u;
const BASH_MODE_PREFIX = '!';
const EXIT_COMMAND_PATTERN = /^\s*(?:exit|quit)\s*$/iu;

export async function* readLines(path) {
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

export function parseRecord(line) {
  try {
    return JSON.parse(line);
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

// Case and runs of white space do not make two prompts different. The hash keeps 44 characters for
// each prompt, so a long prompt costs no more memory than a short one.
export function hashPrompt(prompt) {
  return createHash('sha256').update(collapseWhitespace(prompt).toLowerCase()).digest('base64');
}
