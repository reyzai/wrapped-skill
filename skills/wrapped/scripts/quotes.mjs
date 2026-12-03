import { BoundedCounter } from './bounded-counter.mjs';
import { COMMAND_PATTERN, hashPrompt, isPrompt, isUsableTime } from './history.mjs';
import { scrubQuote } from './scrub-quote.mjs';

// The schema holds the same cap.
export const MAX_PICKED_QUOTES = 5;

// The pool keeps the uses of each distinct prompt. Past this bound, a new prompt evicts a prompt with
// the fewest uses, the oldest first. The sample lists at most this many prompts.
const MAX_POOLED_PROMPTS = 100_000;

// Claude Code shows the output of a command inline up to about 30 000 characters. It saves a longer
// output to a file and shows only a short preview. The bound keeps each page inline.
const MAX_PAGE_CHARACTERS = 25_000;

// The key folds case, Turkish letters typed as ASCII and letter runs, so one prompt can have many
// spellings, such as `ok`, `OK` and `okkk`. Past this bound, a new spelling evicts the least used one,
// so the most used spelling stays.
const MAX_SPELLINGS_PER_PROMPT = 20;

export class PickError extends Error {}

function compareNewestFirst(left, right) {
  return right.time - left.time || right.sequence - left.sequence;
}

// The typed prompts that can become quotes. It keys each prompt as `repeatedPrompts` does, so the
// uses of a quote and the repeat count agree.
export class QuotePool {
  #usesByKey = new BoundedCounter(MAX_POOLED_PROMPTS);
  #entryByKey = new Map();
  #sequence = 0;

  // A prompt with a paste or an image counts as a use, but it never becomes the quote.
  add({ hasAttachment, prompt, time }) {
    if (typeof prompt !== 'string' || prompt.trim() === '' || !isUsableTime(time)) {
      return;
    }

    if (!isPrompt(prompt)) {
      return;
    }

    const key = hashPrompt(prompt);

    this.#entryByKey.delete(this.#usesByKey.add(key));
    this.#sequence += 1;

    const quote = hasAttachment || COMMAND_PATTERN.test(prompt) ? undefined : scrubQuote(prompt);

    if (quote === undefined) {
      return;
    }

    const use = { sequence: this.#sequence, time };

    const entry = this.#entryByKey.get(key) ?? {
      lastUseBySpelling: new Map(),
      usesBySpelling: new BoundedCounter(MAX_SPELLINGS_PER_PROMPT),
    };

    entry.lastUseBySpelling.delete(entry.usesBySpelling.add(quote));
    entry.lastUseBySpelling.set(quote, use);
    entry.lastUse = use;
    this.#entryByKey.set(key, entry);
  }

