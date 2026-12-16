import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { probePort } from '../browser-stack-env';
import { withReleaseStack } from '../release-stack';

let directory = '';
let port = 0;
const failure = new Error('deliberate benchmark failure');
await assert.rejects(
  withReleaseStack(async ({ url, dir }) => {
    directory = dir;
    port = Number(new URL(url).port);
    assert(existsSync(dir));
    assert.equal(await probePort('127.0.0.1', port), null);
    throw failure;
  }),
  (error) => error === failure,
);
assert(!existsSync(directory));
assert.equal(await probePort('127.0.0.1', port), port);
