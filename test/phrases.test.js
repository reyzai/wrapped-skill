import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  hasAbsolutelyRight,
  hasApology,
  hasPlease,
  hasSwearWord,
  hasThanks,
} from '../skills/wrapped/scripts/phrases.mjs';

// One sentence in each language of the Reyz landing page: English, Turkish, German, French,
// Italian and Portuguese.
const SENTENCES_BY_KIND = [
  [
    'please',
    hasPlease,
    [
      'fix the tests please',
      'testleri düzelt lütfen',
      'bitte die Tests reparieren',
      "corrige les tests s'il te plaît",
      'sistema i test per favore',
      'conserta os testes por favor',
    ],
  ],
  [
    'thanks',
    hasThanks,
    [
      'thanks, that works',
      'teşekkürler, çalışıyor',
      'danke, das geht',
      'merci, ça marche',
      'grazie, funziona',
      'obrigado, funciona',
    ],
  ],
  [
    'a swear word',
    hasSwearWord,
    [
      'this shit is broken',
      'siktir, yine bozuldu',
      'Scheiße, wieder kaputt',
      'putain, encore cassé',
      'cazzo, di nuovo rotto',
      'porra, quebrou de novo',
    ],
  ],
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

test('finds the Turkish swear words in each common spelling', () => {
  const prompts = [
    'anani sikeyim',
    'ananı sikeyim bu testin',
    'ANANI SİKEYİM',
    'SİKTİR GİT',
    'siktiğimin kodu yine patladı',
    'sikim gibi çalışıyor',
    'sikerim böyle işi',
    'SIKTIR',
    'sktr',
    'hassiktir',
    'amına koyayım',
    'aminakoyim',
    'AMK',
    'aq yine mi',
    'orospu çocuğu',
    'piç kod',
    'göt gibi',
    'yarrak gibi test',
    'taşak geçiyor',
    'bok gibi',
    'boktan bir hata',
    'kahretsin',
    'lanet olsun',
    'şerefsiz build',
    'pezevenk',
  ];

  for (const prompt of prompts) {
    assert.ok(hasSwearWord(prompt), prompt);
  }
});

test('finds the common swear words and short forms of each language', () => {
  const prompts = [
    'what a bitch of a bug',
    'this asshole of a test',
    'goddamn it',
    'Hurensohn',
    'Drecksding',
    'ptn ça marche pas',
    'salope',
    'porco dio',
    'che palle',
    'pqp',
    'vai tomar no cu',
  ];

  for (const prompt of prompts) {
    assert.ok(hasSwearWord(prompt), prompt);
  }
});

test('finds no swear word in a common word that looks like one', () => {
  const prompts = [
    'the fickle test of the technique',
    'a computation with a con and a mist',
    'I got the pic from the docs',
    'amin, the amine test passes',
    'run mkdir and oc login',
    'sikke koleksiyonu',
    'dosyayı götür',
    'boks maçı',
    'sık sık hata veriyor',
    'canım sıktı',
    'SIK SIK OLUYOR',
    'the merchant read the passage',
  ];

  for (const prompt of prompts) {
    assert.equal(hasSwearWord(prompt), false, prompt);
  }
});

test('finds no apology in a longer word', () => {
  assert.equal(hasApology('üzgünlük is a word, not an apology'), false);
});

test('finds a phrase whose accent is a separate code point', () => {
  assert.ok(hasPlease('testleri düzelt lütfen'));
});
