// External clean-VM harness, NOT included in the product. Real installed JS, real loopback listener,
// actual stdin Stop; simulated pending cloud enrollment. Never create/approve a setup or open Jobs.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [install, mode, temp] = process.argv.slice(2);
const self = fileURLToPath(import.meta.url), id = '55555555-5555-4555-8555-555555555555';
const root = base => path.join(base, 'InterviewIQ', 'apply-agent');
const conf = JSON.stringify({ version: 1, endpoint: 'http://127.0.0.1:1/functions/v1/apply-agent', token: `aiq1_${id}.${'A'.repeat(43)}` });
assert.equal(process.execPath.toLowerCase(), path.join(install, 'runtime', 'node.exe').toLowerCase(), 'Use the installed Node only');
if (mode === 'child') {
  // No request is forwarded. A regression making any unexpected fetch cannot pass or talk to a production host.
  let blocked = 0, began = false;
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    if (began || request.operation !== 'setup.begin' || request.replaces !== id || !options.signal) {
      blocked++; throw Error('Unexpected enrollment request');
    }
    began = true;
    const { port } = JSON.parse(await readFile(path.join(root(temp), 'runtime.json'), 'utf8'));
    process.send({ port });
    return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(Error('Stopped')), { once: true }));
  };
  const { main } = await import(pathToFileURL(path.join(install, 'scripts', 'apply-companion.js')).href);
  await main([process.execPath, self, '--installed', '--repair'], { ...process.env, LOCALAPPDATA: temp,
    INTERVIEWIQ_COMPANION_LAUNCHER: path.join(install, 'InterviewIQCompanion.exe') });
  assert.ok(began && !blocked); process.disconnect();
} else {
  const isolated = await mkdtemp(path.join(os.tmpdir(), 'iq-repair-'));
  const config = path.join(root(isolated), 'binding.json');
  let child;
  const abort = AbortSignal.timeout(25_000);
  try {
    await mkdir(root(isolated), { recursive: true }); await writeFile(config, conf, { flag: 'wx' });
    child = fork(self, [install, 'child', isolated], { execPath: process.execPath, cwd: isolated, silent: true });
    child.stdout.resume(); child.stderr.pipe(process.stderr);
    const exited = once(child, 'exit', { signal: abort });
    // Also reject if the child exits before announcing readiness.
    const [{ port }] = await Promise.race([once(child, 'message', { signal: abort }), exited.then(() => { throw Error('Repair exited before setup began'); })]);
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
    const url = `http://127.0.0.1:${port}/health`;
    const options = { headers: { Origin: 'http://localhost:8137' }, redirect: 'error', signal: abort };
    assert.deepEqual(await (await fetch(url, options)).json(), { service: 'interviewiq-apply-agent', protocolVersion: 1 });
    child.stdin.write('stop\n'); // Same protocol used by the notification-area Stop action; no UI automation.
    const [code, signal] = await exited; assert.equal(code, 0); assert.equal(signal, null);
    await assert.rejects(fetch(url, options)); assert.equal(await readFile(config, 'utf8'), conf);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) { const done = once(child, 'exit'); child.kill(); await done; }
    await rm(isolated, { recursive: true, force: true });
  }
}
