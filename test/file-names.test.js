import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FILE_NAME_PATTERN, toFileName } from '../skills/wrapped/scripts/file-names.mjs';

test('keeps the file name of a POSIX or a Windows path, with no folder', () => {
  const cases = [
    ['/home/dev/shop/src/cart.ts', 'cart.ts'],
    [String.raw`C:\Users\dev\shop\Button.tsx`, 'Button.tsx'],
    ['src/routes/[slug].tsx', '[slug].tsx'],
    ['src/routes/+page.svelte', '+page.svelte'],
    ['shop/__init__.py', '__init__.py'],
    ['README.md', 'README.md'],
    ['Dockerfile', 'Dockerfile'],
  ];

  for (const [path, name] of cases) {
    assert.equal(toFileName(path), name, path);
    assert.match(name, FILE_NAME_PATTERN);
  }
});

test('drops a file name that looks like a secret file', () => {
  const paths = [
    '/home/dev/shop/.env',
    '/home/dev/shop/.env.local',
    'deploy/production.env',
    'deploy/server.pem',
    'tls/server.key',
    'certs/client.p12',
    'certs/store.jks',
    '/home/dev/.ssh/id_rsa',
    '/home/dev/.ssh/id_ed25519.pub',
    'aws-credentials.json',
    'credentials',
    'client_secret.json',
    'secrets.yaml',
    'Secrets.YAML',
    'passwords.txt',
    'token.json',
    'access-token.txt',
    'api-key.txt',
    'service-account.json',
    'private_key.txt',
    'terraform.tfvars',
    'terraform.tfstate.backup',
    'vault.kdbx',
    '/home/dev/.npmrc',
    '/home/dev/.netrc',
    String.raw`C:\Users\dev\_netrc`,
    'htpasswd',
    'known_hosts',
    'kubeconfig',
  ];

  for (const path of paths) {
    assert.equal(toFileName(path), undefined, path);
  }
});

test('drops a dotfile, a name with a space and a name over the length cap', () => {
  const paths = [
    '/home/dev/shop/.gitignore',
    'notes/acme launch plan.md',
    `src/${'a'.repeat(101)}`,
    '',
    undefined,
  ];

  for (const path of paths) {
    assert.equal(toFileName(path), undefined, path);
  }
});

test('keeps a name that only holds a secret word inside another word', () => {
  for (const name of ['tokenizer.ts', 'keyboard.tsx', 'environment.ts', 'monkey.ts']) {
    assert.equal(toFileName(`src/${name}`), name);
  }
});
