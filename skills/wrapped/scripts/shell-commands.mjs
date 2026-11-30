// The schema holds the same pattern. A command name is a known program, and for a runner a listed
// subcommand. The pattern checks the shape of those words only.
const COMMAND_WORD = '[a-z0-9][a-z0-9._-]{0,31}';

export const SHELL_COMMAND_PATTERN = new RegExp(`^${COMMAND_WORD}(?: ${COMMAND_WORD})?$`, 'u');

const ASSIGNMENT_PATTERN = /^[A-Za-z_]\w*=/u;

// A runner keeps its next word only when the word is in this fixed list. Any other word, such as a
// package script, a make target, a package or a git alias, is project text, so the runner stands
// alone. `npx`, `bunx` and `uvx` keep no word, because the next word is a package name.
const RUNNER_SUBCOMMANDS = new Map(
  Object.entries({
    brew: ['install', 'list', 'uninstall', 'update', 'upgrade'],
    bun: ['add', 'build', 'dev', 'install', 'remove', 'run', 'test', 'x'],
    bundle: ['exec', 'install'],
    cargo: [
      'add',
      'bench',
      'build',
      'check',
      'clean',
      'clippy',
      'doc',
      'fmt',
      'install',
      'new',
      'publish',
      'run',
      'test',
      'update',
    ],
    deno: ['fmt', 'lint', 'run', 'task', 'test'],
    docker: [
      'build',
      'compose',
      'exec',
      'images',
      'logs',
      'ps',
      'pull',
      'push',
      'rm',
      'run',
      'start',
      'stop',
    ],
    dotnet: ['build', 'restore', 'run', 'test'],
    gh: ['api', 'auth', 'issue', 'pr', 'release', 'repo', 'run', 'workflow'],
    git: [
      'add',
      'bisect',
      'blame',
      'branch',
      'checkout',
      'cherry-pick',
      'clean',
      'clone',
      'commit',
      'config',
      'diff',
      'fetch',
      'grep',
      'init',
      'log',
      'ls-files',
      'merge',
      'mv',
      'pull',
      'push',
      'rebase',
      'reflog',
      'remote',
      'reset',
      'restore',
      'revert',
      'rev-parse',
      'rm',
      'show',
      'stash',
      'status',
      'switch',
      'tag',
      'worktree',
    ],
    go: ['build', 'fmt', 'generate', 'get', 'install', 'mod', 'run', 'test', 'vet'],
    kubectl: ['apply', 'delete', 'describe', 'exec', 'get', 'logs', 'port-forward', 'rollout'],
    npm: [
      'audit',
      'ci',
      'exec',
      'i',
      'init',
      'install',
      'ls',
      'outdated',
      'pack',
      'publish',
      'run',
      'start',
      'test',
      'uninstall',
      'update',
      'version',
      'view',
    ],
    pip: ['freeze', 'install', 'list', 'show', 'uninstall'],
    pip3: ['freeze', 'install', 'list', 'show', 'uninstall'],
    pnpm: [
      'add',
      'build',
      'dev',
      'dlx',
      'exec',
      'format',
      'i',
      'install',
      'lint',
      'outdated',
      'publish',
      'remove',
      'run',
      'start',
      'test',
      'typecheck',
      'update',
      'why',
    ],
    terraform: ['apply', 'destroy', 'fmt', 'init', 'plan', 'validate'],
    tofu: ['apply', 'destroy', 'fmt', 'init', 'plan', 'validate'],
    turbo: ['run'],
    uv: ['add', 'lock', 'pip', 'run', 'sync', 'tool', 'venv'],
    yarn: [
      'add',
      'build',
      'dev',
      'dlx',
      'format',
      'install',
      'lint',
      'remove',
      'run',
      'start',
      'test',
      'typecheck',
      'upgrade',
      'why',
    ],
  }).map(([runner, subcommands]) => [runner, new Set(subcommands)]),
);

// A wrapper or a keyword that runs the next word as the command. After it, an option can carry a
// value, such as the user in `sudo -u deploy`, so a command with such an option drops.
const COMMAND_PREFIXES = new Set([
  '!',
  'command',
  'do',
  'elif',
  'else',
  'env',
  'exec',
  'if',
  'nice',
  'nohup',
  'sudo',
  'then',
  'time',
  'until',
  'while',
]);

