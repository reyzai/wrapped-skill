import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { test } from 'node:test';

import { TURKISH_MARKER_WORDS } from '../skills/wrapped/scripts/top-words.mjs';

async function readWords(list) {
  const text = await readFile(new URL(`../skills/wrapped/words/${list}`, import.meta.url), 'utf8');

  return new Set(text.split('\n').map((line) => line.trim()));
}

test('each word list stays under 512 KiB', async () => {
  for (const list of [
    'common-words.txt',
    'stop-words.txt',
    'common-words-tr.txt',
    'stop-words-tr.txt',
  ]) {
    const { size } = await stat(new URL(`../skills/wrapped/words/${list}`, import.meta.url));

    assert.ok(size <= 512 * 1024, `${list}: ${size} bytes`);
  }
});

test('each Turkish marker word is a Turkish stop word that no English list holds', async () => {
  const turkishStopWords = await readWords('stop-words-tr.txt');
  const englishCommonWords = await readWords('common-words.txt');
  const englishStopWords = await readWords('stop-words.txt');

  for (const word of TURKISH_MARKER_WORDS) {
    assert.ok(turkishStopWords.has(word), word);
    assert.ok(!englishCommonWords.has(word), word);
    assert.ok(!englishStopWords.has(word), word);
  }
});
