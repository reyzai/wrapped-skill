import { fileURLToPath } from 'node:url';

import { readLines } from './history.mjs';
import { scrubQuote } from './scrub-quote.mjs';

// The schema holds the same caps and pattern.
export const MAX_TOP_WORDS = 10;
export const MAX_WORD_LENGTH = 15;
export const WORD_PATTERN = /^[a-z]+$/u;

// Claude Code writes a marker such as `[Pasted text #1 +10 lines]` or `[Image #2]` for each paste.
// The bound on the marker keeps the scan linear on a line with no closing bracket.
const TOKEN_PATTERN = /\[(?:Pasted text|Image)\b[^\]]{0,40}\]|(\S+)/giu;

// A slash, a backslash or an @ after a word marks a path or an email, which the quote scrub masks.
// So they stay, and the token is no word.
const EDGE_PUNCTUATION_PATTERN = /^[\p{Ps}\p{Pi}"']+|[[\p{Pe}\p{Pf}\p{Po}]--[\/\\@]]+$/gv;

async function readWordList(fileName) {
  const words = new Set();
  const path = fileURLToPath(new URL(`../words/${fileName}`, import.meta.url));

  for await (const line of readLines(path)) {
    words.add(line.trim());
  }

  return words;
}

// A word counts only when the common word list holds it, the stop word list does not, and the
// quote scrub keeps it as it is. Thus a name that is no common word never counts, and neither does
// a password word.
export async function readCountableWords() {
  const stopWords = await readWordList('stop-words.txt');
  const commonWords = await readWordList('common-words.txt');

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

// The map holds at most one entry for each countable word, about 11 000.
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

      const word = token.normalize('NFKC').toLowerCase().replaceAll(EDGE_PUNCTUATION_PATTERN, '');

      if (this.#countableWords.has(word)) {
        this.#usesByWord.set(word, (this.#usesByWord.get(word) ?? 0) + 1);
      }
    }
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
