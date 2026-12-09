/* A synthetic human actor, never imported by production. Actual worker main,
 * actual headed Playwright, same ephemeral binding profile and fixed local DOM. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { main } from '../../scripts/apply-pipeline-worker.js';
assert.equal(process.env.INTERVIEWIQ_APPLY_SYNTHETIC, '1');
const origin = new URL(process.env.INTERVIEWIQ_APPLY_FIXTURE_ORIGIN);
assert.equal(origin.hostname, '127.0.0.1'); assert.equal(origin.protocol, 'http:');
const launch = chromium.launchPersistentContext.bind(chromium);
let headed = 0, actorOrdinal = 0;
chromium.launchPersistentContext = async (profilePath, options) => {
  const context = await launch(profilePath, options);
  if (options.headless === false) {
    headed++;
    const review = process.env.INTERVIEWIQ_APPLY_FIXTURE_MODE === 'review';
    const independentJob = new URL('/fixture/jobs/4', origin).href;
    // Subscribe before either tab opens: even a fast receipt must release the pending sign-in.
    const receiptSeen = !review && context.waitForEvent('response', { timeout: 30000,
      predicate: response => response.url() === `${independentJob}/thanks` && response.ok() && response.request().isNavigationRequest(),
    }).then(() => true, () => false);
    const act = async page => {
      if (review) {
        await page.waitForURL(url => url.origin === origin.origin && /^\/fixture\/jobs\/\d+$/.test(url.pathname), { timeout: 20000 });
        await page.bringToFront();
        const legal = page.getByLabel('I agree to these exact terms', { exact: true });
        await legal.waitFor(); await new Promise(resolve => setTimeout(resolve, 1500));
        assert.equal(await legal.isChecked(), false);
        assert.equal(await page.getByLabel('First name', { exact: true }).inputValue(), '');
        console.log(JSON.stringify({ syntheticActor: 'headed_review', at: new Date().toISOString() }));
        await page.close(); return;
      }
      await page.waitForURL(url => url.href === independentJob || (url.origin === origin.origin && url.pathname.startsWith('/job-listings-')),
        { waitUntil: 'domcontentloaded', timeout: 20000 });
      // Under Xvfb, focus the identified worker tab, not whichever blank tab happened to open last.
      if (page.url() === independentJob) { await page.bringToFront(); return; }
      await page.getByRole('heading', { name: 'Synthetic candidate sign-in', exact: true }).waitFor();
      const ordinal = ++actorOrdinal;
      const account = ordinal === 1 ? 'wrong@example.invalid' : 'fixture@example.invalid';
      if (ordinal === 1 && !await receiptSeen) {
        console.error('Independent fixture receipt not observed; synthetic sign-in was not performed'); return;
      }
      await page.bringToFront();
      await page.getByLabel('Email', { exact: true }).fill(account);
      await page.getByLabel('Fixture password', { exact: true }).fill('synthetic-not-a-secret');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      console.log(JSON.stringify({ syntheticActor: 'headed_signin', ordinal, headedLaunches: headed, at: new Date().toISOString() }));
    };
    context.on('page', page => { act(page).catch(() => {}); });
  }
  return context;
};
await main();
