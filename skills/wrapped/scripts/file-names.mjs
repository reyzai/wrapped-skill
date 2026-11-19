import { win32 } from 'node:path';

// The schema holds the same pattern. A name never starts with a dot, so every dotfile drops, such as
// `.env`, `.env.local`, `.npmrc` and `.netrc`. A `+` or a `[` may start it, as in `+page.svelte`
// and `[slug].tsx`.
export const FILE_NAME_PATTERN = /^[\w+[][\w.+[\]-]{0,99}$/u;

// A name that looks like a key, a credential or a secrets file never uploads. The test runs on the
// name in lower case.
const SECRET_FILE_NAME_PATTERNS = [
  /\.env$/u,
  /^id_(?:rsa|dsa|ecdsa|ed25519)/u,
  /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk|ovpn|gpg|asc|tfvars|tfstate)(?:\.|$)/u,
  /^_?(?:npmrc|netrc|pypirc|pgpass|htpasswd)$/u,
  /^(?:known_hosts|authorized_keys|kubeconfig)$/u,
  /secret|credential|passw(?:or)?d|private[_-]?key|api[_-]?key|service[_-]?account/u,
  /(?:^|[._-])tokens?(?:[._-]|$)/u,
];

// `win32.basename` cuts at a slash and at a backslash, so a path from Windows loses its folder too.
export function toFileName(path) {
  if (typeof path !== 'string') {
    return undefined;
  }

  const name = win32.basename(path);
  const isSecret = SECRET_FILE_NAME_PATTERNS.some((pattern) => pattern.test(name.toLowerCase()));

  return FILE_NAME_PATTERN.test(name) && !isSecret ? name : undefined;
}
