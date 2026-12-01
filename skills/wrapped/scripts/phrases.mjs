// The phrases that the agent writes, in each language of the Reyz landing page: English, Turkish,
// German, French, Italian and Portuguese. The developer never reads these replies to mark a word,
// and each phrase is a fixed meme, so a pattern finds it.
//
// Each phrase is written in lower case. A Turkish phrase writes each letter that people also type
// without its mark as a class, such as `[ıi]`, so `haklısın` and `haklisin` both match.

// `toLowerCase` knows no language. It turns `İ` into `i` and a combining dot, so the fold maps `İ` to
// `i` first. Turkish writes the capital of `ı` as `I`, so a caller picks the small letter of `I`.
// NFKC joins a letter and its accent into one code point, as the phrases write them.
export function foldCase(text, smallI = 'i') {
  return text.normalize('NFKC').replaceAll('İ', 'i').replaceAll('I', smallI).toLowerCase();
}

// `\b` knows only ASCII letters, so a phrase with `ü` or `ş` would match inside a word. The pattern
// bounds each phrase by any letter or digit instead.
function toPhrasePattern(phrases) {
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${phrases.join('|')})(?![\\p{L}\\p{N}])`, 'u');
}

const APOSTROPHE = "['’]";

const ABSOLUTELY_RIGHT_PATTERN = toPhrasePattern([
  `you(?:${APOSTROPHE}re| are) absolutely right`,
  '(?:kesinlikle|tamamen|son derece|çok) hakl[ıi]s[ıi]n(?:[ıi]z)?',
  '(?:du hast|sie haben|ihr habt) (?:v[öo]llig|absolut|vollkommen|total) recht',
  '(?:vous avez|tu as) (?:tout à fait|absolument|enti[èe]rement|compl[èe]tement) raison',
  '(?:hai|ha|avete) (?:assolutamente|perfettamente|completamente|pienamente) ragione',
  '(?:voc[êe] tem|tens|tem) (?:toda a|toda|absoluta) raz[ãa]o',
  '(?:voc[êe] est[áa]|est[áa]s?) (?:absolutamente|totalmente|completamente) cert[oa]',
]);

const APOLOGY_PATTERN = toPhrasePattern([
  'i apologi[sz]e|my apologies|sorry',
  '[öo]z[üu]r dilerim|kusura bakma(?:y[ıi]n)?|[üu]zg[üu]n[üu]m',
  'entschuldigung|entschuldige|tut mir leid',
  `d[ée]sol[ée]e?s?|je m${APOSTROPHE}excuse|mes excuses`,
  'mi dispiace|chiedo scusa|mi scuso|scusami|scusate',
  'desculpe|desculpa|pe[çc]o desculpas?|lamento',
]);

export function hasAbsolutelyRight(text) {
  return ABSOLUTELY_RIGHT_PATTERN.test(foldCase(text));
}

export function hasApology(text) {
  return APOLOGY_PATTERN.test(foldCase(text));
}
