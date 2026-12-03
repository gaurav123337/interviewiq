import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { main } from './scripts/apply-companion.js';
import './scripts/apply-pipeline-discovery.js';

assert.match(process.version, /^v22\./);
assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
const require = createRequire(import.meta.url);
for (const name of ['playwright', 'pdf-lib', '@napi-rs/keyring', '@napi-rs/keyring-win32-x64-msvc']) {
  assert.ok(require.resolve(name).toLowerCase().startsWith(fileURLToPath(new URL('./node_modules/', import.meta.url)).toLowerCase()));
}
assert.equal(typeof require('@napi-rs/keyring').Entry, 'function');
assert.equal(typeof main, 'function');
for (const headless of [true, false]) {
  const browser = await chromium.launch({ headless });
  try {
    const page = await browser.newPage();
    await page.goto('data:text/html,<title>InterviewIQ Companion</title>');
    assert.equal(await page.title(), 'InterviewIQ Companion');
  } finally { await browser.close(); }
}
