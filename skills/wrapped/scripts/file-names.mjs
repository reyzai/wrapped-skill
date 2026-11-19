import { win32 } from 'node:path';

// The schema holds the same pattern. A name never starts with a dot, so every dotfile drops, such as
// `.env`, `.env.local`, `.npmrc` and `.netrc`. A `+` or a `[` may start it, as in `+page.svelte`
// and `[slug].tsx`.
export const FILE_NAME_PATTERN = /^[\w+[][\w.+[\]-]{0,99}$/u;

// A name of a key, a credential or a secrets file. The test runs on the name in lower case. The
// schema refuses the same names in any case: it writes each letter as a class such as `[eE]`, so
// the pattern holds no letter inside a class.
export const SECRET_FILE_NAME_PATTERN = new RegExp(
  [
    String.raw`\.(?:pem|key|p8|p12|pfx|jks|keystore|kdbx|ppk|ovpn|gpg|asc|tfvars|tfstate|vars)(?:\.|$)`,
    String.raw`^id_(?:rsa|dsa|ecdsa|ed25519)`,
    String.raw`secret|credential|creds|passw(?:or)?d|private[_-]?key|api[_-]?key|service[_-]?account`,
    String.raw`\.env$|\.env\.|^env\.`,
    String.raw`(?:^|[._-])tokens?(?:[._-]|$)`,
    String.raw`^(?:auth|oauth_creds)\.json$|[_-]key\.json$|^wp-config\.php$|^kubeconfig`,
    String.raw`^_?(?:npmrc|netrc|pypirc|pgpass|htpasswd)$|^(?:known_hosts|authorized_keys)$`,
  ].join('|'),
  'u',
);

// A name that holds a token value: a known key prefix, or a run of 20 or more letters and digits
// with a digit in it. A long word of letters only, such as `internationalization`, stays.
const TOKEN_VALUE_PATTERN =
  /(?:^|[._-])(?:gh[pousr]_|github_pat_|sk-|xox[a-z]-|akia)|(?<![a-z0-9])(?=[a-z0-9]*\d)[a-z0-9]{20,}/u;

// `win32.basename` cuts at a slash and at a backslash, so a path from Windows loses its folder too.
export function toFileName(path) {
  if (typeof path !== 'string') {
    return undefined;
  }

  const name = win32.basename(path);
  const lowerCaseName = name.toLowerCase();
  const isSecret =
    SECRET_FILE_NAME_PATTERN.test(lowerCaseName) || TOKEN_VALUE_PATTERN.test(lowerCaseName);

  return FILE_NAME_PATTERN.test(name) && !isSecret ? name : undefined;
}
