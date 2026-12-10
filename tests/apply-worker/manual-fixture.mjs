/* Loopback-only manual browser gate: only a separate synthetic human actor
 * fills or submits. Check the same binding-scoped profile used by the companion. */
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquirePipelineBrowser } from '../../scripts/apply-browser.js';
import { createPortalBrowser } from '../../scripts/apply-portal-adapters.js';

process.env.INTERVIEWIQ_APPLY_SYNTHETIC = '1';
const jobUrl = 'https://boards.greenhouse.io/fixture/jobs/1';
const job = { jobUrl, title: 'Software Engineer', company: 'Fixture', skills: ['JavaScript'], description: 'JavaScript required.', location: 'Remote' };
let posts = 0, staleProbe = false;
const server = createServer((request, response) => {
  if (request.method === 'POST') posts++;
  response.writeHead(200, { 'Content-Type': 'text/html' });
  response.end(request.method === 'POST'
    ? `<a href="mailto:fixture@example.invalid">Account</a>${staleProbe ? '<input type="password" aria-label="Sign in required">' : '<form><label for="first_name">Full name</label><input id="first_name" required></form>'}<div id="application_confirmation">Application submitted.</div>`
    : '<a href="mailto:fixture@example.invalid">Account</a><form method="post"><label for="first_name">Full name</label><input id="first_name" name="name" required><button id="submit_app" type="submit">Submit</button></form>');
});
const stateRoot = await mkdtemp(join(tmpdir(), 'interviewiq-manual-fixture-'));
const runtime = { mode: 'paired', bindingId: '65dfaf34-9194-4bc9-a717-ea3f9aa56fc2', stateRoot };
let acquired, portal;
try {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const fixtureOrigin = `http://127.0.0.1:${server.address().port}/`;
  acquired = await acquirePipelineBrowser(runtime, { headless: true });
  const context = acquired.ctx, samples = new EventEmitter();
  assert.equal(await context.pages()[0].evaluate(() => navigator.webdriver), true, 'The paired browser must retain normal automation signals');
  portal = createPortalBrowser(runtime, { fixtureOrigin, acquire: async () => acquired });
  // Signal the separate actor only after the actual observer sampled the absence
  // of a receipt. Never synthesize the count or rely on a wall-clock delay.
  context.on('page', page => {
    const locator = page.locator.bind(page);
    page.locator = (selector, options) => {
      const target = locator(selector, options);
      if (selector === '#application_confirmation') {
        const count = target.count.bind(target);
        target.count = async () => { const n = await count(); if (n === 0) samples.emit('baseline', page); return n; };
      }
      return target;
    };
  });
  const unopened = await portal.manual(job, { timeoutMs: 150 });
  assert.equal(unopened.opened, true); assert.equal(unopened.after, undefined); assert.equal(posts, 0);
  async function manualAttempt() {
    const prior = posts;
    const actor = once(samples, 'baseline', { signal: AbortSignal.timeout(20000) }).then(async ([page]) => {
      assert.equal(page.url(), new URL('/fixture/jobs/1', fixtureOrigin).href);
      assert.equal(await page.locator('#first_name').inputValue(), ''); assert.equal(posts, prior);
      await page.locator('#first_name').fill('Synthetic human'); await page.locator('#submit_app').click();
    });
    const [result] = await Promise.all([portal.manual(job, { timeoutMs: 15000 }), actor]);
    assert.equal(posts, prior + 1, 'Only the separate synthetic human submits'); return result;
  }
  const observed = await manualAttempt();
  assert.equal(observed.before.receipt, null); assert.equal(observed.before.accountIdentity, 'fixture@example.invalid');
  assert.equal(observed.after.accountIdentity, observed.before.accountIdentity); assert.equal(observed.after.jobUrl, jobUrl);
  assert.equal(observed.after.receipt.selector, '#application_confirmation'); assert.equal(observed.after.receipt.text, 'Application submitted.');
  assert.equal(observed.before.session.ok, true); assert.equal(observed.after.session.ok, true);
  staleProbe = true;
  assert.equal((await manualAttempt()).after, undefined, 'A stale session must not inherit a previous positive observation');
  console.log(JSON.stringify({ passed: true, manualOpenPosts: 0, humanPosts: posts, independentReceipt: true, staleSessionCredit: false }));
} finally {
  await portal?.close(); await acquired?.cleanup();
  server.closeAllConnections(); if (server.listening) await new Promise(resolve => server.close(resolve));
  await rm(stateRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
