import { join } from 'node:path';

import { COMMAND_PATTERN, hashPrompt, isPrompt, parseRecord, readLines } from './history.mjs';
import { scrubQuote } from './scrub-quote.mjs';

// The schema holds the same cap.
export const MAX_PICKED_QUOTES = 5;

// The agent sees at most this many candidates of each kind, so it never reads more history.
const MAX_SAMPLED_QUOTES = 10;

// The pool keeps one entry for each distinct prompt. It ignores a new prompt past this bound.
const MAX_POOLED_PROMPTS = 100_000;

// George Carlin's seven words (1972), as the appendix to FCC v. Pacifica Foundation (1978) lists
// them, with their common inflections, and a few more frustration words.
export const SWEAR_WORD_PATTERN =
  /\b(?:shit(?:s|ty)?|piss(?:ed)?|(?:mother)?fuck(?:s|ed|er|ers|in|ing)?|cunts?|cocksuckers?|tits?|bullshit|crap(?:py)?|damn(?:ed|it)?|wtf|ffs|stfu)\b/iu;

const FRUSTRATED_PUNCTUATION_PATTERN = /[!?]{2,}/u;
const MIN_SHOUTED_CAPITALS = 4;

export class PickError extends Error {}

function isFrustrated(prompt) {
  const isShouted =
    !/\p{Ll}/u.test(prompt) && (prompt.match(/\p{Lu}/gu) ?? []).length >= MIN_SHOUTED_CAPITALS;

  return (
    SWEAR_WORD_PATTERN.test(prompt) || FRUSTRATED_PUNCTUATION_PATTERN.test(prompt) || isShouted
  );
}

// Reads the Claude Code prompt history only. Counts each prompt as `repeatedPrompts` counts it. A
// prompt with no slash command and no pasted contents can also become a quote.
async function readQuotePool(claudeConfigDir) {
  const pool = new Map();
  let lineIndex = 0;

  for await (const line of readLines(join(claudeConfigDir, 'history.jsonl'))) {
    const entry = parseRecord(line);
    const prompt = entry?.display;

    lineIndex += 1;

    if (typeof prompt !== 'string' || !Number.isFinite(entry.timestamp) || !isPrompt(prompt)) {
      continue;
    }

    const key = hashPrompt(prompt);

    if (!pool.has(key) && pool.size >= MAX_POOLED_PROMPTS) {
      continue;
    }

    const pooled = pool.get(key) ?? { uses: 0 };
    const hasPaste = Object.keys(entry.pastedContents ?? {}).length > 0;
    const quote = hasPaste || COMMAND_PATTERN.test(prompt) ? undefined : scrubQuote(prompt);

    pooled.uses += 1;

    if (quote !== undefined) {
      pooled.text = quote;
      pooled.isFrustrated = isFrustrated(prompt);
      pooled.lastLineIndex = lineIndex;
    }

    pool.set(key, pooled);
  }

  return [...pool.values()].filter((pooled) => pooled.text !== undefined);
}

// The most repeated prompts first, then the newest frustrated prompts that do not repeat.
export async function readQuoteSample(claudeConfigDir) {
  const pool = await readQuotePool(claudeConfigDir);

  const repeated = pool
    .filter((pooled) => pooled.uses > 1)
    .toSorted((left, right) => right.uses - left.uses || right.lastLineIndex - left.lastLineIndex)
    .slice(0, MAX_SAMPLED_QUOTES)
    .map(({ text, uses }) => ({ kind: 'repeated', text, uses }));

  const frustrated = pool
    .filter((pooled) => pooled.isFrustrated && !repeated.some(({ text }) => text === pooled.text))
    .toSorted((left, right) => right.lastLineIndex - left.lastLineIndex)
    .slice(0, MAX_SAMPLED_QUOTES)
    .map(({ text }) => ({ kind: 'frustrated', text }));

  return [...repeated, ...frustrated];
}

export function describeSample(candidates) {
  const lines = [];

  for (const [index, candidate] of candidates.entries()) {
    if (candidate.kind !== candidates[index - 1]?.kind) {
      lines.push(candidate.kind === 'repeated' ? 'Repeated prompts:' : 'Frustrated prompts:');
    }

    lines.push(
      candidate.kind === 'repeated'
        ? `${index + 1}. (typed ${candidate.uses} times) ${candidate.text}`
        : `${index + 1}. ${candidate.text}`,
    );
  }

  return lines.length === 0 ? 'No candidate quotes.\n' : `${lines.join('\n')}\n`;
}

// The agent picks by the numbers of the sample it saw. The saved sample only maps a number to a
// text. A pick uploads only when that text is in a sample read again from the history now, and its
// kind and uses come from that new sample. Thus an edited sample file uploads nothing new.
export function pickQuotes(pick, shownCandidates, freshCandidates) {
  if (!/^\d+(?:,\d+)*$/u.test(pick)) {
    throw new PickError('Pick quotes by their numbers, such as --pick 1,4.');
  }

  const numbers = pick.split(',').map(Number);
  const picked = new Set();
  const quotes = { frustrated: [], repeated: [] };
  const skippedNumbers = [];

  for (const [index, number] of numbers.entries()) {
    if (number < 1 || number > shownCandidates.length) {
      throw new PickError(`The sample has no quote ${number}.`);
    }

    if (numbers.indexOf(number) !== index) {
      throw new PickError(`Quote ${number} is picked twice.`);
    }

    const shownText = shownCandidates[number - 1]?.text;
    const candidate = freshCandidates.find((fresh) => fresh.text === shownText);

    if (candidate === undefined || picked.has(candidate)) {
      skippedNumbers.push(number);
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

  return { quotes, skippedNumbers };
}
