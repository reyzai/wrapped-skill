import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { FIXTURES, runScript, SCRIPT, validateProfile } from './harness.js';

const HISTORY = `${FIXTURES}history/`;

// Stands in for the Wrapped site. Each answer is the next status in `statuses`.
async function startSite(context, statuses) {
  const requests = [];

  const server = createServer(async (request, response) => {
    let body = '';

    for await (const chunk of request) {
      body += chunk;
    }

    requests.push({
      authorization: request.headers.authorization,
      body: JSON.parse(body),
      method: request.method,
      url: request.url,
    });

    const status = statuses.shift();

    if (status === 201) {
      response.writeHead(201, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({ slug: `slug-${requests.length}`, uploadToken: 'secret-token' }),
      );
    } else {
      response.writeHead(status).end();
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.after(() => server.close());

  return { origin: `http://127.0.0.1:${server.address().port}`, requests };
}

async function createMachine(context, gitConfig = '[user]\n\tname = Ada Lovelace\n') {
  const home = await mkdtemp(join(tmpdir(), 'wrapped-upload-'));
  const gitConfigPath = join(home, '.gitconfig');

  await writeFile(gitConfigPath, gitConfig);
  context.after(() => rm(home, { force: true, recursive: true }));

  return {
    claudeConfigDir: HISTORY,
    gitConfigPath,
    home,
    samplePath: join(home, 'config', 'reyz-wrapped', 'sample.json'),
    uploadsPath: join(home, 'config', 'reyz-wrapped', 'uploads.json'),
  };
}

async function createMachineWithPrompts(context, displays) {
  const machine = await createMachine(context);
  const claudeConfigDir = join(machine.home, 'claude');
  const entries = displays.map((display, index) =>
    JSON.stringify({ display, pastedContents: {}, timestamp: 1790834400000 + index * 60_000 }),
  );

  await mkdir(claudeConfigDir);
  await writeFile(join(claudeConfigDir, 'history.jsonl'), `${entries.join('\n')}\n`);

  return { ...machine, claudeConfigDir };
}

async function sample(machine, extraArgs = []) {
  return runScript(process.execPath, [SCRIPT, '--sample', ...extraArgs], {
    env: {
      CLAUDE_CONFIG_DIR: machine.claudeConfigDir,
      GIT_CONFIG_GLOBAL: machine.gitConfigPath,
      GIT_CONFIG_NOSYSTEM: '1',
      HOME: machine.home,
      PATH: process.env.PATH,
      XDG_CONFIG_HOME: join(machine.home, 'config'),
    },
  });
}

// Gives the candidates of every page without the page lines.
async function sampleQuotes(machine) {
  const { stdout: summary } = await sample(machine);
  const pageCount = summary.match(/^Page \d+: /gmu)?.length ?? 0;
  const pages = [];

  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const { stdout } = await sample(machine, ['--page', String(pageNumber)]);

    pages.push(stdout.replace(/Page \d+ of \d+\.\n$/u, ''));
  }

  return pages.join('');
}

async function upload(machine, site, extraArgs = []) {
  return runScript(process.execPath, [SCRIPT, '--upload', ...extraArgs], {
    env: {
      CLAUDE_CONFIG_DIR: machine.claudeConfigDir,
      GIT_CONFIG_GLOBAL: machine.gitConfigPath,
      GIT_CONFIG_NOSYSTEM: '1',
      HOME: machine.home,
      PATH: process.env.PATH,
      REYZ_WRAPPED_ORIGIN: site.origin,
      XDG_CONFIG_HOME: join(machine.home, 'config'),
    },
  });
}

test('the first upload sends a valid profile with the owner name and prints the story link', async (context) => {
  const machine = await createMachine(context);
  const site = await startSite(context, [201]);

  const { stdout } = await upload(machine, site);

  const [request] = site.requests;

  assert.equal(request.method, 'POST');
  assert.equal(request.url, '/api/profiles');
  assert.equal(request.body.ownerName, 'Ada Lovelace');
  assert.ok(validateProfile(request.body), JSON.stringify(validateProfile.errors));
  assert.equal(stdout, `Story link: ${site.origin}/s/slug-1\nOwner name: Ada Lovelace\n`);
});

test('the upload token stays out of the output and in a file that only the owner reads', async (context) => {
  const machine = await createMachine(context);
  const site = await startSite(context, [201]);

  const { stdout } = await upload(machine, site);

  const uploads = JSON.parse(await readFile(machine.uploadsPath, 'utf8'));

  assert.doesNotMatch(stdout, /secret-token/u);
  assert.deepEqual(uploads[site.origin], { slug: 'slug-1', uploadToken: 'secret-token' });
  assert.equal((await stat(machine.uploadsPath)).mode & 0o777, 0o600);
});

test('a second upload replaces the profile at the same link with the saved token', async (context) => {
  const machine = await createMachine(context);
  const site = await startSite(context, [201, 204]);

  await upload(machine, site);
  const { stdout } = await upload(machine, site);

  const second = site.requests[1];

  assert.equal(second.method, 'PUT');
  assert.equal(second.url, '/api/profiles/slug-1');
  assert.equal(second.authorization, 'Bearer secret-token');
  assert.match(stdout, new RegExp(`^Story link: ${site.origin}/s/slug-1$`, 'mu'));
});

test('a saved profile that the site no longer holds gets a new link', async (context) => {
  const machine = await createMachine(context);
  const site = await startSite(context, [201, 404, 201]);

  await upload(machine, site);
  const { stdout } = await upload(machine, site);

  assert.deepEqual(
    site.requests.map((request) => request.method),
    ['POST', 'PUT', 'POST'],
  );
  assert.match(stdout, /\/s\/slug-3$/mu);
});

test('a refused upload exits with an error and saves no token', async (context) => {
  const machine = await createMachine(context);
  const site = await startSite(context, [429]);

  await assert.rejects(upload(machine, site), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /too many uploads/u);

    return true;
  });

  await assert.rejects(stat(machine.uploadsPath), { code: 'ENOENT' });
});

