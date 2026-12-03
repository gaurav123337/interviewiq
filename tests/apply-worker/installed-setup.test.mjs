import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { enrollInstalledCompanion } from '../../scripts/apply-installed-setup.js';

const response = setup => Response.json({ ok: true, setup });

test('installed pairing reveals only the request ID and saves only after proof-bound approval', async () => {
  const id = randomUUID();
  const timeline = [];
  let begin, auth;
  const received = await enrollInstalledCompanion({ dataRoot: process.cwd(), verifyVault: () => {},
    fetchImpl: async (url, options) => {
      assert.match(url, /^https:\/\/.*\/functions\/v1\/apply-agent$/);
      assert.equal(options.redirect, 'error');
      const request = JSON.parse(options.body);
      if (request.operation === 'setup.begin') {
        begin = request;
        assert.equal(options.headers.Authorization, undefined);
        return response({ id, expiresAt: new Date(Date.now() + 30_000).toISOString() });
      }
      assert.deepEqual(request, { operation: 'setup.finish', id });
      auth = options.headers.Authorization.slice(7);
      assert.equal(begin.hash, createHash('sha256').update(auth.split('.')[1]).digest('hex'));
      timeline.push('poll');
      return timeline.filter(item => item === 'poll').length === 1 ? response({ pending: true }) : response({ bindingId: begin.bindingId });
    },
    reveal: requestId => { assert.equal(requestId, id); timeline.push('revealed'); }, wait: async () => {},
    save: async (_file, config) => { assert.ok(config.token === auth); timeline.push('saved'); },
  });
  assert.equal(received, begin.bindingId);
  assert.deepEqual(timeline, ['revealed', 'poll', 'poll', 'saved']);
});

test('an expired or mismatched approval never replaces a local pairing', async () => {
  const replaces = randomUUID();
  let saved = false;
  await assert.rejects(enrollInstalledCompanion({ dataRoot: process.cwd(), replaces, verifyVault: () => {},
    fetchImpl: async (_url, options) => {
      const data = JSON.parse(options.body);
      if (data.operation === 'setup.begin') {
        assert.equal(data.replaces, replaces);
        return response({ id: randomUUID(), expiresAt: new Date(Date.now() + 30_000).toISOString() });
      }
      return response({ bindingId: randomUUID() });
    }, reveal: () => {}, save: async () => { saved = true; },
  }), /did not match/);
  assert.equal(saved, false);
});
