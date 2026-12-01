import { BoundedCounter } from './bounded-counter.mjs';
import { COMMAND_PATTERN, hashPrompt, isPrompt, isUsableTime } from './history.mjs';
import { scrubQuote } from './scrub-quote.mjs';

// The schema holds the same cap.
export const MAX_PICKED_QUOTES = 5;

// The recent prompts make no claim of "most", so the newest few show.
const MAX_RECENT_QUOTES = 10;

// The spelling variants of a repeated prompt, such as `oki` beside `ok`, are short.
const MAX_SHORT_PROMPT_WORDS = 3;

// The pool keeps the uses of each distinct prompt. Past this bound, a new prompt evicts a prompt with
// the fewest uses, the oldest first. The sample lists at most this many repeated and short prompts.
const MAX_POOLED_PROMPTS = 100_000;

// The key folds case, Turkish letters typed as ASCII and letter runs, so one prompt can have many
// spellings, such as `ok`, `OK` and `okkk`. Past this bound, a new spelling evicts the least used one,
// so the most used spelling stays.
const MAX_SPELLINGS_PER_PROMPT = 20;

// The newest prompts stay apart from the pool. Many of them can be repeats, so the list keeps more
// than the sample shows.
export const MAX_NEWEST_PROMPTS = 1000;

export class PickError extends Error {}

function compareNewestFirst(left, right) {
  return right.time - left.time || right.sequence - left.sequence;
}

// The pool evicts a prompt typed once first, so the newest prompts keep a list of their own. The
// history comes oldest first, and Claude Code before Codex, so the list sorts each prompt by its time.
export class NewestPrompts {
  // Oldest first.
  #uses = [];
  #useByKey = new Map();

  // A key keeps its newest use. A full list takes a new key only when it is newer than the oldest
  // entry, and then drops that entry.
  add(use) {
    const kept = this.#useByKey.get(use.key);
    const isFull = kept === undefined && this.#uses.length >= MAX_NEWEST_PROMPTS;

    if (kept !== undefined && compareNewestFirst(use, kept) > 0) {
      return;
    }

    if (isFull && compareNewestFirst(use, this.#uses[0]) > 0) {
      return;
    }

    if (kept !== undefined) {
      this.#uses.splice(this.#uses.indexOf(kept), 1);
    }

    if (isFull) {
      this.#useByKey.delete(this.#uses.shift().key);
    }

    const index = this.#uses.findLastIndex((older) => compareNewestFirst(use, older) < 0) + 1;

    this.#uses.splice(index, 0, use);
    this.#useByKey.set(use.key, use);
  }

  listNewestFirst() {
    return this.#uses.toReversed();
  }
}

// The typed prompts that can become quotes. It keys each prompt as `repeatedPrompts` does, so the
// uses of a quote and the repeat count agree.
export class QuotePool {
  #usesByKey = new BoundedCounter(MAX_POOLED_PROMPTS);
  #entryByKey = new Map();
  #newestPrompts = new NewestPrompts();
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

    const use = { key, sequence: this.#sequence, text: quote, time };

    const entry = this.#entryByKey.get(key) ?? {
      lastUseBySpelling: new Map(),
      usesBySpelling: new BoundedCounter(MAX_SPELLINGS_PER_PROMPT),
    };

    entry.lastUseBySpelling.delete(entry.usesBySpelling.add(quote));
    entry.lastUseBySpelling.set(quote, use);
    entry.lastUse = use;
    this.#entryByKey.set(key, entry);
    this.#newestPrompts.add(use);
  }

  // Every repeated prompt in the pool, by uses. Then the newest prompts typed once. Then the other
  // short prompts typed once, which the agent can group with a repeated one. Each shows its most
  // used spelling and carries its key, so a pick finds it again. A tie lists the newest first.
  toSample() {
    const entries = [...this.#entryByKey]
      .map(([key, entry]) => ({ entry, key, uses: this.#usesByKey.get(key) }))
      .toSorted((left, right) => compareNewestFirst(left.entry.lastUse, right.entry.lastUse));

    const repeated = entries
      .filter(({ uses }) => uses > 1)
      .toSorted((left, right) => right.uses - left.uses);

    // A prompt that the pool evicted had the fewest uses, so it counts as typed once.
    const recent = this.#newestPrompts
      .listNewestFirst()
      .filter((use) => (this.#usesByKey.get(use.key) ?? 1) === 1)
      .slice(0, MAX_RECENT_QUOTES);

    const recentKeys = new Set(recent.map((use) => use.key));

    const short = entries.filter(
      ({ entry, key, uses }) =>
        uses === 1 &&
        !recentKeys.has(key) &&
        QuotePool.#findMostUsedSpelling(entry).split(' ').length <= MAX_SHORT_PROMPT_WORDS,
    );

    return [
      ...repeated.map(({ entry, key, uses }) => ({
        key,
        kind: 'repeated',
        text: QuotePool.#findMostUsedSpelling(entry),
        uses,
      })),
      ...recent.map(({ key, text }) => ({ key, kind: 'recent', text })),
      ...short.map(({ entry, key }) => ({
        key,
        kind: 'short',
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
  recent: 'Recent prompts:',
  repeated: 'Repeated prompts:',
  short: 'Short prompts typed once:',
};

export function describeSample(candidates) {
  const lines = [];

  for (const [index, candidate] of candidates.entries()) {
    if (candidate.kind !== candidates[index - 1]?.kind) {
      lines.push(HEADING_BY_KIND[candidate.kind]);
    }

    lines.push(
      candidate.kind === 'repeated'
        ? `${index + 1}. (typed ${candidate.uses} times) ${candidate.text}`
        : `${index + 1}. ${candidate.text}`,
    );
  }

  return lines.length === 0 ? 'No candidate quotes.\n' : `${lines.join('\n')}\n`;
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

// A recent or a short prompt was typed once.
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
  const quotes = { recent: [], repeated: [] };

  for (const number of parseQuoteNumbers(pick, 'pick', shownCandidates)) {
    const candidate =
      groupByNumber.get(number) ?? findFreshCandidate(number, shownCandidates, freshCandidates);

    if (candidate === undefined) {
      skippedNumbers.push(number);
      continue;
    }

    if (candidate.kind === 'short') {
      throw new PickError(
        `Quote ${number} is typed once. Group it with a prompt that means the same.`,
      );
    }

    if (picked.has(candidate)) {
      continue;
    }

    picked.add(candidate);

    if (candidate.kind === 'repeated') {
      quotes.repeated.push({ text: candidate.text, uses: candidate.uses });
    } else {
      quotes.recent.push(candidate.text);
    }
  }

  if (Object.values(quotes).some((kind) => kind.length > MAX_PICKED_QUOTES)) {
    throw new PickError(`Pick at most ${MAX_PICKED_QUOTES} quotes of each kind.`);
  }

  quotes.repeated.sort((left, right) => right.uses - left.uses);

  return { quotes, skippedNumbers: [...new Set(skippedNumbers)] };
}