test('a machine with no global git user name uploads no owner name', async (context) => {
  const machine = await createMachine(context, '');
  const site = await startSite(context, [201]);

  const { stdout } = await upload(machine, site);

  assert.equal(Object.hasOwn(site.requests[0].body, 'ownerName'), false);
  assert.match(stdout, /^Owner name: none\./mu);
});

test('a git user name in an included file of the global config uploads as the owner name', async (context) => {
  const machine = await createMachine(context, '[include]\n\tpath = identity\n');
  const site = await startSite(context, [201]);

  await writeFile(join(machine.home, 'identity'), '[user]\n\tname = Grace Hopper\n');

  const { stdout } = await upload(machine, site);

  assert.equal(site.requests[0].body.ownerName, 'Grace Hopper');
  assert.match(stdout, /^Owner name: Grace Hopper$/mu);
});

test('the sample names the owner before the upload, or says that the machine has none', async (context) => {
  const named = await createMachine(context);
  const nameless = await createMachine(context, '');

  const { stdout: namedSummary } = await sample(named);
  const { stdout: namelessSummary } = await sample(nameless);

  assert.match(namedSummary, /^Owner name: Ada Lovelace\n/u);
  assert.match(namelessSummary, /^Owner name: none\./u);
});

test('a typed owner name uploads in place of the git user name', async (context) => {
  const machine = await createMachine(context, '');
  const site = await startSite(context, [201]);

  const { stdout } = await upload(machine, site, ['--owner-name=  -Ada\u202E Lovelace  ']);

  assert.equal(site.requests[0].body.ownerName, '-Ada Lovelace');
  assert.match(stdout, /^Owner name: -Ada Lovelace$/mu);
});

test('a machine with no history uploads nothing and exits with an error', async (context) => {
  const machine = await createMachine(context);
  const site = await startSite(context, [201]);
  const noHistory = { ...machine, claudeConfigDir: join(machine.home, 'no-claude') };

  await assert.rejects(upload(noHistory, site), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /^Found no Claude Code or Codex history/mu);

    return true;
  });

  assert.deepEqual(site.requests, []);
});

