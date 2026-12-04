import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MAX_PROMPT_LENGTH,
  MAX_QUOTE_LENGTH,
  scrubQuote,
} from '../skills/wrapped/scripts/scrub-quote.mjs';

// Each fake secret joins its parts at run time, so no secret scanner flags this file.
const SECRET_SHAPES = [
  { name: 'an AWS access key id', secret: ['AKIA', 'IOSFODNN7EXAMPLE'].join('') },
  {
    name: 'a fullwidth AWS access key id',
    secret: ['ＡＫＩＡ', 'ＩＯＳＦＯＤＮＮ７ＥＸＡＭＰＬＥ'].join(''),
  },
  { name: 'an AWS key split into groups', secret: ['AKIA', ' IOSF ODNN', ' 7EXA MPLE'].join('') },
  { name: 'an AWS secret key', secret: ['wJalrXUtnFEMI', 'K7MDENGbPxRfiCYEXAMPLEKEY'].join('') },
  { name: 'a GitHub token', secret: ['ghp', '_', 'a1B2'.repeat(9)].join('') },
  {
    name: 'a GitHub token with a zero-width space',
    secret: ['gh\u200Bp', '_', 'a1B2'.repeat(9)].join(''),
  },
  { name: 'a GitHub token cut short', secret: ['ghp', '_abcdefghij'].join('') },
  { name: 'a GitHub fine-grained token', secret: ['github', '_pat_', '11AB0'.repeat(6)].join('') },
  { name: 'a GitLab token', secret: ['glpat', '-', 'a1b2c3d4e5f6g7h8i9j0'].join('') },
  { name: 'a Slack bot token', secret: ['xoxb', '-1234567890-1234567890-', 'AbCdEf'].join('') },
  { name: 'a Slack app token', secret: ['xapp', '-1-A0123456789-', '1234567890-abc'].join('') },
  {
    name: 'a Slack webhook URL',
    secret: ['https://hooks.', 'slack.com/services/', 'T0000/B0000/', 'X'.repeat(24)].join(''),
  },
  {
    name: 'a spelled Slack webhook',
    secret: ['hooks.slack', '.com services T000 B000 XXXX'].join(''),
  },
  { name: 'a Stripe secret key', secret: ['sk', '_live_', '4eC39HqLyjWDarjtT1zdp7dc'].join('') },
  { name: 'an OpenAI key', secret: ['sk', '-proj-', 'Ab1'.repeat(7)].join('') },
  { name: 'an Anthropic key', secret: ['sk', '-ant-api03-', 'Ab1_'.repeat(5)].join('') },
  { name: 'a cut Anthropic key', secret: ['sk', '-ant-api03 xyz'].join('') },
  {
    name: 'a Google API key',
    secret: ['AI', 'za', 'SyA-b1C2d3E4f5b1C2d3E4f5b1C2d3E4f5g6h'].join(''),
  },
  { name: 'an npm token', secret: ['npm', '_', 'a1b2c3'.repeat(6)].join('') },
  { name: 'a PyPI token', secret: ['pypi', '-AgEIcHlwaS5vcmc', 'abc'].join('') },
  { name: 'a SendGrid key', secret: ['SG', '.', 'a1'.repeat(11), '.', 'b2'.repeat(11)].join('') },
  { name: 'a Shopify token', secret: ['shpat', '_', '0123456789abcdef'.repeat(2)].join('') },
  { name: 'a DigitalOcean token', secret: ['dop', '_v1_', '0123456789abcdef'.repeat(2)].join('') },
  { name: 'a Twilio key', secret: ['SK', '0123456789abcdef'.repeat(2)].join('') },
  { name: 'a Hugging Face token', secret: ['hf', '_', 'abcdefghij'.repeat(3)].join('') },
  {
    name: 'a JSON Web Token',
    secret: ['ey', 'JhbGciOiJIUzI1NiJ9', '.ey', 'JzdWIiOiIxMjM0NTY3ODkwIn0', '.dozjgNr'].join(''),
  },
  { name: 'a JSON Web Token header', secret: ['ey', 'JhbGciOiJIUzI1NiJ9'].join('') },
  { name: 'a private key header', secret: ['-----BEGIN', ' RSA PRIVATE KEY-----'].join('') },
  { name: 'a password assignment', secret: ['password', '=', 'hunter2hunter2'].join('') },
  { name: 'a bearer token', secret: ['Bearer', ' ', 'abcdefghijkl'].join('') },
  { name: 'a random token with no prefix', secret: ['7Hq9', 'xZ2pL8vR4mN6'].join('') },
  { name: 'a long token of letters', secret: ['abcdefghijkl', 'mnopqrstuvwx'].join('') },
  { name: 'a hex digest', secret: ['9f86d081884c7d65', '9a2feaa0c55ad015'].join('') },
  { name: 'a hex run of letters', secret: ['deadbeef', 'cafebabe'].join('') },
  { name: 'a base64 value', secret: ['dGhpc2lzYXNl', 'Y3JldHZhbHVl'].join('') },
  { name: 'a UUID', secret: ['123e4567', '-e89b-12d3-a456-', '426614174000'].join('') },
  { name: 'a short password with digits', secret: ['Tr0ub', '4dor3x'].join('') },
  { name: 'a seven-character password with a digit', secret: ['hunt', 'er2'].join('') },
  { name: 'a credential pair', secret: ['admin', ':hunter'].join('') },
  { name: 'an ARN', secret: ['arn:aws:iam::', '123456789012:role'].join('') },
  { name: 'a spelled ARN', secret: ['arn aws iam ', '123456789012 role Admin'].join('') },
];

