import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { test } from 'node:test';

test('each word list stays under 128 KiB', async () => {
  for (const list of ['common-words.txt', 'stop-words.txt']) {
    const { size } = await stat(new URL(`../skills/wrapped/words/${list}`, import.meta.url));

    assert.ok(size <= 128 * 1024, `${list}: ${size} bytes`);
  }
});