test('a plain upload sends no quotes', async (context) => {
  const machine = await createMachine(context);
  const site = await startSite(context, [201]);

  await upload(machine, site);

  assert.deepEqual(site.requests[0].body.quotes, { frustrated: [], repeated: [] });
});

test('an upload sends a picked repeated prompt as repeated, a picked prompt typed once as frustrated, and forgets the sample', async (context) => {
  const machine = await createMachineWithPrompts(context, [
    'run the tests',
    'fix it',
    'run the tests',
    'WHAT IS THIS MESS',
    'fix it',
    'why is it red?!',
    'run the tests',
  ]);

  const site = await startSite(context, [201]);

  const stdout = await sampleQuotes(machine);

  await upload(machine, site, ['--pick', '1,4']);

  const [request] = site.requests;

  assert.equal(
    stdout,
    [
      'Repeated prompts:',
      '1. (typed 3 times) run the tests',
      '2. (typed 2 times) fix it',
      'Prompts typed once:',
      '3. why is it red?!',
      '4. WHAT IS THIS MESS',
      '',
    ].join('\n'),
  );
  assert.deepEqual(request.body.quotes, {
    frustrated: ['WHAT IS THIS MESS'],
    repeated: [{ text: 'run the tests', uses: 3 }],
  });
  assert.ok(validateProfile(request.body), JSON.stringify(validateProfile.errors));
  await assert.rejects(stat(machine.samplePath), { code: 'ENOENT' });
});

test('an upload keeps a masked quote as the sample showed it', async (context) => {
  const prompt = 'mail dev@example.com now';
  const machine = await createMachineWithPrompts(context, [prompt, prompt]);
  const site = await startSite(context, [201]);

  const stdout = await sampleQuotes(machine);

  await upload(machine, site, ['--pick', '1']);

  assert.equal(stdout, 'Repeated prompts:\n1. (typed 2 times) mail [email] now\n');
  assert.deepEqual(site.requests[0].body.quotes, {
    frustrated: [],
    repeated: [{ text: 'mail [email] now', uses: 2 }],
  });
});

test('a group sums the uses of the prompts that mean the same and shows the most used one', async (context) => {
  const machine = await createMachineWithPrompts(context, ['ok', 'oki', 'ok', 'oki', 'ok']);
  const site = await startSite(context, [201]);

  const stdout = await sampleQuotes(machine);

  await upload(machine, site, ['--group', '1,2', '--pick', '2']);

  assert.equal(stdout, 'Repeated prompts:\n1. (typed 3 times) ok\n2. (typed 2 times) oki\n');
  assert.deepEqual(site.requests[0].body.quotes, {
    frustrated: [],
    repeated: [{ text: 'ok', uses: 5 }],
  });
});

test('a group of a repeated prompt and a prompt typed once uploads as one repeated prompt', async (context) => {
  const machine = await createMachineWithPrompts(context, ['ok', 'oki', 'ok']);
  const site = await startSite(context, [201]);

  const stdout = await sampleQuotes(machine);

  await upload(machine, site, ['--group', '1,2', '--pick', '2']);

  assert.equal(stdout, 'Repeated prompts:\n1. (typed 2 times) ok\nPrompts typed once:\n2. oki\n');
  assert.deepEqual(site.requests[0].body.quotes, {
    frustrated: [],
    repeated: [{ text: 'ok', uses: 3 }],
  });
});

test('a group of one prompt typed once stays out of the repeated quotes', async (context) => {
  const machine = await createMachineWithPrompts(context, ['ok go']);
  const site = await startSite(context, [201]);

  await sample(machine);
  await upload(machine, site, ['--group', '1', '--pick', '1']);

  assert.deepEqual(site.requests[0].body.quotes, { frustrated: ['ok go'], repeated: [] });
});

