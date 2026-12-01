import assert from 'node:assert/strict';
import { test } from 'node:test';

import { hasAbsolutelyRight, hasApology } from '../skills/wrapped/scripts/phrases.mjs';

// One agent reply in each language of the Reyz landing page: English, Turkish, German, French,
// Italian and Portuguese.
const SENTENCES_BY_KIND = [
  [
    '"you are absolutely right"',
    hasAbsolutelyRight,
    [
      "You're absolutely right, the test is wrong.",
      'Kesinlikle haklısınız, test yanlış.',
      'Du hast völlig recht, der Test ist falsch.',
      'Vous avez tout à fait raison, le test est faux.',
      'Hai perfettamente ragione, il test è sbagliato.',
      'Você tem toda a razão, o teste está errado.',
    ],
  ],
  [
    'an apology',
    hasApology,
    [
      'Sorry for the confusion.',
      'Karışıklık için özür dilerim.',
      'Entschuldigung für die Verwirrung.',
      'Désolé pour la confusion.',
      'Mi dispiace per la confusione.',
      'Desculpe pela confusão.',
    ],
  ],
];

for (const [kind, has, sentences] of SENTENCES_BY_KIND) {
  test(`finds ${kind} in each language of the landing page`, () => {
    for (const sentence of sentences) {
      assert.ok(has(sentence), sentence);
    }
  });
}

test('finds no apology in a longer word', () => {
  assert.equal(hasApology('üzgünlük is a word, not an apology'), false);
});

test('finds a phrase whose accent is a separate code point', () => {
  assert.ok(hasApology('özür dilerim'));
});
