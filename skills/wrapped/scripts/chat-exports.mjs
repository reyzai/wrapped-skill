import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { isUsableTime, MS_PER_SECOND, SKIPPED_READ_ERRORS } from './history.mjs';

// Bound: the script holds one conversation at a time, and never one larger than this.
export const MAX_CONVERSATION_BYTES = 64 * 1024 * 1024;

const OPEN_BRACE = 0x7b;
const CLOSE_BRACE = 0x7d;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACKET = 0x5d;
const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const WHITESPACE_BYTES = new Set([0x20, 0x09, 0x0a, 0x0d]);

const OVERSIZED_ITEM = Symbol('oversized item');

// A large ChatGPT export splits `conversations.json` into numbered parts of the same shape.
const CONVERSATIONS_FILE_NAME = 'conversations.json';
const CONVERSATIONS_PART_PATTERN = /^conversations-\d+\.json$/u;

// A typed prompt with an image or a file attached is `multimodal_text`. Its string parts hold the
// typed text.
const TYPED_CONTENT_TYPES = new Set(['text', 'multimodal_text']);

export class ChatExportError extends Error {}

// Finds the objects of a top-level JSON array in a byte stream. It tracks the strings and their
// escapes, so a bracket inside a string never ends an object.
class JsonArrayScanner {
  #state = 'beforeArray';
  #depth = 0;
  #isInString = false;
  #isEscaped = false;
  #itemChunks = [];
  #itemBytes = 0;

  // Yields the JSON text of each object that ends in the chunk, or `OVERSIZED_ITEM` for an object
  // over the cap.
  *scan(chunk) {
    let itemStart = 0;

    for (let index = 0; index < chunk.length; index += 1) {
      const byte = chunk[index];

      if (this.#state === 'inItem') {
        if (this.#isItemEnd(byte)) {
          this.#keep(chunk.subarray(itemStart, index + 1));
          this.#state = 'betweenItems';

          yield this.#takeItem();
        }

        continue;
      }

      if (WHITESPACE_BYTES.has(byte)) {
        continue;
      }

      if (this.#state === 'beforeArray' && byte === OPEN_BRACKET) {
        this.#state = 'betweenItems';
      } else if (this.#state === 'betweenItems' && byte === OPEN_BRACE) {
        this.#state = 'inItem';
        this.#depth = 1;
        itemStart = index;
      } else if (this.#state === 'betweenItems' && byte === CLOSE_BRACKET) {
        this.#state = 'afterArray';
      } else if (this.#state !== 'betweenItems' || byte !== COMMA) {
        throw new ChatExportError(
          'A conversations file of the export holds no list of conversations.',
        );
      }
    }

    if (this.#state === 'inItem') {
      this.#keep(chunk.subarray(itemStart));
    }
  }

  finish() {
    if (this.#state !== 'afterArray') {
      throw new ChatExportError(
        'A conversations file of the export ends before its last conversation.',
      );
    }
  }

  #isItemEnd(byte) {
    if (this.#isInString) {
      if (this.#isEscaped) {
        this.#isEscaped = false;
      } else if (byte === BACKSLASH) {
        this.#isEscaped = true;
      } else if (byte === QUOTE) {
        this.#isInString = false;
      }

      return false;
    }

    if (byte === QUOTE) {
      this.#isInString = true;
    } else if (byte === OPEN_BRACE || byte === OPEN_BRACKET) {
      this.#depth += 1;
    } else if (byte === CLOSE_BRACE || byte === CLOSE_BRACKET) {
      this.#depth -= 1;
    }

    return this.#depth === 0;
  }

  // Past the cap, the scanner drops the bytes and only counts them.
  #keep(bytes) {
    this.#itemBytes += bytes.length;

    if (this.#itemBytes > MAX_CONVERSATION_BYTES) {
      this.#itemChunks = [];
    } else {
      this.#itemChunks.push(bytes);
    }
  }

  #takeItem() {
    const item =
      this.#itemBytes > MAX_CONVERSATION_BYTES
        ? OVERSIZED_ITEM
        : Buffer.concat(this.#itemChunks, this.#itemBytes).toString('utf8');

    this.#itemChunks = [];
    this.#itemBytes = 0;

    return item;
  }
}

function parseConversation(json) {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

async function listFileNames(exportDir) {
  try {
    return await readdir(exportDir);
  } catch (error) {
    if (SKIPPED_READ_ERRORS.has(error.code)) {
      return [];
    }

    throw error;
  }
}

async function listConversationFiles(exportDir) {
  const fileNames = await listFileNames(exportDir);

  const conversationFileNames = fileNames.includes(CONVERSATIONS_FILE_NAME)
    ? [CONVERSATIONS_FILE_NAME]
    : fileNames.filter((fileName) => CONVERSATIONS_PART_PATTERN.test(fileName)).sort();

  if (conversationFileNames.length === 0) {
    throw new ChatExportError(
      `Found no conversations.json and no conversations-000.json in ${exportDir}. Pass the folder of the unzipped export.`,
    );
  }

  return conversationFileNames.map((fileName) => join(exportDir, fileName));
}

async function readConversationFileAndCountPrompts(path, toUserMessages, promptTally) {
  const file = await open(path);
  const scanner = new JsonArrayScanner();
  let skippedConversationCount = 0;

  for await (const chunk of file.createReadStream()) {
    for (const item of scanner.scan(chunk)) {
      if (item === OVERSIZED_ITEM) {
        skippedConversationCount += 1;

        continue;
      }

      for (const { text, time } of toUserMessages(parseConversation(item))) {
        if (text.trim() !== '' && isUsableTime(time)) {
          promptTally.add(text, time);
        }
      }
    }
  }

  scanner.finish();

  return skippedConversationCount;
}

// Reads only the conversation files. The other files of an export, such as `users.json` or the
// memories, hold personal data that the profile never needs.
export async function readConversationsAndCountPrompts(exportDir, toUserMessages, promptTally) {
  let skippedConversationCount = 0;

  for (const path of await listConversationFiles(exportDir)) {
    skippedConversationCount += await readConversationFileAndCountPrompts(
      path,
      toUserMessages,
      promptTally,
    );
  }

  return skippedConversationCount;
}

export function* toClaudeChatUserMessages(conversation) {
  if (!Array.isArray(conversation?.chat_messages)) {
    return;
  }

  for (const message of conversation.chat_messages) {
    if (message?.sender === 'human' && typeof message.text === 'string') {
      yield { text: message.text, time: Date.parse(message.created_at) };
    }
  }
}

// ChatGPT stores the custom instructions as a user message too: a hidden one, one with the flag
// `is_user_system_message`, or one of the content type `user_editable_context`.
function isTypedChatGptMessage(message) {
  return (
    message?.author?.role === 'user' &&
    TYPED_CONTENT_TYPES.has(message.content?.content_type) &&
    Array.isArray(message.content.parts) &&
    message.metadata?.is_visually_hidden_from_conversation !== true &&
    message.metadata?.is_user_system_message !== true
  );
}

// A conversation keeps each edited and each regenerated branch in `mapping`. Each user message of
// each branch was sent, so each one counts.
export function* toChatGptUserMessages(conversation) {
  for (const node of Object.values(conversation?.mapping ?? {})) {
    const message = node?.message;

    if (isTypedChatGptMessage(message)) {
      const text = message.content.parts.filter((part) => typeof part === 'string').join('\n');

      yield { text, time: message.create_time * MS_PER_SECOND };
    }
  }
}