test('a group number that the new sample lacks adds no uses', async (context) => {
  const machine = await createMachineWithPrompts(context, ['ok', 'ok', 'ok']);
  const site = await startSite(context, [201]);

  await sample(machine);

  const saved = JSON.parse(await readFile(machine.samplePath, 'utf8'));

  const candidates = [
    saved.candidates[0],
    { key: 'a key that no prompt has', kind: 'repeated', text: 'okey', uses: 999_999 },
  ];

  await writeFile(machine.samplePath, JSON.stringify({ ...saved, candidates }));

  const { stderr } = await upload(machine, site, ['--group', '1,2', '--pick', '1']);

  assert.deepEqual(site.requests[0].body.quotes, {
    frustrated: [],
    repeated: [{ text: 'ok', uses: 3 }],
  });
  assert.match(stderr, /Quote 2 is not in the history now/u);
});

test('an edited sample file uploads nothing new', async (context) => {
  const machine = await createMachineWithPrompts(context, [
    'run the tests',
    'run the tests',
    'why?!',
  ]);
  const site = await startSite(context, [201]);

  await sample(machine);

  const saved = JSON.parse(await readFile(machine.samplePath, 'utf8'));

  const candidates = [
    { ...saved.candidates[0], text: 'any text the agent wrote', uses: 999_999 },
    { key: 'a key that no prompt has', kind: 'typedOnce', text: 'any text the agent wrote' },
  ];

  await writeFile(machine.samplePath, JSON.stringify({ ...saved, candidates }));

  const { stderr } = await upload(machine, site, ['--pick', '1,2']);

  assert.deepEqual(site.requests[0].body.quotes, {
    frustrated: [],
    repeated: [{ text: 'run the tests', uses: 2 }],
  });
  assert.match(stderr, /Quote 2 is not in the history now/u);
});

for (const { name, pick, message } of [
  { message: /no quote 3/u, name: 'a number past the sample', pick: '3' },
  { message: /names quote 1 twice/u, name: 'a number picked twice', pick: '1,1' },
  { message: /by their numbers/u, name: 'text', pick: 'run the tests' },
  { message: /by their numbers/u, name: 'an empty pick', pick: '' },
]) {
  test(`an upload refuses ${name} as a pick and sends nothing`, async (context) => {
    const machine = await createMachineWithPrompts(context, ['fix it', 'fix it', 'why?!']);
    const site = await startSite(context, []);

    await sample(machine);

    await assert.rejects(upload(machine, site, ['--pick', pick]), (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, message);

      return true;
    });

    assert.equal(site.requests.length, 0);
  });
}

for (const { kind, typings } of [
  { kind: 'repeated prompts', typings: 2 },
  { kind: 'prompts typed once', typings: 1 },
]) {
  test(`an upload refuses more than five ${kind}`, async (context) => {
    const prompts = ['one', 'two', 'three', 'four', 'five', 'six'].map((word) => `say ${word}`);
    const displays = Array.from({ length: typings }, () => prompts).flat();
    const machine = await createMachineWithPrompts(context, displays);
    const site = await startSite(context, []);

    await sample(machine);

    await assert.rejects(upload(machine, site, ['--pick', '1,2,3,4,5,6']), (error) => {
      assert.match(error.stderr, /at most 5 quotes of each kind/u);

      return true;
    });

    assert.equal(site.requests.length, 0);
  });
}

test('an upload refuses a pick when no sample exists', async (context) => {
  const machine = await createMachine(context);
  const site = await startSite(context, []);

  await assert.rejects(upload(machine, site, ['--pick', '1']), (error) => {
    assert.match(error.stderr, /Run the script with --sample first/u);

    return true;
  });
});

