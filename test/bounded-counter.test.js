import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BoundedCounter } from '../skills/wrapped/scripts/bounded-counter.mjs';

test('a full counter evicts the oldest key of the lowest count and returns it', () => {
  const counter = new BoundedCounter(3);

  counter.add('ok');
  counter.add('fix');
  counter.add('run');
  counter.add('ok');

  const evictedKey = counter.add('test');

  assert.equal(evictedKey, 'fix');
  assert.deepEqual(
    [...counter.entries()],
    [
      ['ok', 2],
      ['run', 1],
      ['test', 1],
    ],
  );
});

test('a counter that is not full evicts nothing', () => {
  const counter = new BoundedCounter(2);

  const evictedKey = counter.add('ok', 3);

  assert.equal(evictedKey, undefined);
  assert.equal(counter.get('ok'), 3);
});

test('a full counter finds the lowest count again after the keys of that count move up', () => {
  const counter = new BoundedCounter(2);

  counter.add('ok');
  counter.add('fix');
  counter.add('run');
  counter.add('fix');
  counter.add('run');

  const evictedKeys = [counter.add('test'), counter.add('go')];

  assert.deepEqual(evictedKeys, ['fix', 'test']);
  assert.deepEqual(
    [...counter.entries()],
    [
      ['run', 2],
      ['go', 1],
    ],
  );
});