// Only a well-known public program counts. Any other program drops, such as a project CLI, a
// script, a shell function, a shell keyword or a value, so no project name and no secret uploads.
const KNOWN_PROGRAMS = new Set([
  ...RUNNER_SUBCOMMANDS.keys(),
  ...`
    bash sh zsh fish dash ksh pwsh
    ls cat grep egrep rg ag fd find sed awk gawk cut tr sort uniq wc head tail less more tee xargs
    echo printf test pwd which type file stat du df free ps top htop kill pkill pgrep killall
    sleep timeout date printenv touch mkdir rmdir rm cp mv ln chmod chown tar zip unzip gzip gunzip
    zcat xz bzip2 7z rsync scp ssh ssh-keygen curl wget ping dig nslookup host nc netstat ss ip
    lsof uname hostname whoami id uptime watch diff cmp comm patch base64 md5sum sha256sum shasum
    openssl basename dirname realpath readlink mktemp seq nl column paste join fold od xxd hexdump
    strings tree man crontab systemctl journalctl launchctl open xdg-open pbcopy pbpaste clear
    read wait apt apt-get dnf yum pacman apk snap flatpak dpkg rpm
    glab make cmake just ninja gcc g++ clang rustc rustup node npx bunx uvx corepack nvm fnm volta
    tsc tsx ts-node esbuild vite vitest jest mocha playwright cypress eslint prettier oxlint oxfmt
    biome nx webpack rollup python python3 pipx poetry pytest ruff black mypy pyright flake8
    isort tox ruby gem rake rails rspec php composer java javac mvn gradle kotlin swift xcodebuild
    xcrun docker-compose podman helm k9s minikube kind ansible ansible-playbook vagrant packer
    aws gcloud gsutil az wrangler vercel netlify fly flyctl heroku firebase supabase
    psql mysql sqlite3 redis-cli mongosh pg_dump pg_restore jq yq protoc buf ffmpeg ffprobe magick
    convert identify code vim nvim nano emacs tmux screen direnv mise asdf lefthook pre-commit
    shellcheck shfmt hyperfine claude codex
  `
    .trim()
    .split(/\s+/u),
]);

// A coding agent runs these on its own to read and edit files. They say little about the work of
// the person, so they do not count. Add a new helper here.
export const HELPER_COMMANDS = new Set(
  `
    grep rg cat head tail sed awk echo printf ls find cd pwd wc sort uniq cut tr xargs which file
    stat mkdir touch cp mv rm chmod test true sleep
  `
    .trim()
    .split(/\s+/u),
);

const BLANKS = new Set([' ', '\t', '\r']);
const QUOTES = new Set(["'", '"', '`']);
const SEPARATORS = new Set([';', '&', '|', '\n', '(', ')']);

// A command substitution `$( )` inside double quotes, and a `( )` glued to a word, open a context in
// which quotes nest. Its marker is the `)` that closes it.
const CLOSING_PARENTHESIS = ')';