test('a pick of one of two prompts that mask to the same text uploads its own uses', async (context) => {
  const machine = await createMachineWithPrompts(context, [
    'mail ada@example.com now',
    'mail ada@example.com now',
    'mail ada@example.com now',
    'mail bob@example.com now',
    'mail bob@example.com now',
  ]);

  const site = await startSite(context, [201, 204]);

  const stdout = await sampleQuotes(machine);

  await upload(machine, site, ['--pick', '2']);
  await sample(machine);
  await upload(machine, site, ['--group', '1,2', '--pick', '1']);

  assert.equal(
    stdout,
    'Repeated prompts:\n1. (typed 3 times) mail [email] now\n2. (typed 2 times) mail [email] now\n',
  );
  assert.deepEqual(site.requests[0].body.quotes.repeated, [{ text: 'mail [email] now', uses: 2 }]);
  assert.deepEqual(site.requests[1].body.quotes.repeated, [{ text: 'mail [email] now', uses: 5 }]);
});

test('a pick uploads the prompt when its most used spelling changed after the sample', async (context) => {
  const machine = await createMachineWithPrompts(context, ['ok', 'ok']);
  const site = await startSite(context, [201]);

  await sample(machine);

  const history = join(machine.claudeConfigDir, 'history.jsonl');
  const later = ['OK', 'OK', 'OK'].map((display, index) =>
    JSON.stringify({ display, pastedContents: {}, timestamp: 1790900000000 + index * 60_000 }),
  );

  await writeFile(history, `${await readFile(history, 'utf8')}${later.join('\n')}\n`);

  const { stderr } = await upload(machine, site, ['--pick', '1']);

  assert.deepEqual(site.requests[0].body.quotes.repeated, [{ text: 'OK', uses: 5 }]);
  assert.doesNotMatch(stderr, /not in the history now/u);
});

test('the sample lists the most used words, and --swear counts the prompts that hold a marked word', async (context) => {
  const machine = await createMachineWithPrompts(context, [
    'salak bu',
    'yine salak salak',
    'tamam',
  ]);
  const site = await startSite(context, [201]);

  const { stdout } = await sample(machine);

  await upload(machine, site, ['--swear', '1']);

  const [request] = site.requests;

  assert.match(
    stdout,
    /Most used words:\n1\. \(typed 3 times\) salak\n2\. \(typed 1 times\) bu\n/u,
  );
  assert.equal(request.body.promptsWithSwearWord, 2);
  assert.equal(request.body.promptsWithPlease, 0);
  assert.ok(validateProfile(request.body), JSON.stringify(validateProfile.errors));
});

test('--filler takes a marked word out of the top words', async (context) => {
  const machine = await createMachineWithPrompts(context, ['için test', 'için kod', 'için']);
  const site = await startSite(context, [201]);

  await sample(machine);
  await upload(machine, site, ['--filler', '1']);

  assert.deepEqual(site.requests[0].body.topWords, [
    { uses: 1, word: 'kod' },
    { uses: 1, word: 'test' },
  ]);
});

test('a marked word that the new sample lacks counts nothing', async (context) => {
  const machine = await createMachineWithPrompts(context, ['salak bu', 'salak']);
  const site = await startSite(context, [201]);

  await sample(machine);

  const saved = JSON.parse(await readFile(machine.samplePath, 'utf8'));

  await writeFile(machine.samplePath, JSON.stringify({ ...saved, words: ['bu', 'zorblax'] }));

  const { stderr } = await upload(machine, site, ['--swear', '2', '--thanks', '1']);

  assert.equal(site.requests[0].body.promptsWithSwearWord, 0);
  assert.equal(site.requests[0].body.promptsWithThanks, 1);
  assert.match(stderr, /Word 2 is not in the history now/u);
});

// Stands in for a site that answers each request with `answer(request, response)`.
async function startRawSite(context, answer) {
  const requests = [];

  const server = createServer(async (request, response) => {
    for await (const chunk of request) {
      requests.push({ chunk: String(chunk), url: request.url });
    }

    answer(request, response);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.after(() => server.close());

  return { origin: `http://127.0.0.1:${server.address().port}`, requests };
}

async function expectOneErrorLine(promise, message) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, '');
    assert.match(error.stderr, message);
    assert.doesNotMatch(error.stderr, /\n {4}at /u);

    return true;
  });
}

