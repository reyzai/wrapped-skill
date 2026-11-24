import { fileURLToPath } from 'node:url';

import { readLines } from './history.mjs';
import { foldCase } from './phrases.mjs';
import { scrubQuote } from './scrub-quote.mjs';

// The schema holds the same caps and pattern.
export const MAX_TOP_WORDS = 10;
export const MAX_WORD_LENGTH = 15;
export const WORD_PATTERN = /^[a-zçğıöşü]+$/u;

// Claude Code writes a marker such as `[Pasted text #1 +10 lines]` or `[Image #2]` for each paste.
// The bound on the marker keeps the scan linear on a line with no closing bracket.
const TOKEN_PATTERN = /\[(?:Pasted text|Image)\b[^\]]{0,40}\]|(\S+)/giu;

// A slash, a backslash or an @ after a word marks a path or an email, which the quote scrub masks.
// So they stay, and the token is no word. The lookahead takes them out of the closing punctuation,
// because Node.js 18 cannot parse the `v` flag that a class difference needs.
const EDGE_PUNCTUATION_PATTERN = /^[\p{Ps}\p{Pi}"']+|(?:(?![/\\@])[\p{Pe}\p{Pf}\p{Po}])+$/gu;

async function readWordList(fileName) {
  const words = new Set();
  const path = fileURLToPath(new URL(`../words/${fileName}`, import.meta.url));

  for await (const line of readLines(path)) {
    words.add(line.trim());
  }

  return words;
}

// A word counts only when a common word list holds it, no stop word list does, and the quote scrub
// keeps it as it is. Thus a name that is no common word never counts, and neither does a password
// word. The lists cover English and Turkish.
export async function readCountableWords() {
  const stopWords = new Set([
    ...(await readWordList('stop-words.txt')),
    ...(await readWordList('stop-words-tr.txt')),
  ]);
  const commonWords = new Set([
    ...(await readWordList('common-words.txt')),
    ...(await readWordList('common-words-tr.txt')),
  ]);

  return new Set(
    [...commonWords].filter(
      (word) =>
        WORD_PATTERN.test(word) &&
        word.length <= MAX_WORD_LENGTH &&
        !stopWords.has(word) &&
        scrubQuote(word) === word,
    ),
  );
}

const MIN_DOTLESS_TOKEN_LENGTH = 3;

// The map holds at most one entry for each countable word, about 41 000.
export class WordCounter {
  #countableWords;
  #usesByWord = new Map();

  constructor(countableWords) {
    this.#countableWords = countableWords;
  }

  count(prompt) {
    for (const [, token] of prompt.matchAll(TOKEN_PATTERN)) {
      if (token === undefined) {
        continue;
      }

      const word = this.#toWordForms(token).find((form) => this.#countableWords.has(form));

      if (word !== undefined) {
        this.#usesByWord.set(word, (this.#usesByWord.get(word) ?? 0) + 1);
      }
    }
  }

  // Turkish writes the capital of `ı` as `I`, so a token with `I` tries both small letters. A short
  // token keeps `i`, so the English `I`, `IN` or `IS` never turns into a Turkish word.
  #toWordForms(token) {
    const smallLetters =
      token.includes('I') && token.length >= MIN_DOTLESS_TOKEN_LENGTH ? ['i', 'ı'] : ['i'];

    return smallLetters.map((smallI) =>
      foldCase(token, smallI).replaceAll(EDGE_PUNCTUATION_PATTERN, ''),
    );
  }

  rank() {
    return [...this.#usesByWord]
      .map(([word, uses]) => ({ word, uses }))
      .toSorted(
        (left, right) => right.uses - left.uses || left.word.localeCompare(right.word, 'en'),
      )
      .slice(0, MAX_TOP_WORDS);
  }
}
