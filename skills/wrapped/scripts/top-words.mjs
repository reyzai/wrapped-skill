import { BoundedCounter } from './bounded-counter.mjs';
import { foldCase } from './phrases.mjs';
import { parseSampleNumbers } from './quotes.mjs';
import { isSecretWord } from './scrub-quote.mjs';

// The schema holds the same cap and pattern. A word starts with a small or uncased letter of any
// script. A mark, such as a Devanagari vowel sign, may follow a letter.
export const MAX_TOP_WORDS = 10;
export const WORD_PATTERN = /^[\p{Ll}\p{Lm}\p{Lo}][\p{Ll}\p{Lm}\p{Lo}\p{M}]*$/u;

// The sample lists the most used words for the agent to mark. A heavy user types about 35 000
// distinct words, and the 2000 most used words hold each word typed often.
export const MAX_SAMPLED_WORDS = 2000;

// Past this bound, a new word evicts a word with the fewest uses. The secret check runs patterns
// that take quadratic time on a long token, so a word stops at 100 characters too. No real word is
// that long, and a full counter holds about 20 MB.
const MAX_DISTINCT_WORDS = 100_000;
export const MAX_WORD_LENGTH = 100;

// Claude Code writes a marker such as `[Pasted text #1 +10 lines]` or `[Image #2]` for each paste.
// The bound on the marker keeps the scan linear on a line with no closing bracket.
const TOKEN_PATTERN = /\[(?:Pasted text|Image)\b[^\]]{0,40}\]|(\S+)/giu;