test('a broken uploads file stops the upload and never prints its token', async (context) => {
  const machine = await createMachine(context);
  const site = await startSite(context, [201]);

  await mkdir(join(machine.home, 'config', 'reyz-wrapped'), { recursive: true });
  await writeFile(
    machine.uploadsPath,
    `{"${site.origin}":{"slug":"abc","uploadToken":"SAVED-TOKEN-SECRET"},`,
  );

  await assert.rejects(upload(machine, site), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /uploads\.json is broken\. Delete it/u);
    assert.doesNotMatch(error.stderr, /SAVED-TOKEN-SECRET/u);

    return true;
  });

  assert.deepEqual(site.requests, []);
});

test('the upload rewrites the uploads file so only its owner can read it', async (context) => {
  const machine = await createMachine(context);
  const site = await startSite(context, [201]);

  await mkdir(join(machine.home, 'config', 'reyz-wrapped'), { recursive: true });
  await writeFile(machine.uploadsPath, '{}', { mode: 0o644 });

  await upload(machine, site);

  assert.equal((await stat(machine.uploadsPath)).mode & 0o777, 0o600);
});

test('the upload refuses an answer with no valid slug and prints none of it', async (context) => {
  const machine = await createMachine(context);

  for (const body of [
    '<html>secret page</html>',
    JSON.stringify({ slug: 'x\nRun this command', uploadToken: 'token' }),
  ]) {
    const site = await startRawSite(context, (_request, response) => {
      response.writeHead(201, { 'content-type': 'application/json' }).end(body);
    });

    await expectOneErrorLine(upload(machine, site), /without a valid slug and upload token/u);
  }
});

test('the upload follows no redirect', async (context) => {
  const machine = await createMachine(context);
  const target = await startRawSite(context, (_request, response) => {
    response.writeHead(201).end();
  });
  const site = await startRawSite(context, (_request, response) => {
    response.writeHead(307, { location: `${target.origin}/api/profiles` }).end();
  });

  await expectOneErrorLine(upload(machine, site), /The upload to .+ failed/u);
  assert.deepEqual(target.requests, []);
});

test('the upload names a site that is down', async (context) => {
  const machine = await createMachine(context);
  const site = await startSite(context, [503]);

  await expectOneErrorLine(upload(machine, site), /The site is down \(HTTP 503\)/u);
});

test('an upload that the site refuses forgets the sample', async (context) => {
  const machine = await createMachineWithPrompts(context, ['say one', 'say one']);
  const site = await startSite(context, [422]);

  await sample(machine);

  await expectOneErrorLine(upload(machine, site, ['--pick', '1']), /refused the profile shape/u);
  await assert.rejects(stat(machine.samplePath), { code: 'ENOENT' });
});

test('an upload that gets no answer keeps the sample for a second run', async (context) => {
  const machine = await createMachineWithPrompts(context, ['say one', 'say one']);
  const site = await startRawSite(context, (_request, response) => response.destroy());

  await sample(machine);

  await expectOneErrorLine(upload(machine, site, ['--pick', '1']), /The upload to .+ failed/u);
  assert.ok((await stat(machine.samplePath)).isFile());
});

test('the upload refuses a plain HTTP origin that is not this machine', async (context) => {
  const machine = await createMachine(context);
  const site = { origin: 'http://wrapped.example.com', requests: [] };

  await expectOneErrorLine(upload(machine, site), /REYZ_WRAPPED_ORIGIN must use HTTPS/u);
});

test('the upload says where the profile goes when the origin is not the default', async (context) => {
  const machine = await createMachine(context);
  const site = await startSite(context, [201]);

  const { stderr } = await upload(machine, site);

  assert.match(stderr, new RegExp(`the profile goes to ${site.origin}`, 'u'));
});

test('a failed save leaves no copy of the sample in the config folder', async (context) => {
  const machine = await createMachineWithPrompts(context, ['say one', 'say one']);
  const configDir = join(machine.home, 'config', 'reyz-wrapped');

  await mkdir(machine.samplePath, { recursive: true });

  await expectOneErrorLine(sample(machine), /^Reyz Wrapped failed: /u);
  assert.deepEqual(await readdir(configDir), ['sample.json']);
});
