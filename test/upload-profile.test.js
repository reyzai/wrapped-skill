import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const SCRIPT = new URL('../skills/wrapped/scripts/build-profile.mjs', import.meta.url).pathname;
const HISTORY = new URL('fixtures/history/', import.meta.url).pathname;

const SCHEMA = JSON.parse(
  await readFile(new URL('../schema/profile.schema.json', import.meta.url)),
);

const validate = addFormats(new Ajv2020({ strict: true })).compile(SCHEMA);

const runScript = promisify(execFile);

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

  return { gitConfigPath, home, uploadsPath: join(home, 'config', 'reyz-wrapped', 'uploads.json') };
}

async function upload(machine, site, claudeConfigDir = HISTORY) {
  return runScript(process.execPath, [SCRIPT, '--upload'], {
    env: {
      CLAUDE_CONFIG_DIR: claudeConfigDir,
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
  assert.ok(validate(request.body), JSON.stringify(validate.errors));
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

test('a machine with no history uploads nothing and exits with an error', async (context) => {
  const machine = await createMachine(context);
  const site = await startSite(context, [201]);

  await assert.rejects(upload(machine, site, join(machine.home, 'no-claude')), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /^Found no Claude Code or Codex CLI history/u);

    return true;
  });

  assert.deepEqual(site.requests, []);
});
