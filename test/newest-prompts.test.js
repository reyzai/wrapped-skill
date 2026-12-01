import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MAX_NEWEST_PROMPTS, NewestPrompts } from '../skills/wrapped/scripts/quotes.mjs';

function toUse(key, time, sequence = time) {
  return { key, sequence, text: key, time };
}

function listKeysAndTimes(newestPrompts) {
  return newestPrompts.listNewestFirst().map(({ key, time }) => [key, time]);
}

test('keeps the newest use of a prompt that comes again out of order', () => {
  const newestPrompts = new NewestPrompts();

  newestPrompts.add(toUse('why is it red', 300));
  newestPrompts.add(toUse('run the tests', 200));
  newestPrompts.add(toUse('why is it red', 100, 400));

  assert.deepEqual(listKeysAndTimes(newestPrompts), [
    ['why is it red', 300],
    ['run the tests', 200],
  ]);
});

test('a full list refuses a prompt older than its oldest entry', () => {
  const newestPrompts = new NewestPrompts();

  for (let index = 1; index <= MAX_NEWEST_PROMPTS; index += 1) {
    newestPrompts.add(toUse(`prompt ${index}`, 1000 + index));
  }

  newestPrompts.add(toUse('an old prompt', 1, 5000));

  const kept = listKeysAndTimes(newestPrompts);

  assert.equal(kept.length, MAX_NEWEST_PROMPTS);
  assert.deepEqual(kept.at(-1), ['prompt 1', 1001]);
});

test('a full list drops its oldest entry for a newer prompt', () => {
  const newestPrompts = new NewestPrompts();

  for (let index = 1; index <= MAX_NEWEST_PROMPTS; index += 1) {
    newestPrompts.add(toUse(`prompt ${index}`, 1000 + index));
  }

  newestPrompts.add(toUse('a new prompt', 9000));

  const kept = listKeysAndTimes(newestPrompts);

  assert.equal(kept.length, MAX_NEWEST_PROMPTS);
  assert.deepEqual(kept[0], ['a new prompt', 9000]);
  assert.deepEqual(kept.at(-1), ['prompt 2', 1002]);
});
