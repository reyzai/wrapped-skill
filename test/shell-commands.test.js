import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  listShellCommandNames,
  SHELL_COMMAND_PATTERN,
} from '../skills/wrapped/scripts/shell-commands.mjs';

function assertNames(cases) {
  for (const [script, names] of cases) {
    assert.deepEqual(listShellCommandNames(script), names, script);
  }
}

test('names a command by its program, and a known runner by its subcommand too', () => {
  assertNames([
    ['ls -la', ['ls']],
    ['python3 -m pytest tests/unit', ['python3']],
    ['pnpm test', ['pnpm test']],
    ['pnpm test -- --watch=false src/cart.test.ts', ['pnpm test']],
    ['git push origin main', ['git push']],
    ['git push --force-with-lease', ['git push']],
    ['npm run build', ['npm run']],
    ['docker compose up -d', ['docker compose']],
    ['cargo clippy --all-targets -- -D warnings', ['cargo clippy']],
    ['gh pr create --title "fix: cart total" --body "Refs: SHOP-12"', ['gh pr']],
  ]);
});

test('keeps the runner alone when its next word is no known subcommand', () => {
  assertNames([
    ['pnpm deploy-acme', ['pnpm']],
    ['pnpm --filter @acme/web test', ['pnpm']],
    ['git -C /home/dev/acme status', ['git']],
    ['make client-acme', ['make']],
    ['npx create-acme-app my-app', ['npx']],
    ['pnpm dlx create-acme-app', ['pnpm dlx']],
    ['bunx acme-cli', ['bunx']],
  ]);
});

test('skips each environment value and each wrapper with no option', () => {
  assertNames([
    ['FOO=bar pnpm test', ['pnpm test']],
    ['FOO="a b c" pnpm test', ['pnpm test']],
    ['NODE_ENV=production DEBUG=app:* node server.js', ['node']],
    ['API_KEY=sk-live-123 curl https://api.acme.dev/v1', ['curl']],
    ['env NODE_ENV=test node --test', ['node']],
    ['sudo apt install ripgrep', ['apt']],
    ['time pnpm test', ['pnpm test']],
    ['nohup npm run dev > dev.log 2>&1 &', ['npm run']],
    ['timeout 30 pnpm test', ['timeout']],
  ]);
});

test('drops a command whose wrapper takes an option, since the option can hold a value', () => {
  assertNames([
    ['sudo -u deploy pnpm test', []],
    ['env -i PATH=/bin node x.js', []],
    ['nice -n 10 make', []],
    ['command -v pnpm', []],
  ]);
});

test('drops each program outside the fixed list of known programs', () => {
  assertNames([
    ['acme-cli sync', []],
    ['deploy-acme.sh --prod', []],
    ['deploy_acme() { echo hi; }; deploy_acme', []],
    ['sudo acme-admin', []],
    ['env PATH=/x acme-z', []],
    ['for f (acme-billing customerx) echo $f', ['echo']],
    ['192.168.1.20', []],
    ['sk-ant-api03-abcdef', []],
    ['python3.12 -V', []],
  ]);
});

test('drops a program that is a path, a URL or holds a sign outside the name shape', () => {
  assertNames([
    ['/usr/bin/env node x.js', []],
    ['./scripts/run.sh --fast', []],
    ['~/bin/acme-sync', []],
    [String.raw`C:\tools\acme.exe run`, []],
    ['https://acme.dev/install.sh', []],
    ['acme:deploy now', []],
    ['Acme deploy', []],
    ['$EDITOR notes.md', []],
    ['"pnpm" test', []],
    ['[ -f .env ]', []],
    ['a'.repeat(33), []],
    ['', []],
    [undefined, []],
  ]);
});

test('names each command of a list, and skips a builtin that only sets up the shell', () => {
  assertNames([
    ['cd packages/ui && pnpm test', ['pnpm test']],
    ['cd /home/dev/shop && git status && git diff --stat', ['git status', 'git diff']],
    ['pnpm lint || echo failed', ['pnpm lint', 'echo']],
    ['make build; make test', ['make', 'make']],
    ['git stash && git pull --rebase && git stash pop', ['git stash', 'git pull', 'git stash']],
    ['export NODE_ENV=test && pnpm test', ['pnpm test']],
    ['source .venv/bin/activate && pytest -q', ['pytest']],
    ['npm run dev &\nsleep 2', ['npm run', 'sleep']],
    ['pnpm \\\n  test', ['pnpm test']],
  ]);
});

