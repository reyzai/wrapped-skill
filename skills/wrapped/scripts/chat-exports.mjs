import { createReadStream } from 'node:fs';
import { join } from 'node:path';

import { BYTE_ORDER_MARK, listEntries, MS_PER_SECOND } from './history.mjs';
import { toSlashCommandName } from './scrub-quote.mjs';

// Bound: the script holds one conversation at a time, and never one larger than this.
const MAX_CONVERSATION_MIB = 64;
const MAX_CONVERSATION_BYTES = MAX_CONVERSATION_MIB * 1024 * 1024;

const OPEN_BRACE = 0x7b;
const CLOSE_BRACE = 0x7d;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACKET = 0x5d;
const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const WHITESPACE_BYTES = new Set([0x20, 0x09, 0x0a, 0x0d]);
const BYTE_ORDER_MARK_BYTES = Buffer.from(BYTE_ORDER_MARK);

const OVERSIZED_ITEM = Symbol('oversized item');

// A large ChatGPT export splits `conversations.json` into numbered parts of the same shape.
const CONVERSATIONS_FILE_NAME = 'conversations.json';
const CONVERSATIONS_PART_PATTERN = /^conversations-\d+\.json$/u;

// A typed prompt with an image or a file attached is `multimodal_text`. Its string parts hold the
// typed text.
const TYPED_CONTENT_TYPES = new Set(['text', 'multimodal_text']);

export class ChatExportError extends Error {}

class JsonArrayError extends Error {}

const NO_TOP_LEVEL_ARRAY = 'holds no top-level array of objects';

// Finds the objects of a top-level JSON array in a byte stream. It tracks the strings and their
// escapes, so a bracket inside a string never ends an object.
class JsonArrayScanner {
  #maxItemBytes;
  #state = 'beforeArray';
  #isFirstChunk = true;
  #depth = 0;
  #isInString = false;
  #isEscaped = false;
  #itemChunks = [];
  #itemBytes = 0;

  constructor(maxItemBytes) {
    this.#maxItemBytes = maxItemBytes;
  }

  // Yields the JSON text of each object that ends in the chunk, or `OVERSIZED_ITEM` for an object
  // over the cap.
  *scan(chunk) {
    const skipsByteOrderMark =
      this.#isFirstChunk &&
      BYTE_ORDER_MARK_BYTES.equals(chunk.subarray(0, BYTE_ORDER_MARK_BYTES.length));

    const firstIndex = skipsByteOrderMark ? BYTE_ORDER_MARK_BYTES.length : 0;
    let itemStart = 0;

    this.#isFirstChunk = false;

    for (let index = firstIndex; index < chunk.length; index += 1) {
      const byte = chunk[index];

      if (this.#state === 'inItem') {
        if (this.#trackByteAndDetectItemEnd(byte)) {
          this.#appendItemBytesOrDropPastCap(chunk.subarray(itemStart, index + 1));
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
        throw new JsonArrayError(NO_TOP_LEVEL_ARRAY);
      }
    }

    if (this.#state === 'inItem') {
      this.#appendItemBytesOrDropPastCap(chunk.subarray(itemStart));
    }
  }

  finish() {
    if (this.#state === 'beforeArray') {
      throw new JsonArrayError(NO_TOP_LEVEL_ARRAY);
    }

    if (this.#state !== 'afterArray') {
      throw new JsonArrayError('ends before its top-level array closes');
    }
  }

  #trackByteAndDetectItemEnd(byte) {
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

  #appendItemBytesOrDropPastCap(bytes) {
    this.#itemBytes += bytes.length;

    if (this.#itemBytes > this.#maxItemBytes) {
      this.#itemChunks = [];
    } else {
      this.#itemChunks.push(bytes);
    }
  }

  #takeItem() {
    const item =
      this.#itemBytes > this.#maxItemBytes
        ? OVERSIZED_ITEM
        : Buffer.concat(this.#itemChunks, this.#itemBytes).toString('utf8');

    this.#itemChunks = [];
    this.#itemBytes = 0;

    return item;
  }
}

// Reads only the conversation files of an export. The other files, such as `users.json` or the
// memories, hold personal data that the profile never needs.
export class ChatExport {
  #chatApp;
  #exportDir;
  #oversizedConversationCount = 0;
  #brokenConversationCount = 0;

  constructor(chatApp, exportDir) {
    this.#chatApp = chatApp;
    this.#exportDir = exportDir;
  }

  // Yields each user message as `role` `user`, and the text of each reply as `role` `assistant`.
  async *readMessages() {
    for (const path of await this.#listConversationFiles()) {
      yield* this.#readConversationFile(path);
    }
  }