const OPENING_PUNCTUATION_PATTERN = /^[\p{Ps}\p{Pi}"']+/u;

// A slash, a backslash or an @ after a word marks a path or an email, which the quote scrub masks.
// So they stay, and the token is no word. The lookahead takes them out of the closing punctuation,
// because Node.js 18 cannot parse the `v` flag that a class difference needs.
const CLOSING_PUNCTUATION_CHARACTER = String.raw`(?![/\\@])[\p{Pe}\p{Pf}\p{Po}]`;

// The lookbehind starts a match only at the first character of a run. Without it, a long run that
// does not end the token takes quadratic time.
const CLOSING_PUNCTUATION_PATTERN = new RegExp(
  `(?<!${CLOSING_PUNCTUATION_CHARACTER})(?:${CLOSING_PUNCTUATION_CHARACTER})+$`,
  'u',
);

// English writes the capital `I` too, so only these letters mark a Turkish token.
const TURKISH_LETTER_PATTERN = /[çğöşüÇĞÖŞÜİ]/u;

// Turkish writes the capital of `ı` as `I`, so a token with another Turkish letter folds `I` to
// `ı`, as in `ÇALIŞTIR`. Any other token folds it to `i`.
function toWord(token) {
  const normalized = token.normalize('NFKC');
  const smallI = TURKISH_LETTER_PATTERN.test(normalized) ? 'ı' : 'i';

  return foldCase(normalized, smallI)
    .replace(OPENING_PUNCTUATION_PATTERN, '')
    .replace(CLOSING_PUNCTUATION_PATTERN, '');
}

// Each token of the prompt gives one lower-case word. A paste marker gives no token.
export function splitIntoWords(prompt) {
  return [...prompt.matchAll(TOKEN_PATTERN)]
    .filter(([, token]) => token !== undefined)
    .map(([, token]) => toWord(token));
}

// The kinds of word that the agent marks in the sample. A filler word, such as `ve` or `the`, leaves
// the top words. Each other kind counts the prompts that hold at least one word of it.
export const WORD_MARKS = ['filler', 'please', 'swear', 'thanks'];

const NO_MARKED_WORDS = new Map();

// A word counts unless it is a secret word. The script judges no word: the agent marks the fillers,
// the swear words and the words of please and thanks in the sample. The counter keeps the prompt
// count for each set of marked words that a prompt holds, so a prompt with two swear words counts
// once, and a marked word that the new sample lacks drops out after the read.
export class WordCounter {
  #markedWordsByNumber;
  #markedWords;
  #promptsByMarkedWords = new Map();
  #usesByWord = new BoundedCounter(MAX_DISTINCT_WORDS);

  // `markedWordsByNumber` maps each mark to the numbers and the words of the saved sample.
  constructor(markedWordsByNumber = NO_MARKED_WORDS) {
    this.#markedWordsByNumber = markedWordsByNumber;
    this.#markedWords = new Set(
      [...markedWordsByNumber.values()].flatMap((wordByNumber) => [...wordByNumber.values()]),
    );
  }

  count(prompt) {
    const markedWords = new Set();

    for (const word of splitIntoWords(prompt)) {
      if (WORD_PATTERN.test(word) && this.#canCount(word)) {
        this.#usesByWord.add(word);
      }

      if (this.#markedWords.has(word)) {
        markedWords.add(word);
      }
    }

    if (markedWords.size > 0) {
      const key = [...markedWords].toSorted().join(' ');

      this.#promptsByMarkedWords.set(key, (this.#promptsByMarkedWords.get(key) ?? 0) + 1);
    }
  }

  // The most used words, for the agent to mark.
  toSample() {
    return this.#rankWords(new Set()).slice(0, MAX_SAMPLED_WORDS);
  }

  // A marked word counts only when the new sample holds it too. Thus an edited sample file adds no
  // word. A word holds no space, so a space joins the marked words of a prompt into one key.
  toProfileFields() {
    const sampledWords = new Set(this.toSample().map(({ word }) => word));
    const skippedNumbers = [];
    const wordsByMark = new Map(WORD_MARKS.map((mark) => [mark, new Set()]));

    for (const [mark, wordByNumber] of this.#markedWordsByNumber) {
      for (const [number, word] of wordByNumber) {
        if (sampledWords.has(word)) {
          wordsByMark.get(mark).add(word);
        } else {
          skippedNumbers.push(number);
        }
      }
    }

    return {
      skippedNumbers: [...new Set(skippedNumbers)],
      topWords: this.#rankWords(wordsByMark.get('filler')).slice(0, MAX_TOP_WORDS),
      promptsWithPlease: this.#countPromptsWithAny(wordsByMark.get('please')),
      promptsWithThanks: this.#countPromptsWithAny(wordsByMark.get('thanks')),
      promptsWithSwearWord: this.#countPromptsWithAny(wordsByMark.get('swear')),
    };
  }

  #rankWords(fillerWords) {
    return [...this.#usesByWord.entries()]
      .filter(([word]) => !fillerWords.has(word))
      .map(([word, uses]) => ({ word, uses }))
      .toSorted(
        (left, right) => right.uses - left.uses || left.word.localeCompare(right.word, 'en'),
      );
  }

  #countPromptsWithAny(words) {
    let prompts = 0;

    for (const [key, count] of this.#promptsByMarkedWords) {
      if (key.split(' ').some((word) => words.has(word))) {
        prompts += count;
      }
    }

    return prompts;
  }

  // A word that the counter holds passed the secret check already.
  #canCount(word) {
    if (this.#usesByWord.has(word)) {
      return true;
    }

    return word.length <= MAX_WORD_LENGTH && !isSecretWord(word);
  }
}

export function describeWordSample(words) {
  const lines = words.map(({ uses, word }, index) => `${index + 1}. (typed ${uses} times) ${word}`);

  return lines.length === 0 ? '' : `Most used words:\n${lines.join('\n')}\n`;
}

// Maps each number of a mark flag, such as `--swear 2,5`, to its word in the saved sample.
export function readWordMarks(flags, shownWords) {
  const markedWordsByNumber = new Map();

  for (const mark of WORD_MARKS) {
    const list = flags[mark];

    if (list === undefined) {
      continue;
    }

    const numbers = parseSampleNumbers(list, {
      flag: mark,
      item: 'word',
      sampleSize: shownWords.length,
    });

    markedWordsByNumber.set(
      mark,
      new Map(numbers.map((number) => [number, shownWords[number - 1]])),
    );
  }

  return markedWordsByNumber;
}
