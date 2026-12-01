import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

export const SCRIPT = new URL('../skills/wrapped/scripts/build-profile.mjs', import.meta.url)
  .pathname;

export const FIXTURES = new URL('fixtures/', import.meta.url).pathname;
export const MISSING = `${FIXTURES}missing`;

// Istanbul keeps UTC+3 all year, so a UTC bucket lands three hours off. The test then fails.
export const TIME_ZONE = 'Europe/Istanbul';

export const runScript = promisify(execFile);

export const SCHEMA = JSON.parse(
  await readFile(new URL('../schema/profile.schema.json', import.meta.url)),
);

export const validateProfile = addFormats(new Ajv2020({ strict: true })).compile(SCHEMA);