const PASSWORD_PROMPTS = [
  'the password is hunter two',
  'the db pass is horse',
  'pw: correct horse',
  'connect to postgres user admin pass s3cr3t host db',
  'secret is Kx9 mP2 vL',
  'my phone 555 0199 and pin 4821',
  'otp 482 913',
  'the api key is sk ant abc',
  'token= abcd',
  'das Passwort ist Geheimnis bitte',
  'şifre: Gizli değiştir',
  'mi contraseña es gato',
  'le mot de passe est chat',
  'my passphrase is long',
  'keep my credentials safe',
  'the db login is swordfish',
  'abcdefghijklmnop is the key',
  'ssn is one two three four five',
];

const MASKED_SHAPES = [
  {
    name: 'an email address',
    prompt: 'mail dev@example.com about it',
    quote: 'mail [email] about it',
  },
  { name: 'a fullwidth email address', prompt: 'mail dev＠example․com', quote: 'mail [email]' },
  {
    name: 'a URL',
    prompt: 'open https://example.com/cart?next=1 now',
    quote: 'open [url] now',
  },
  { name: 'a URL with no scheme', prompt: 'open www.example.com now', quote: 'open [url] now' },
  {
    name: 'a URL before punctuation',
    prompt: 'see https://example.com/docs.',
    quote: 'see [url].',
  },
  {
    name: 'a POSIX path',
    prompt: 'check /home/dev/shop/cart.ts again',
    quote: 'check [path] again',
  },
  {
    name: 'a path before punctuation',
    prompt: 'where is /home/dev/cart.ts?',
    quote: 'where is [path]?',
  },
  { name: 'a home path', prompt: 'see ~/notes/todo.md first', quote: 'see [path] first' },
  {
    name: 'a Windows path',
    prompt: 'read C:\\Users\\dev\\notes.txt first',
    quote: 'read [path] first',
  },
  { name: 'a fullwidth Windows path', prompt: 'open C：＼Users＼dev', quote: 'open [path]' },
  { name: 'a fullwidth slash', prompt: 'visit example․com／admin', quote: 'visit [path]' },
  { name: 'a relative path', prompt: 'fix src/cart.ts now', quote: 'fix [path] now' },
  { name: 'a file name', prompt: 'fix cart.ts now', quote: 'fix [path] now' },
  {
    name: 'a host name',
    prompt: 'ssh into db.internal.acme and restart',
    quote: 'ssh into [path] and restart',
  },
  { name: 'an IPv4 address', prompt: 'ping 192.168.1.20 again', quote: 'ping [ip] again' },
  { name: 'a long digit run', prompt: 'call 555 123 4567 today', quote: 'call [number] today' },
];

const DROPPED_PROMPTS = [
  { name: 'a prompt of several lines', prompt: 'first line\nsecond line' },
  { name: 'a prompt with code', prompt: 'set const total = items.length;' },
  { name: 'a prompt with a code call', prompt: 'call getUser(id) again' },
  { name: 'a prompt with a pasted text', prompt: '[Pasted text #1 +20 lines] fix this' },
  { name: 'a prompt with a mention', prompt: 'ask @dev about it' },
  { name: 'a prompt with a control character', prompt: 'ring the \u0007 bell' },
  { name: 'a prompt with a time', prompt: 'meet at 10:30 today' },
  { name: 'a phone number with a country code', prompt: 'call me on +44 7700 900 123 today' },
  { name: 'a card number in groups', prompt: 'card 4111-1111-1111-1111' },
  { name: 'a card number with its expiry', prompt: 'card 4111 1111 1111 1111 exp 12 27' },
  { name: 'an IBAN in groups', prompt: 'iban DE89 3704 0044 0532 0130 00' },
  { name: 'an IP address in words', prompt: '10 0 0 5 is the db' },
  { name: 'a spelled host', prompt: 'ssh into db dot internal dot acme' },
  { name: 'a spelled email address', prompt: 'mail me dev at example dot com' },
  { name: 'a host with a digit', prompt: 'deploy to prod-db-01 now' },
  { name: 'a short digit run', prompt: 'my name is Ged and I live at 12 Baker Street London' },
  { name: 'a lone digit', prompt: 'fix the 3 failing tests' },
  { name: 'a word with an inner capital', prompt: ['use xKqv', 'TzpL now'].join('') },
  { name: 'a word of more than 16 letters', prompt: ['use qwhvtzpkd', 'mrnbxlfg now'].join('') },
  { name: 'a symbol between words', prompt: 'is it 50% done' },
  { name: 'a hash sign', prompt: 'see issue #twelve' },
  { name: 'a plus sign', prompt: 'add a+b please' },
  { name: 'a tilde', prompt: 'this is so ~broken~' },
  { name: 'an asterisk', prompt: 'make it *bold*' },
  { name: 'an underscore', prompt: 'rename snake_case here' },
];

