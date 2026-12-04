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
    'kubeconfig-prod.yaml',
    '/home/dev/.codex/auth.json',
    '/home/dev/.gemini/oauth_creds.json',
    'aws-creds.txt',
    'AuthKey_ABC123.p8',
    'prod.env.local',
    'env.production',
    'dev.vars',
    'wp-config.php',
    'sa-key.json',
    'firebase-admin-key.json',
    'gcp_key.json',
    'a1b2c3d4e5f6g7h8i9j0k1.txt',
    'ghp_notes.txt',
    'gho_backup.md',
    'github_pat_old.txt',
    'sk-proj.txt',
    'xoxb-bot.txt',
    'AKIAIOSF.csv',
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
  const names = [
    'tokenizer.ts',
    'keyboard.tsx',
    'environment.ts',
    'monkey.ts',
    'story-player.tsx',
    'desk-lamp.tsx',
    'internationalization.ts',
    'hotkeys.ts',
    'seeder.ts',
    'recoverable.ts',
  ];

  for (const name of names) {
    assert.equal(toFileName(`src/${name}`), name);
  }
});

test('drops a file name with a key prefix, a key file name, an IP address or a host', () => {
  const names = [
    'sk_live_abc123.txt',
    'glpat-abcd.txt',
    'hf_abcdefghijklmnop.txt',
    'npm_abcdef1234.txt',
    'accessKeys.csv',
    'rootkey.csv',
    'private.der',
    'wallet.dat',
    'login.keychain-db',
    'acme-firebase-adminsdk-x1y2z.json',
    '10.0.0.5.conf',
    'db.prod.acme-internal.com.conf',
  ];

  for (const name of names) {
    assert.equal(toFileName(name), undefined, name);
  }
});

test('drops a file name that ends with a host label, or holds one before a label that is no source extension', () => {
  const names = [
    'db.internal',
    'ip-10-0-0-5.ec2.internal',
    'acme.com',
    'api.acme.io.conf',
    'staging.acme.dev.conf',
    'acme.co.uk',
  ];

  for (const name of names) {
    assert.equal(toFileName(name), undefined, name);
  }
});

test('keeps a source file with a label that is also a top-level domain', () => {
  const names = [
    'main.rs',
    'index.ts',
    'deploy.sh',
    'app.py',
    'README.md',
    'page.tsx',
    'schema.json',
    'app.config.js',
    'vite.config.ts',
    'next.config.mjs',
    'tailwind.config.ts',
    'webpack.dev.js',
    'webpack.config.dev.js',
    'docker-compose.dev.yml',
    'tsconfig.app.json',
    'Dockerfile.dev',
    'notes.org',
  ];

  for (const name of names) {
    assert.equal(toFileName(name), name);
  }
});

test('drops a file name with kubeconfig in it, or with the word keys, recovery or seed', () => {
  const names = [
    'prod.kubeconfig',
    'aws-keys.csv',
    'recovery-codes.txt',
    'wallet-seed.txt',
    'seed.txt',
  ];

  for (const name of names) {
    assert.equal(toFileName(name), undefined, name);
  }
});

test('keeps a file name with several dots', () => {
  for (const name of ['vite.config.ts', 'settings.local.json', 'user.service.spec.ts']) {
    assert.equal(toFileName(name), name);
  }
});

test('keeps a file name that only looks like a key prefix', () => {
  for (const name of [
    'socket.io.js',
    'ASIAN.md',
    'KeychainService.swift',
    'hf_hub.py',
    'npm_debug.log',
  ]) {
    assert.equal(toFileName(name), name);
  }
});