  toSkipWarnings() {
    const { appName } = this.#chatApp;
    const warnings = [];

    if (this.#oversizedConversationCount > 0) {
      warnings.push(
        `Skipped ${appName} conversations over ${MAX_CONVERSATION_MIB} MiB: ${this.#oversizedConversationCount}.`,
      );
    }

    if (this.#brokenConversationCount > 0) {
      warnings.push(
        `Skipped ${appName} conversations that hold no valid JSON: ${this.#brokenConversationCount}.`,
      );
    }

    return warnings;
  }

  async #listConversationFiles() {
    const entries = await listEntries(this.#exportDir);
    const fileNames = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);

    const conversationFileNames = fileNames.includes(CONVERSATIONS_FILE_NAME)
      ? [CONVERSATIONS_FILE_NAME]
      : fileNames.filter((fileName) => CONVERSATIONS_PART_PATTERN.test(fileName)).sort();

    if (conversationFileNames.length === 0) {
      throw new ChatExportError(
        `Found no conversations.json and no conversations-000.json in ${this.#exportDir}. Pass the folder of the unzipped export.`,
      );
    }

    return conversationFileNames.map((fileName) => join(this.#exportDir, fileName));
  }

  async *#readConversationFile(path) {
    const scanner = new JsonArrayScanner(MAX_CONVERSATION_BYTES);

    try {
      for await (const chunk of createReadStream(path)) {
        for (const item of scanner.scan(chunk)) {
          const conversation = this.#parseOrCountSkipped(item);

          if (conversation !== undefined) {
            yield* this.#chatApp.toMessages(conversation);
          }
        }
      }

      scanner.finish();
    } catch (error) {
      if (error instanceof JsonArrayError) {
        throw new ChatExportError(`The export file ${path} ${error.message}.`);
      }

      // A failed read of the file system carries the failed system call, such as `open`.
      if (error.syscall !== undefined) {
        throw new ChatExportError(`The script cannot read the export file ${path}: ${error.code}.`);
      }

      throw error;
    }
  }

  #parseOrCountSkipped(item) {
    if (item === OVERSIZED_ITEM) {
      this.#oversizedConversationCount += 1;

      return undefined;
    }

    try {
      return JSON.parse(item);
    } catch {
      this.#brokenConversationCount += 1;

      return undefined;
    }
  }
}

// A reply with `content` repeats the text of its text items in `text`, so only one of them counts.
function* toClaudeChatReplies(message) {
  const texts = Array.isArray(message.content)
    ? message.content.filter((item) => item?.type === 'text').map((item) => item.text)
    : [message.text];

  for (const text of texts) {
    if (typeof text === 'string') {
      yield { role: 'assistant', text };
    }
  }
}

function* toClaudeChatMessages(conversation) {
  if (!Array.isArray(conversation.chat_messages)) {
    return;
  }

  for (const message of conversation.chat_messages) {
    if (message?.sender === 'human' && typeof message.text === 'string') {
      yield {
        role: 'user',
        skillName: toSlashCommandName(message.text),
        text: message.text,
        time: Date.parse(message.created_at),
      };
    } else if (message?.sender === 'assistant') {
      yield* toClaudeChatReplies(message);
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

// A tool result has the role `tool`. A text message to a tool, such as `bio`, names that tool as
// its `recipient`, so only a reply to `all` shows in the chat. Code that the model runs has its
// own content type.
function isVisibleChatGptReply(message) {
  return (
    message?.author?.role === 'assistant' &&
    message.recipient === 'all' &&
    message.content?.content_type === 'text' &&
    Array.isArray(message.content.parts) &&
    message.metadata?.is_visually_hidden_from_conversation !== true
  );
}

// A conversation keeps each edited and each regenerated branch in `mapping`. Each message of each
// branch was sent, so each one counts.
function* toChatGptMessages(conversation) {
  for (const node of Object.values(conversation.mapping ?? {})) {
    const message = node?.message;

    if (isTypedChatGptMessage(message)) {
      const text = message.content.parts.filter((part) => typeof part === 'string').join('\n');

      yield { role: 'user', text, time: message.create_time * MS_PER_SECOND };
    } else if (isVisibleChatGptReply(message)) {
      for (const part of message.content.parts) {
        if (typeof part === 'string') {
          yield { role: 'assistant', text: part };
        }
      }
    }
  }
}

// Each chat app: its command-line flag, its block in the profile and the reader of its messages.
// Only claude.ai runs a skill from a typed slash command, so only its user messages carry a
// `skillName`.
export const CHAT_APPS = [
  {
    appName: 'claude.ai',
    flag: 'claude-chat-export',
    key: 'claudeChat',
    toMessages: toClaudeChatMessages,
  },
  {
    appName: 'ChatGPT',
    flag: 'chatgpt-export',
    key: 'chatGpt',
    toMessages: toChatGptMessages,
  },
];
