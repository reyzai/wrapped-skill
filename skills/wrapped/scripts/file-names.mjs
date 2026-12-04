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

// A name that holds a token value: a known key prefix after the start or a separator, or a run of
// 20 or more letters and digits with a digit in it. A long word of letters only, such as
// `internationalization`, stays. A short prefix, such as `hf_`, needs a key-length run after it, so
// `hf_hub.py` and `npm_debug.log` stay.
const TOKEN_VALUE_PATTERN = new RegExp(
  [
    String.raw`(?:^|[._-])(?:gh[pousr]_|github_pat_|glpat-|[rs]k_(?:live|test|prod)_|sk-|xox[a-z]-|akia)`,
    String.raw`(?:^|[._-])(?:hf|npm|pypi|do[opr]_v1)_[a-z0-9]{10,}`,
    String.raw`(?<![a-z0-9])(?=[a-z0-9]*\d)[a-z0-9]{20,}`,
  ].join('|'),
  'u',
);

// More names of secret files, and names that hold an IP address or a host. The schema does not
// refuse these, so the check runs in the script only. An Org mode file ends with `.org`, so that
// label marks a host only before a dot. A label such as `io` or `dev` is a top-level domain and
// also a part of a file name, as in `socket.io.js`. So it marks a host only when the last label of
// the name is no source or config extension.
const KEY_STORE_OR_HOST_NAME_PATTERN = new RegExp(
  [
    String.raw`\.der(?:\.|$)|^(?:accesskeys|rootkey)|adminsdk|^wallet\.dat$|\.keychain|kubeconfig`,
    String.raw`(?:^|[._-])(?:keys|recovery|seed)(?:[._-]|$)`,
    String.raw`(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d])`,
    String.raw`\.(?:com|net|internal|corp|lan)(?![a-z0-9-])|\.org\.`,
    String.raw`\.(?:ai|app|co|dev|io)\.(?!(?:[^.]+\.)*(?:c|cc|cjs|cpp|cs|css|cts|go|h|hpp|html|java|js|json|jsx|kt|md|mdx|mjs|mts|php|py|rb|rs|scss|sh|sql|svelte|swift|toml|ts|tsx|vue|xml|yaml|yml)$)`,
  ].join('|'),
  'u',
);

// A name of a secret file, or a name that holds a token value, an IP address or a host.
export function isSecretName(name) {
  const lowerCaseName = name.toLowerCase();

  return (
    SECRET_FILE_NAME_PATTERN.test(lowerCaseName) ||
    KEY_STORE_OR_HOST_NAME_PATTERN.test(lowerCaseName) ||
    TOKEN_VALUE_PATTERN.test(lowerCaseName)
  );
}

// `win32.basename` cuts at a slash and at a backslash, so a path from Windows loses its folder too.
export function toFileName(path) {
  if (typeof path !== 'string') {
    return undefined;
  }

  const name = win32.basename(path);

  return FILE_NAME_PATTERN.test(name) && !isSecretName(name) ? name : undefined;
}
