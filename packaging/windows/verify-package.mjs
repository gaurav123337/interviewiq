import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from 'playwright';
import { main } from './scripts/apply-companion.js';
import './scripts/apply-pipeline-discovery.js';

assert.match(process.version, /^v22\./);
assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
const root = fileURLToPath(new URL('.', import.meta.url));
assert.equal(process.execPath.toLowerCase(), path.join(root, 'runtime', 'node.exe').toLowerCase());
assert.equal(path.resolve(process.env.PLAYWRIGHT_BROWSERS_PATH).toLowerCase(), path.join(root, 'browsers').toLowerCase());
assert.ok(chromium.executablePath().toLowerCase().startsWith(path.join(root, 'browsers').toLowerCase() + path.sep));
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