const NORMALISED_PROMPTS = [
  { name: 'a zero-width joiner', prompt: 'zero\u200Dwidth line', quote: 'zerowidth line' },
  { name: 'a bidi override', prompt: 'rtl \u202Eevil', quote: 'rtl evil' },
  { name: 'a C1 control', prompt: 'next \u0085line', quote: 'next line' },
];

// Names, places and addresses pass by design. The agent skips them.
const ACCEPTED_PROMPTS = [
  'email Ayşe Yılmaz at ACME about the invoice',
  'tell John Smith from Globex the deal is off',
  'my name is Ged and I live on Baker Street in London',
  'WHY IS THIS BROKEN 🔥🔥',
  "don't touch it again!!",
  'neden hâlâ çalışmıyor bu?!',
  'ça ne marche toujours pas... pourquoi',
  'warum geht das nicht – schon wieder',
  '«non» ho detto',
  '¿por qué otra vez?',
  'Ugh 🤦🏽 again',
  'well-known re-run',
  'Make the tests green',
  'please run the whole test suite again and tell me which of the checks still fail on this branch',
];

for (const { name, secret } of SECRET_SHAPES) {
  test(`drops a prompt that holds ${name}`, () => {
    assert.equal(scrubQuote(`use ${secret} now`), undefined);
  });
}

for (const prompt of PASSWORD_PROMPTS) {
  test(`drops a prompt with a password word: ${prompt}`, () => {
    assert.equal(scrubQuote(prompt), undefined);
  });
}

for (const { name, prompt, quote } of MASKED_SHAPES) {
  test(`masks ${name}`, () => {
    assert.equal(scrubQuote(prompt), quote);
  });
}

for (const { name, prompt } of DROPPED_PROMPTS) {
  test(`drops ${name}`, () => {
    assert.equal(scrubQuote(prompt), undefined);
  });
}

for (const { name, prompt, quote } of NORMALISED_PROMPTS) {
  test(`removes ${name}`, () => {
    assert.equal(scrubQuote(prompt), quote);
  });
}

for (const prompt of ACCEPTED_PROMPTS) {
  test(`keeps a harmless prompt as typed: ${prompt}`, () => {
    assert.equal(scrubQuote(prompt), prompt);
  });
}

test('keeps a quote of plain words up to the quote bound', () => {
  const word = 'why ';
  const longest = word.repeat(MAX_QUOTE_LENGTH / word.length).trim();

  assert.equal(scrubQuote(longest), longest);
  assert.equal(scrubQuote(`${longest} red`), undefined);
});

test('counts the masks toward the quote bound', () => {
  // Each `ab.cd` of 5 characters becomes `[path]` of 6.
  const prompt = `see ${'ab.cd '.repeat(30).trim()}`;

  assert.ok(prompt.length <= MAX_QUOTE_LENGTH);
  assert.equal(scrubQuote(prompt), undefined);
});

test('keeps a masked quote unchanged when it scrubs it again', () => {
  const quote = scrubQuote('mail dev@example.com from src/cart.ts');

  assert.equal(scrubQuote(quote), quote);
});

test('drops a prompt over the raw bound before any pattern runs', () => {
  const prompts = ['a.', 'a-', 'a+', 'www.', '1.', 'key'].map((unit) =>
    unit.repeat(Math.ceil((MAX_PROMPT_LENGTH + 1) / unit.length) * 40),
  );

  const started = performance.now();
  const quotes = prompts.map((prompt) => scrubQuote(prompt));
  const elapsedMs = performance.now() - started;

  assert.deepEqual(
    quotes,
    prompts.map(() => undefined),
  );
  assert.ok(elapsedMs < 100, `${elapsedMs} ms`);
});

test('scrubs a prompt just under the raw bound in time', () => {
  const started = performance.now();

  for (const unit of ['a.', 'a-', 'a+', 'www.', '1.']) {
    scrubQuote(unit.repeat(Math.floor(MAX_PROMPT_LENGTH / unit.length)));
  }

  const elapsedMs = performance.now() - started;

  assert.ok(elapsedMs < 200, `${elapsedMs} ms`);
});

test('the scrub drops a password word in each language of the landing page', () => {
  const prompts = [
    'my password is hunter',
    'şifrem hunter',
    'parolam hunter',
    'mein Kennwort ist hunter',
    'mon mdp est hunter',
    'la mia chiave è hunter',
    'minha senha é hunter',
    'mi clave es hunter',
  ];

  for (const prompt of prompts) {
    assert.equal(scrubQuote(prompt), undefined, prompt);
  }
});
