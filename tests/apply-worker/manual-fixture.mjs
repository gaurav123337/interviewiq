/* Loopback-only manual browser gate: only a separate synthetic human actor
 * fills or submits. Check the same binding-scoped profile used by the companion. */
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquirePipelineBrowser } from '../../scripts/apply-browser.js';
import { createPortalBrowser, createWindowsEuPostingHandoff } from '../../scripts/apply-portal-adapters.js';

process.env.INTERVIEWIQ_APPLY_SYNTHETIC = '1';
const jobUrl = 'https://boards.greenhouse.io/fixture/jobs/1';
const job = { jobUrl, title: 'Software Engineer', company: 'Fixture', skills: ['JavaScript'], description: 'JavaScript required.', location: 'Remote' };
const euRequests = [];
let posts = 0, staleProbe = false;
const server = createServer((request, response) => {
  if (request.url.startsWith('/eu-fixture/')) euRequests.push([request.method, request.url]);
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
  // Exercise the real handoff boundary, substituting only the OS dispatch. Never launch the desktop.
  const euUrl = 'https://job-boards.eu.greenhouse.io/eu-fixture/jobs/42', deadline = Date.now() + 60_000;
  const launcher = win32.normalize(fileURLToPath(new URL('../../InterviewIQCompanion.exe', import.meta.url)));
  const install = win32.dirname(launcher), nodePath = win32.join(install, 'runtime', 'node.exe');
  const probe = { stdout: 'eu-handoff-v1\r\n', stderr: '' }, accepted = { stdout: 'eu-handoff-accepted-v1\r\n', stderr: '' };
  const handoffOptions = { installed: true, platform: 'win32', launcher, nodePath, sessionName: 'Console', isFile: () => true,
    runFile: async (exe, args, options) => {
      assert.equal(exe, launcher); assert.equal(options.shell, false); assert.equal(options.cwd, install);
      assert.equal(options.env.INTERVIEWIQ_APPLY_AGENT_TOKEN, undefined);
      if (args[0] === '--check-eu-handoff') { assert.deepEqual(args, ['--check-eu-handoff']); return probe; }
      assert.deepEqual(args, ['--open-eu-posting', euUrl, String(deadline)]);
      const response = await fetch(new URL('/eu-fixture/jobs/42', fixtureOrigin), { redirect: 'error' });
      assert.equal(response.status, 200); await response.body.cancel(); return accepted;
    } };
  for (const unavailable of [{ platform: 'linux' }, { installed: false }, { sessionName: 'Services' }, { isFile: () => false },
    { launcher: '' }, { launcher: win32.join(install, 'other.exe') }, { nodePath: win32.join(install, 'node.exe') }]) {
    let probed = false;
    assert.equal(await createWindowsEuPostingHandoff({ ...handoffOptions, ...unavailable, runFile: async () => { probed = true; return probe; } }), undefined);
    assert.equal(probed, false, 'Never probe an unsupported or unpinned executable');
  }
  for (const reply of [{ stdout: '', stderr: '' }, { stdout: 'eu-handoff-v0\r\n', stderr: '' }, { ...probe, stderr: 'no handler' }]) {
    assert.equal(await createWindowsEuPostingHandoff({ ...handoffOptions, runFile: async () => reply }), undefined);
  }
  for (const reply of [{ stdout: '', stderr: '' }, probe, { ...accepted, stdout: 'noise\neu-handoff-accepted-v1' }, { ...accepted, stderr: 'uncertain' }, null]) {
    const unconfirmed = await createWindowsEuPostingHandoff({ ...handoffOptions, runFile: async (_exe, args) => {
      if (args[0] === '--check-eu-handoff') return probe;
      if (reply === null) throw Error('Fixture helper timed out');
      return reply;
    } });
    assert.equal(await unconfirmed(euUrl, deadline), false, 'An exit without explicit OS acceptance is not a handoff');
  }
  const handoff = await createWindowsEuPostingHandoff(handoffOptions);
  for (const invalid of [jobUrl, `${euUrl}?next=other`, `${euUrl}#apply`, euUrl.replace('eu-fixture', 'other/../eu-fixture')]) {
    assert.equal(await handoff(invalid, deadline), false);
  }
  for (const expired of [undefined, NaN, Date.now() - 1, Date.now() + 360_000]) assert.equal(await handoff(euUrl, expired), false);
  assert.deepEqual(euRequests, []);
  assert.equal(await handoff(euUrl, deadline), true); assert.deepEqual(euRequests, [['GET', '/eu-fixture/jobs/42']]); assert.equal(posts, 0);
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
  console.log(JSON.stringify({ passed: true, euHandoffGets: euRequests.length, euHandoffPosts: euRequests.filter(([method]) => method === 'POST').length,
    manualOpenPosts: 0, humanPosts: posts, independentReceipt: true, staleSessionCredit: false }));
} finally {
  await portal?.close(); await acquired?.cleanup();
  server.closeAllConnections(); if (server.listening) await new Promise(resolve => server.close(resolve));
  await rm(stateRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
