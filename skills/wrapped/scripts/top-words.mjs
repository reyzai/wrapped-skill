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

// English dev prompts hold these short Turkish stop words too, as in `az login` or `replace var`.
const AMBIGUOUS_TURKISH_STOP_WORDS = new Set([
  'az',
  'o',
  'ne',
  'de',
  'en',
  'da',
  'ya',
  'var',
  'ama',
  'tam',
]);

// A word counts only when a common word list holds it, no stop word list does, and the quote scrub
// keeps it as it is. Thus a name that is no common word never counts, and neither does a password
// word. The third set holds the Turkish stop words that mark a prompt as Turkish.
export async function readWordSets() {
  const englishStopWords = await readWordList('stop-words.txt');
  const turkishStopWords = await readWordList('stop-words-tr.txt');
  const englishCommonWords = await readWordList('common-words.txt');
  const turkishCommonWords = await readWordList('common-words-tr.txt');

  const isCountable = (word) =>
    WORD_PATTERN.test(word) &&
    word.length <= MAX_WORD_LENGTH &&
    !englishStopWords.has(word) &&
    !turkishStopWords.has(word) &&
    scrubQuote(word) === word;

  const isEnglish = (word) => englishCommonWords.has(word) || englishStopWords.has(word);

  return {
    countableEnglishWords: new Set([...englishCommonWords].filter(isCountable)),
    countableTurkishOnlyWords: new Set(
      [...turkishCommonWords].filter((word) => isCountable(word) && !englishCommonWords.has(word)),
    ),
    // The Turkish stop word list also holds English words, such as `on`, `her` and `nice`.
    turkishOnlyStopWords: new Set(
      [...turkishStopWords].filter(
        (word) => !isEnglish(word) && !AMBIGUOUS_TURKISH_STOP_WORDS.has(word),
      ),
    ),
  };
}

const MIN_DOTLESS_TOKEN_LENGTH = 3;

// English writes the capital `I` too, so only the capital `İ` marks a Turkish prompt.
const TURKISH_LETTER_PATTERN = /[çğıöşüÇĞÖŞÜİ]/u;

// The map holds at most one entry for each countable word, about 41 000.
export class WordCounter {
  #countableEnglishWords;
  #countableTurkishOnlyWords;
  #turkishOnlyStopWords;
  #usesByWord = new Map();

  constructor({ countableEnglishWords, countableTurkishOnlyWords, turkishOnlyStopWords }) {
    this.#countableEnglishWords = countableEnglishWords;
    this.#countableTurkishOnlyWords = countableTurkishOnlyWords;
    this.#turkishOnlyStopWords = turkishOnlyStopWords;
  }

  count(prompt) {
    const tokenForms = [...prompt.matchAll(TOKEN_PATTERN)]
      .filter(([, token]) => token !== undefined)
      .map(([, token]) => this.#toWordForms(token));

    const isTurkish = this.#isTurkishPrompt(prompt, tokenForms);

    for (const forms of tokenForms) {
      const word = forms.find(
        (form) =>
          this.#countableEnglishWords.has(form) ||
          (isTurkish && this.#countableTurkishOnlyWords.has(form)),
      );

      if (word !== undefined) {
        this.#usesByWord.set(word, (this.#usesByWord.get(word) ?? 0) + 1);
      }
    }
  }

  // A capital token such as `KAPI` marks a Turkish prompt through its dotless form. The English
  // capitals `TIP`, `KIT` and `SIN` have a Turkish dotless form too, so an English word never marks.
  #isTurkishPrompt(prompt, tokenForms) {
    return (
      // A prompt can arrive decomposed (NFD), so `u` and U+0308 must compose to `ü` before the test.
      TURKISH_LETTER_PATTERN.test(prompt.normalize('NFKC')) ||
      tokenForms.some(
        ([form, dotlessForm]) =>
          this.#turkishOnlyStopWords.has(form) ||
          this.#turkishOnlyStopWords.has(dotlessForm) ||
          (dotlessForm !== undefined &&
            !this.#countableEnglishWords.has(form) &&
            this.#countableTurkishOnlyWords.has(dotlessForm)),
      )
    );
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