test('names only the first command of a pipeline', () => {
  assertNames([
    ['git log |\n  head -20', ['git log']],
    ['git log --oneline | head -20', ['git log']],
    ['pnpm test 2>&1 | tail -50', ['pnpm test']],
    ['curl -fsSL https://acme.dev/install.sh | sh', ['curl']],
    ['cat package.json | jq .scripts && pnpm build', ['cat', 'pnpm build']],
    ['ls &> /dev/null', ['ls']],
    ['echo done >&2', ['echo']],
  ]);
});

test('names the commands of a subshell, and none of a quoted text', () => {
  assertNames([
    ['(cd web && npm ci)', ['npm ci']],
    ['echo $(git rev-parse HEAD)', ['echo', 'git rev-parse']],
    ['echo "$(git rev-parse HEAD)"', ['echo']],
    [
      'curl -H "Authorization: Bearer $(python3 -c "import acme;print(acme.key)")" https://acme.dev',
      ['curl'],
    ],
    ['echo "size $(python3 -c "d=open(\'a\').read(8);print(d)") done"; ls', ['echo', 'ls']],
    ['git commit -m "fix; acme launch && internal-tool go"', ['git commit']],
    ["git commit -m 'it is done; acme\nsecret-tool run'", ['git commit']],
    ['echo `whoami; acme`', ['echo']],
    ['(( count > 3 )) && echo many', ['echo']],
    ['echo $(( total + 1 ))', ['echo']],
  ]);
});

test('names no value in parentheses after a word', () => {
  assertNames([
    ['pkgs=(web api acme-internal)', []],
    ['args+=(acme) && pnpm test', ['pnpm test']],
    ['declare -a names=(alice bob)', []],
    ['ls src/*.@(ts|tsx)', ['ls']],
    ['rm -- !(acme|keep)', ['rm']],
    ['[[ $branch =~ ^(main|acme-release)$ ]] && git push', ['git push']],
    ['greet() { echo hi; }; greet', []],
    ['diff <(ls a) >(cat)', ['diff', 'ls', 'cat']],
  ]);
});

test('names no word of a heredoc body or a comment', () => {
  assertNames([
    [
      "cat > notes.md <<'EOF'\nacme launch plan\nsecret-tool run\nEOF\npnpm test",
      ['cat', 'pnpm test'],
    ],
    [
      'cat <<-END > a.txt; git add a.txt\n\tacme; tool\n\tEND\ngit push',
      ['cat', 'git add', 'git push'],
    ],
    ["cat > notes.md <<'EOF'\nacme launch plan; secret-tool run", ['cat']],
    [
      'git commit -m "$(cat <<\'EOF\'\nfix: don\'t drop the "acme" cart (launch\nEOF\n)" && git push',
      ['git commit', 'git push'],
    ],
    ['git commit -m "$(cat <<\'EOF\'\nfeat: add cart\n\nacme body; tool\nEOF\n)"', ['git commit']],
    ['# deploy acme; now\npnpm test', ['pnpm test']],
    ['pnpm test # acme; internal-tool', ['pnpm test']],
  ]);
});

test('reads the commands of a shell keyword, and stops at a case statement', () => {
  assertNames([
    ['for f in *.ts; do npx prettier --write "$f"; done', ['npx']],
    ['if [ -f .env ]; then pnpm dev; fi', ['pnpm dev']],
    ['while true; do curl localhost:3000; sleep 1; done', ['curl', 'sleep']],
    ['for f in *.log; do grep -c error $f; end', ['grep']],
    ['for n in 1 2; do pnpm test || break; done', ['pnpm test']],
    ['if ! grep -q acme notes.md; then exit 1; fi', ['grep']],
    ['pnpm build; case "$1" in start) pnpm dev ;; acme) deploy ;; esac', ['pnpm build']],
  ]);
});

test('gives only names that the schema pattern accepts', () => {
  const names = listShellCommandNames('pnpm test; git push; python3 -V; k9s');

  assert.deepEqual(names, ['pnpm test', 'git push', 'python3', 'k9s']);

  for (const name of names) {
    assert.match(name, SHELL_COMMAND_PATTERN);
  }
});
