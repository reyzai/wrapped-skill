// The phrases that the counts look for, in each language of the Reyz landing page: English, Turkish,
// German, French, Italian and Portuguese.
//
// Each phrase is written in lower case. A Turkish phrase writes each letter that people also type
// without its mark as a class, such as `[şs]`, `[ıi]` or `[ğg]`, so `amına` and `amina` both match.

// `toLowerCase` knows no language. It turns `İ` into `i` and a combining dot, so the fold maps `İ` to
// `i` first. Turkish writes the capital of `ı` as `I`, so a caller picks the small letter of `I`.
// NFKC joins a letter and its accent into one code point, as the phrases write them.
export function foldCase(text, smallI = 'i') {
  return text.normalize('NFKC').replaceAll('İ', 'i').replaceAll('I', smallI).toLowerCase();
}

// `\b` knows only ASCII letters, so a phrase with `ü` or `ş` would match inside a word. The pattern
// bounds each phrase by any letter or digit instead. A phrase may hold its own `\p{L}*` for the
// endings of a word.
function toPhrasePattern(phrases) {
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${phrases.join('|')})(?![\\p{L}\\p{N}])`, 'u');
}

const APOSTROPHE = "['’]";

const PLEASE_PATTERN = toPhrasePattern([
  'please|pls|plz',
  'l[üu]tfen|lutfn',
  'bitte',
  `s${APOSTROPHE}il (?:vous|te) pla[iî]t|svp|stp`,
  'per favore|perfavore|per piacere',
  'por favor|pfv',
]);

const THANKS_PATTERN = toPhrasePattern([
  'thanks|thank you|thx',
  'te[şs]ekk[üu]r\\p{L}*|t[şs]k|t[şs]kler|sa[ğg] ?ol(?:un|as[ıi]n)?|saol|eyvallah|mersi',
  'danke(?:sch[öo]n)?|vielen dank',
  'merci',
  'grazie',
  'obrigad[oa]|valeu',
]);

// The Turkish swear words. The stem `sik` takes only the dotted `i`, because `sık` (often) and `sıktı`
// (it bored me) are common words. A stem must carry one of its endings, so `sikke` stays. The text
// folds `I` to `ı` for this list, so `SIK SIK` in capitals stays `sık sık`.
const TURKISH_SWEAR_WORD_PATTERN = toPhrasePattern([
  'sik|sik(?:tir|eyim|erim|iyim|im|ik|ilmi[şs]|ildi|i[şs]|ece[ğg]im|ecem|ti[ğg])\\p{L}*',
  's[ıi]kt[ıi]r\\p{L}*|has+[ıi]kt[ıi]r|siktr|sktir|sktr',
  'am[ıi]na\\p{L}*|am[ıi]n[ıi]|amk|amq|aq|amc[ıi]k\\p{L}*',
  'orospu\\p{L}*|orosbu\\p{L}*|oç|piç\\p{L}*',
  'göt|götveren|götlek|götoş|götü|götün|götünü',
  'yarra[kğg]\\p{L}*|yarram|dalyarak\\p{L}*',
  'ta[şs]a[kğg]\\p{L}*',
  'bok|boktan|boku|bokum|bokunu',
  'kahrolas[ıi]\\p{L}*|kahretsin|kahrolsun|lanet(?: olsun)?|lanet olas[ıi]',
  'pezevenk\\p{L}*|kahpe\\p{L}*|[şs]erefsiz\\p{L}*|yav[şs]ak\\p{L}*',
]);

// The English list starts from George Carlin's seven words (1972), as the appendix to FCC v.
// Pacifica Foundation (1978) lists them, with their common inflections. The other lists hold the
// common swear words of their language. A list leaves out a word that is also a common word, such
// as `con`, `mist`, `got`, `pic`, `amin` or `mk`, and a slur.
const SWEAR_WORD_PATTERN = toPhrasePattern([
  // English
  'shit(?:s|ty|e)?|piss(?:ed)?|(?:mother)?fuck(?:s|ed|er|ers|in|ing)?|fck|fking|fkn|cunts?',
  'cocksuckers?|tits?|bullshit|crap(?:py)?|damn(?:ed|it)?|dammit|goddamn(?:it)?',
  'wtf|ffs|stfu|omfg|jfc|assholes?|arsehole|bitch(?:es|y)?|bastards?',

  // German
  'schei(?:ß|ss)\\p{L}*|verdammt\\p{L}*|verfluchte?\\p{L}*|verfickt\\p{L}*|fick(?:en|t|e)?',
  'arschloch|arsch|kacke|kackscheiße|wichser|hurensohn|fotze|schlampe|drecks\\p{L}+|leck mich',

  // French
  'merd(?:e|es|ique)|putain|ptn|bordel|connard|connasse|chier|chiant\\p{L}*|encul[ée]\\p{L}*',
  'nique\\p{L}*|ntm|fdp|foutu\\p{L}*|salope|pute|tabarnak|c[âa]lisse',

  // Italian
  'cazz(?:o|i|ata|ate)|merda|vaffanculo|fanculo|minchia|stronz[oaie]|coglion[ei]|rompicoglioni',
  'puttana|troia|porc[oa] (?:dio|madonna|troia|puttana)|dio cane|figa|che palle|fottiti|fottut[oaie]',

  // Portuguese
  'porra|caralho|foda(?:-se)?|fodase|fodeu|foder|puta|bosta|cacete|buceta|arrombad[oa]',
  'desgra[çc]ad[oa]|pqp|vsf|vai tomar no cu',
]);

// The phrases that the agent writes in the language of the developer.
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

export function hasPlease(text) {
  return PLEASE_PATTERN.test(foldCase(text));
}

export function hasThanks(text) {
  return THANKS_PATTERN.test(foldCase(text));
}

export function hasSwearWord(text) {
  return (
    SWEAR_WORD_PATTERN.test(foldCase(text)) || TURKISH_SWEAR_WORD_PATTERN.test(foldCase(text, 'ı'))
  );
}

export function hasAbsolutelyRight(text) {
  return ABSOLUTELY_RIGHT_PATTERN.test(foldCase(text));
}

export function hasApology(text) {
  return APOLOGY_PATTERN.test(foldCase(text));
}