// Reads the delimiter word after `<<` or `<<-`. Quotes around it, or in it, do not belong to it.
function readHeredocDelimiter(script, start) {
  const match = /^-?[ \t]*('[^'\n]*'|"[^"\n]*"|[^\s;&|()<>]+)/u.exec(script.slice(start));

  if (match === null) {
    return { delimiter: '', end: start };
  }

  return { delimiter: match[1].replaceAll(/["'\\]/gu, ''), end: start + match[0].length };
}

// Gives the index after the line that ends the last heredoc body, or -1 when a body has no end.
function findHeredocEnd(script, start, delimiters) {
  let lineStart = start;

  for (const delimiter of delimiters) {
    while (true) {
      if (lineStart >= script.length || delimiter === '') {
        return -1;
      }

      const lineBreak = script.indexOf('\n', lineStart);
      const lineEnd = lineBreak === -1 ? script.length : lineBreak;
      const isLast = script.slice(lineStart, lineEnd).trim() === delimiter;

      lineStart = lineEnd + 1;

      if (isLast) {
        break;
      }
    }
  }

  return Math.min(lineStart, script.length);
}

// Splits a script into its simple commands, each as a list of raw words.
// - A quoted part stays in its word with its quote marks, so it never splits and its word never
//   passes the name pattern. The contexts stack tracks quotes inside a substitution inside quotes.
// - A heredoc body is skipped up to its delimiter line. A body with no end ends the script.
// - A command after a pipe is a filter of the first command, so it is left out.
function splitSimpleCommands(script) {
  const commands = [];
  const contexts = [];
  let heredocDelimiters = [];
  let words = [];
  let word = '';
  let isPipeTail = false;

  const endWord = () => {
    if (word !== '') {
      words.push(word);
    }

    word = '';
  };

  const endCommand = () => {
    endWord();

    if (!isPipeTail && words.length > 0) {
      commands.push(words);
    }

    words = [];
  };

  for (let index = 0; index < script.length; index += 1) {
    const character = script[index];
    const next = script[index + 1];
    const context = contexts.at(-1);
    const canStartHeredoc = context === undefined || context === CLOSING_PARENTHESIS;

    if (canStartHeredoc && character === '<' && next === '<' && script[index + 2] !== '<') {
      const { delimiter, end } = readHeredocDelimiter(script, index + 2);

      heredocDelimiters.push(delimiter);
      word += script.slice(index, end);
      index = end - 1;
      continue;
    }

    if (canStartHeredoc && character === '\n' && heredocDelimiters.length > 0) {
      const bodyEnd = findHeredocEnd(script, index + 1, heredocDelimiters);

      heredocDelimiters = [];

      if (context === undefined || bodyEnd === -1) {
        endCommand();
        isPipeTail = false;
      }

      if (bodyEnd === -1) {
        return commands;
      }

      word += context === undefined ? '' : character;
      index = bodyEnd - 1;
      continue;
    }

    if (context !== undefined) {
      word += character;

      if (context === "'") {
        if (character === "'") {
          contexts.pop();
        }

        continue;
      }

      if (character === '\\') {
        word += next ?? '';
        index += 1;
      } else if (character === context) {
        contexts.pop();
      } else if (context === CLOSING_PARENTHESIS && (QUOTES.has(character) || character === '(')) {
        contexts.push(character === '(' ? CLOSING_PARENTHESIS : character);
      } else if (context === '"' && character === '$' && next === '(') {
        word += next;
        index += 1;
        contexts.push(CLOSING_PARENTHESIS);
      }

      continue;
    }

    // A backslash before a line break joins the two lines.
    if (character === '\\') {
      word += next === '\n' ? '' : `${character}${next ?? ''}`;
      index += 1;
      continue;
    }

    if (QUOTES.has(character)) {
      contexts.push(character);
      word += character;
      continue;
    }

    if (BLANKS.has(character)) {
      endWord();
      continue;
    }

    // A comment runs to the end of its line. The line break still ends the command.
    if (character === '#' && word === '') {
      const lineEnd = script.indexOf('\n', index);

      index = lineEnd === -1 ? script.length : lineEnd - 1;
      continue;
    }

    // A `(` glued to a word opens a value, such as an array `=(a b)`, a glob `@(a|b)` or a pattern
    // `^(a|b)`, and a function definition `name()`. Only `$(`, `<(` and `>(` hold commands.
    if (character === '(' && word !== '' && !/[$<>]$/u.test(word)) {
      contexts.push(CLOSING_PARENTHESIS);
      word += character;
      continue;
    }

    // `((` opens arithmetic, which holds names and values, not commands.
    if (character === '(' && next === '(') {
      const arithmeticEnd = script.indexOf('))', index);

      index = arithmeticEnd === -1 ? script.length : arithmeticEnd + 1;
      continue;
    }

    // `2>&1`, `>&2` and `&>` are redirections, not the end of a command.
    const isRedirection = character === '&' && (/[<>]$/u.test(word) || next === '>');

    if (!SEPARATORS.has(character) || isRedirection) {
      word += character;
      continue;
    }

    // A line break right after a pipe continues the pipeline.
    const isEmptyCommand = words.length === 0 && word === '';

    endCommand();

    const isPipe = character === '|' && next !== '|';

    isPipeTail = isPipe || (isPipeTail && isEmptyCommand && character === '\n');
    index += Number((character === '|' && next === '|') || (isPipe && next === '&'));
  }

  endCommand();

  return commands;
}

function findProgramIndex(words) {
  let index = 0;

  while (ASSIGNMENT_PATTERN.test(words[index]) || COMMAND_PREFIXES.has(words[index])) {
    const isPrefix = COMMAND_PREFIXES.has(words[index]);

    index += 1;

    if (isPrefix && words[index]?.startsWith('-')) {
      return -1;
    }
  }

  return index < words.length ? index : -1;
}

// Lists the name of each command that a shell script runs. A command whose name cannot be cut
// safely gives no name.
export function listShellCommandNames(script) {
  if (typeof script !== 'string') {
    return [];
  }

  const names = [];

  for (const words of splitSimpleCommands(script)) {
    const programIndex = findProgramIndex(words);

    if (programIndex === -1) {
      continue;
    }

    const program = words[programIndex];

    // The patterns of a `case` statement end with `)`, which the split reads as the end of a
    // command. So the reading stops at `case`, and no pattern becomes a name.
    if (program === 'case') {
      break;
    }

    if (!KNOWN_PROGRAMS.has(program)) {
      continue;
    }

    const subcommand = words[programIndex + 1];
    const isKnownSubcommand = RUNNER_SUBCOMMANDS.get(program)?.has(subcommand) ?? false;

    names.push(isKnownSubcommand ? `${program} ${subcommand}` : program);
  }

  return names;
}