  // Every repeated prompt in the pool, by uses. Then every prompt typed once, newest first. A prompt
  // that the pool evicted had the fewest uses, so the newest prompts typed once stay. Each shows its
  // most used spelling and carries its key, so a pick finds it again. A tie lists the newest first.
  toSample() {
    const entries = [...this.#entryByKey]
      .map(([key, entry]) => ({ entry, key, uses: this.#usesByKey.get(key) }))
      .toSorted((left, right) => compareNewestFirst(left.entry.lastUse, right.entry.lastUse));

    const repeated = entries
      .filter(({ uses }) => uses > 1)
      .toSorted((left, right) => right.uses - left.uses);

    const typedOnce = entries.filter(({ uses }) => uses === 1);

    return [
      ...repeated.map(({ entry, key, uses }) => ({
        key,
        kind: 'repeated',
        text: QuotePool.#findMostUsedSpelling(entry),
        uses,
      })),
      ...typedOnce.map(({ entry, key }) => ({
        key,
        kind: 'typedOnce',
        text: QuotePool.#findMostUsedSpelling(entry),
      })),
    ];
  }

  static #findMostUsedSpelling(entry) {
    const [[text]] = [...entry.usesBySpelling.entries()].toSorted(
      ([leftText, leftUses], [rightText, rightUses]) =>
        rightUses - leftUses ||
        compareNewestFirst(
          entry.lastUseBySpelling.get(leftText),
          entry.lastUseBySpelling.get(rightText),
        ),
    );

    return text;
  }
}

const HEADING_BY_KIND = {
  repeated: 'Repeated prompts:',
  typedOnce: 'Prompts typed once:',
};

const NAME_BY_KIND = {
  repeated: 'repeated prompts',
  typedOnce: 'prompts typed once',
};

function describeCandidate(candidate, number) {
  return candidate.kind === 'repeated'
    ? `${number}. (typed ${candidate.uses} times) ${candidate.text}`
    : `${number}. ${candidate.text}`;
}

// Splits the numbered candidates into pages of whole prompts. A page holds one kind only, because a
// subagent of one kind reads it. The numbers run across the pages, so a pick names a candidate of
// any page. Each page starts with the heading of its kind.
export function splitSampleIntoPages(candidates) {
  const pages = [];
  let page;

  for (const [index, candidate] of candidates.entries()) {
    const number = index + 1;
    const line = describeCandidate(candidate, number);

    if (
      page === undefined ||
      candidate.kind !== page.kind ||
      page.characters + line.length > MAX_PAGE_CHARACTERS
    ) {
      page = {
        characters: 0,
        first: number,
        kind: candidate.kind,
        lines: [HEADING_BY_KIND[candidate.kind]],
      };
      pages.push(page);
    }

    page.lines.push(line);
    page.characters += line.length + 1;
    page.last = number;
  }

  return pages.map(({ first, kind, last, lines }) => ({
    first,
    kind,
    last,
    text: `${lines.join('\n')}\n`,
  }));
}

// The agent gives each page to a subagent, and keeps only the numbers of the pages that it gave.
export function describePagePlan(pages) {
  if (pages.length === 0) {
    return 'No candidate quotes.\n';
  }

  const lines = pages.map(
    ({ first, kind, last }, index) =>
      `Page ${index + 1}: ${NAME_BY_KIND[kind]} ${first} to ${last}.`,
  );

  return `Candidate quote pages:\n${lines.join('\n')}\n`;
}

// The agent names the quotes and the words of the sample by their numbers, such as `--pick 1,4`.
export function parseSampleNumbers(list, { flag, item, sampleSize }) {
  if (!/^\d+(?:,\d+)*$/u.test(list)) {
    throw new PickError(`Name ${item}s by their numbers, such as --${flag} 1,4.`);
  }

  const numbers = list.split(',').map(Number);

  for (const [index, number] of numbers.entries()) {
    if (number < 1 || number > sampleSize) {
      throw new PickError(`The sample has no ${item} ${number}.`);
    }

    if (numbers.indexOf(number) !== index) {
      throw new PickError(`--${flag} names ${item} ${number} twice.`);
    }
  }

  return numbers;
}

function parseQuoteNumbers(list, flag, shownCandidates) {
  return parseSampleNumbers(list, { flag, item: 'quote', sampleSize: shownCandidates.length });
}

// The saved sample only maps a number to the key of a prompt. The text, the kind and the uses come
// from the new sample, so a pick finds its prompt when its most used spelling changed.
function findFreshCandidate(number, shownCandidates, freshCandidates) {
  const shownKey = shownCandidates[number - 1]?.key;

  return freshCandidates.find((fresh) => fresh.key === shownKey);
}

// A prompt typed once carries no uses.
function countUses(candidate) {
  return candidate.uses ?? 1;
}

// Each group names candidates that mean the same, such as `ok` and `oki`. The group is one repeated
// prompt: it sums the new uses and shows the spelling with the most. A new sample lists a tie
// newest first. A group number that the new sample lacks adds nothing.
function groupCandidates(groups, shownCandidates, freshCandidates) {
  const groupByNumber = new Map();
  const skippedNumbers = [];

  for (const group of groups) {
    const members = [];

    for (const number of parseQuoteNumbers(group, 'group', shownCandidates)) {
      if (groupByNumber.has(number)) {
        throw new PickError(`Quote ${number} is in two groups.`);
      }

      const candidate = findFreshCandidate(number, shownCandidates, freshCandidates);

      if (candidate === undefined) {
        skippedNumbers.push(number);
      } else {
        members.push({ candidate, number });
      }
    }

    // Two numbers of an edited sample can name one prompt. Its uses count once.
    const candidates = new Set(members.map(({ candidate }) => candidate));
    const uses = [...candidates].reduce((sum, candidate) => sum + countUses(candidate), 0);

    if (uses < 2) {
      continue;
    }

    const [{ candidate: shown }] = members.toSorted(
      (left, right) =>
        countUses(right.candidate) - countUses(left.candidate) ||
        freshCandidates.indexOf(left.candidate) - freshCandidates.indexOf(right.candidate),
    );

    const grouped = { kind: 'repeated', text: shown.text, uses };

    for (const { number } of members) {
      groupByNumber.set(number, grouped);
    }
  }

  return { groupByNumber, skippedNumbers };
}

// The agent picks by the numbers of the sample it saw. A pick uploads only when its prompt is in a
// sample read again from the history now. Thus an edited sample file uploads nothing new. A pick of
// any number of a group picks the group.
export function pickQuotes({ groups, pick }, shownCandidates, freshCandidates) {
  const { groupByNumber, skippedNumbers } = groupCandidates(
    groups,
    shownCandidates,
    freshCandidates,
  );

  const picked = new Set();
  const quotes = { frustrated: [], repeated: [] };

  for (const number of parseQuoteNumbers(pick, 'pick', shownCandidates)) {
    const candidate =
      groupByNumber.get(number) ?? findFreshCandidate(number, shownCandidates, freshCandidates);

    if (candidate === undefined) {
      skippedNumbers.push(number);
      continue;
    }

    if (picked.has(candidate)) {
      continue;
    }

    picked.add(candidate);

    if (candidate.kind === 'repeated') {
      quotes.repeated.push({ text: candidate.text, uses: candidate.uses });
    } else {
      quotes.frustrated.push(candidate.text);
    }
  }

  if (Object.values(quotes).some((kind) => kind.length > MAX_PICKED_QUOTES)) {
    throw new PickError(`Pick at most ${MAX_PICKED_QUOTES} quotes of each kind.`);
  }

  quotes.repeated.sort((left, right) => right.uses - left.uses);

  return { quotes, skippedNumbers: [...new Set(skippedNumbers)] };
}
