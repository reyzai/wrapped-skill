import { collapseWhitespace, COMMAND_PATTERN } from './history.mjs';

// The schema holds the same pattern. A quote never holds an `@`, a slash, a backslash or
// their fullwidth forms, so an unmasked email, URL or path cannot pass. The schema pattern also
// refuses the C0 controls, which `isControlCharacter` refuses here.
export const QUOTE_PATTERN = /^[^\u0080-\u009f\p{Cf}@/\\＠／＼：]+$/u;

// The scrub drops a longer prompt before any pattern runs. Three masks take quadratic time, and
// they take seconds on a prompt of 20 000 characters.
export const MAX_PROMPT_LENGTH = 1000;

// The agent reads every candidate, so a candidate must leave no room for a secret. A quote holds at
// most this many characters after the masks. The schema allows longer quotes from older versions.
export const MAX_QUOTE_LENGTH = 200;

// A plain word holds at most this many letters. A longer word can be a key of letters only.
const MAX_PLAIN_WORD_LENGTH = 16;

// Spaces, common punctuation and emoji sit between the plain words of a quote. A code character,
// such as `;` or `=`, is no separator, and the code check drops it before this step.
const WORD_SEPARATOR_PATTERN =
  /[\s.,!?¡¿:'"‘’“”«»()\-\u2013\u2014\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F]+/u;

const PLAIN_WORD_PATTERN = /^\p{L}[\p{L}\p{M}]*$/u;

const LAST_C0_CONTROL = 0x1f;
const DELETE = 0x7f;

// NFKC turns fullwidth and look-alike forms into plain ones. Format characters, such as zero-width
// spaces and bidi overrides, and C1 controls can hide a key from every rule, so they go.
const HIDDEN_CHARACTER_PATTERN = /[\p{Cf}\u0080-\u009f]/gu;

const LINE_BREAK_PATTERN = /[\r\n\u2028\u2029]/u;
const PASTE_MARKER_PATTERN = /\[(?:Pasted text|Image)\b/iu;

// The key prefixes come from the gitleaks rule set at commit 5f6ec56. `THIRD_PARTY_NOTICES` in the
// skill folder holds its licence. gitleaks also fixes the length after each prefix. The scrub drops
// a prompt on the prefix alone, so a cut key drops too.
const GITLEAKS_KEY_PATTERNS = [
  /\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]/u,
  /\bgh[pousr]_/u,
  /\bgithub_pat_/u,
  /\bglpat-/u,
  /\bxox[abeoprs]-/u,
  /\bxapp-/iu,
  /hooks\.slack\.com/u,
  /\b[rs]k_(?:test|live|prod)_/u,
  /\bsk-/u,
  /\bAIza/u,
  /\bnpm_/iu,
  /\bpypi-/u,
  /\bSG\./u,
  /\bshp(?:at|ca|pa|ss)_/u,
  /\bdo[opr]_v1_/u,
  /\bSK[\da-fA-F]{32}/u,
  /\bhf_/u,
  /\beyJ[\w-]{6,}/u,
];

// A prompt that matches one of these is not safe to quote, even with masks.
const UNSAFE_PROMPT_PATTERNS = [
  // A password word, in any form, with or without a value after it. The words cover each language of
  // the Reyz landing page, and Spanish. A word for a key, such as `chiave`, drops too.
  /(?<![\p{L}\p{N}])(?:pass(?:word|wd|phrase)?(?:s|es|ed|ing)?|pw[ds]?|secrets?|tokens?|api[\s_-]?keys?|otps?|pins?|credentials?|creds|keys?|logins?|ssn|passw[oö]rt(?:e|er)?|kennw[oö]rt\p{L}*|zugangsdaten|geheimnis\p{L}*|mdp|mots? de passe|identifiants?|cl[ée]s?|clefs?|parola\p{L}*|credenziali|chiav[ei]|segret[oi]|senhas?|palavras?[\s-]passe|credenciais|chaves?|segredos?|şifre\p{L}*|sifre\p{L}*|anahtar\p{L}*|gizli|contraseñas?|claves?)(?![\p{L}\p{N}])/iu,
  // The key words of the gitleaks `generic-api-key` rule, with a value after them.
  /(?:access|auth|api|credential|creds|key|passw(?:or)?d|pwd|secret|token)[\w.-]{0,20}\s*(?:=|:|=>)\s*\S{4,}/iu,
  /\bbearer\s+\S{8,}/iu,
  /-----BEGIN/u,
  // A credential pair such as `admin:hunter2`, an ARN or a time.
  /[\p{L}\p{N}_.-]+:[\p{L}\p{N}_.-]+/u,
  /(?<![\p{L}\p{N}])arn(?![\p{L}\p{N}])/iu,
  /webhook|hooks\W*slack/iu,
  // A host or an email address in words, such as `db dot internal`.
  /[\p{L}\p{N}]\s+dot\s+[\p{L}\p{N}]/iu,
  // An IP address in words, such as `10 0 0 5`.
  /(?<![\p{N}.])\d{1,3}(?:[\s,]+\d{1,3}){3}(?!\p{N})/u,
];

// Four or more short groups of capitals and digits in a row, such as `AKIA IOSF ODNN 7EXA`.
const KEY_GROUPS_PATTERN = /(?:\b[A-Z\d]{3,8}[\s-]+){3,}[A-Z\d]{3,8}\b/gu;

// The masks run in this order. A URL holds a path and a host, and an email holds a host. A URL or a
// path ends before the punctuation that closes its sentence.
const QUOTE_MASKS = [
  [/\b[a-z][a-z\d+.-]*:\/\/\S*[^\s.,!?;:]|\bwww\.\S*[^\s.,!?;:]/giu, '[url]'],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu, '[email]'],
  [/\b\d{1,3}(?:\.\d{1,3}){3}\b|\b(?:[\da-f]{1,4}:){2,7}[\da-f]{1,4}\b/giu, '[ip]'],
  [/[^\s"'`()[\]{}<>]*[/\\](?:[^\s"'`()[\]{}<>]*[^\s"'`()[\]{}<>.,!?;:])?/gu, '[path]'],
  [/\b[\w-]{2,}(?:\.[\w-]+)*\.[a-z][\w-]*\b/giu, '[path]'],
  [/\d(?:[\s.-]?\d){6,}/gu, '[number]'],
];

// A mask with a letter, a digit or a sign beside it keeps part of what it hides, as in `DE[number]`.
const MASK_PATTERN = /\[(?:url|email|ip|path|number)\]/gu;
const TOUCHED_MASK_PATTERN = /[\p{L}\p{N}+#]\[(?:url|email|ip|path|number)\]|\]\p{L}|\]\p{N}/u;

const CODE_PATTERN = /[`{}<>;=$|]|\w\(|::|=>|&&/u;

const TOKEN_PATTERN = /[\p{L}\p{N}_+=-]+/gu;
const MIN_MIXED_TOKEN_LENGTH = 6;
const MIN_SYMBOL_TOKEN_LENGTH = 16;
const MIN_ANY_TOKEN_LENGTH = 20;
const HEX_RUN_PATTERN = /[\da-f]{16,}/iu;

// A name that the script uploads as typed, such as a command or a file name, must not hold a key.
function hasKeyShape(text) {
  return GITLEAKS_KEY_PATTERNS.some((pattern) => pattern.test(text)) || HEX_RUN_PATTERN.test(text);
}

// A stray slash before a key, as in `/ghp_…`, gives no name.
export function toSlashCommandName(text) {
  const name = COMMAND_PATTERN.exec(text)?.[1];

  if (name === undefined || hasKeyShape(name)) {
    return undefined;
  }

  return name;
}

// The schema refuses these characters in the owner name and in a quote.
export function isControlCharacter(character) {
  const codePoint = character.codePointAt(0);

  return codePoint <= LAST_C0_CONTROL || codePoint === DELETE;
}

// A token that mixes letters and digits looks like a password. A long token, or one with a symbol
// or an inner capital, looks like a key or an identifier.
function isKeyLike(token) {
  const isMixed = /\p{L}/u.test(token) && /\p{N}/u.test(token);

  return (
    token.length >= MIN_ANY_TOKEN_LENGTH ||
    (isMixed && token.length >= MIN_MIXED_TOKEN_LENGTH) ||
    (token.length >= MIN_SYMBOL_TOKEN_LENGTH && /[_+=]|.\p{Lu}/u.test(token))
  );
}

function isUnsafe(prompt) {
  const hasKeyGroups = (prompt.match(KEY_GROUPS_PATTERN) ?? []).some((groups) =>
    /\d/u.test(groups),
  );

  return (
    hasKeyGroups ||
    LINE_BREAK_PATTERN.test(prompt) ||
    PASTE_MARKER_PATTERN.test(prompt) ||
    GITLEAKS_KEY_PATTERNS.some((pattern) => pattern.test(prompt)) ||
    UNSAFE_PROMPT_PATTERNS.some((pattern) => pattern.test(prompt))
  );
}

// A plain word holds letters only. Its capital is the first letter, or every letter is a capital,
// as in `Fix` or `WHY`. A word such as `xKq` mixes cases like a key, so it is not plain.
function isPlainWord(word) {
  const letters = [...word];
  const tail = letters.slice(1).join('');

  return (
    letters.length <= MAX_PLAIN_WORD_LENGTH &&
    PLAIN_WORD_PATTERN.test(word) &&
    (word === word.toUpperCase() || tail === tail.toLowerCase())
  );
}

// The allowlist step. A quote holds only plain words, the masks, spaces, common punctuation and
// emoji. A digit, a symbol, a long word or a word with mixed cases drops it. Thus a key, a token or
// a random password does not reach the agent that reads the candidates.
function isPlainQuote(quote) {
  return (
    [...quote].length <= MAX_QUOTE_LENGTH &&
    quote
      .replaceAll(MASK_PATTERN, ' ')
      .split(WORD_SEPARATOR_PATTERN)
      .filter((word) => word !== '')
      .every(isPlainWord)
  );
}

function isSafeQuote(quote) {
  const unmasked = quote.replaceAll(MASK_PATTERN, '');
  const hasDigitBesideMask = unmasked !== quote && /\p{N}/u.test(unmasked);

  return (
    QUOTE_PATTERN.test(quote) &&
    ![...quote].some(isControlCharacter) &&
    !CODE_PATTERN.test(quote) &&
    !HEX_RUN_PATTERN.test(quote) &&
    !TOUCHED_MASK_PATTERN.test(quote) &&
    !hasDigitBesideMask &&
    !(quote.match(TOKEN_PATTERN) ?? []).some(isKeyLike) &&
    isPlainQuote(quote)
  );
}

// A top word holds letters and marks only, so no key prefix, mask or mixed token fits it. A long
// word is no key, so only a password word or a hex run drops it.
export function isSecretWord(word) {
  return isUnsafe(word) || HEX_RUN_PATTERN.test(word);
}

// Masks emails, URLs, IP addresses, paths and long digit runs. Gives no quote for a prompt that
// holds a secret, a password word, code or a paste, or that is not safe after the masks. When in
// doubt, the scrub drops the prompt.
export function scrubQuote(prompt) {
  if (prompt.length > MAX_PROMPT_LENGTH) {
    return undefined;
  }

  const normalized = prompt.normalize('NFKC').replaceAll(HIDDEN_CHARACTER_PATTERN, '');

  if (isUnsafe(normalized)) {
    return undefined;
  }

  const quote = QUOTE_MASKS.reduce(
    (text, [pattern, mask]) => text.replaceAll(pattern, mask),
    collapseWhitespace(normalized),
  );

  // `isPlainQuote` counts the code points of the masked quote, because a mask can be longer than the
  // text it hides. The bound is below the schema cap, so each quote fits the schema.
  return isSafeQuote(quote) ? quote : undefined;
}
