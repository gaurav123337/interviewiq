import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { pairMachine } from '../../scripts/apply-pair.js';
import { getApplyAgentRuntimeContext } from '../../scripts/apply-agent-runtime.js';
import { main as runWorker } from '../../scripts/apply-pipeline-worker.js';

test('synthetic worker rejects a production binding before contacting it', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'iq-agent-guard-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = path.join(root, 'test-binding.json');
  await writeFile(config, JSON.stringify({ version: 1, endpoint: 'https://fixture.example.invalid/functions/v1/apply-agent',
    token: `aiq1_${randomUUID()}.${randomBytes(32).toString('base64url')}` }));
  // No real backend or employer: .invalid cannot resolve and the old code only ran once.
  await assert.rejects(runWorker([process.execPath, 'fixture', '--once', '--agent-config', config],
    { INTERVIEWIQ_APPLY_SYNTHETIC: '1', INTERVIEWIQ_APPLY_FIXTURE_ORIGIN: 'http://127.0.0.1:12345' }), /synthetic worker requires a loopback fixture/i);
});

test('writes only a vault reference and restores the same credential on restart', async t => {
  const { readVaultConfig, saveVaultConfig } = await import('../../scripts/apply-agent-vault.js');
  const root = await mkdtemp(path.join(os.tmpdir(), 'iq-agent-vault-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'binding.json');
  const bindingId = randomUUID();
  const config = { version: 1, endpoint: 'https://fixture.example.invalid/functions/v1/apply-agent',
    token: `aiq1_${bindingId}.${randomBytes(32).toString('base64url')}` };
  const secrets = new Map();
  const entry = key => ({ getPassword: () => secrets.get(key), setPassword: token => secrets.set(key, token), deletePassword: () => secrets.delete(key) });
  await saveVaultConfig(file, config, entry);
  const raw = await readFile(file, 'utf8');
  assert.ok(!raw.includes(config.token));
  assert.deepEqual(JSON.parse(raw), { version: 1, endpoint: config.endpoint, vault: 'os', bindingId });
  assert.deepEqual(readVaultConfig(JSON.parse(raw), entry), config);
  secrets.clear();
  assert.throws(() => readVaultConfig(JSON.parse(raw), entry), /credential is missing/i);
});

test('Windows pairing exchanges a synthetic code and restores its credential from the OS vault', { skip: process.platform !== 'win32' }, async t => {
  const bindingId = randomUUID();
  const token = `aiq1_${bindingId}.${randomBytes(32).toString('base64url')}`;
  const root = await mkdtemp(path.join(os.tmpdir(), 'iq-machine-pair-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let exchanges = 0;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    assert.equal(req.url, '/functions/v1/apply-agent');
    assert.deepEqual(JSON.parse(body), { operation: 'pair.exchange', code: 'TEST2-TEST2-TEST2-TEST2', label: 'Synthetic test computer' });
    exchanges++;
    if (exchanges > 1) return res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'invalid_or_expired_pairing_code' }));
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, binding: { id: bindingId }, token }));
  }).listen(0, '127.0.0.1');
  t.after(() => { server.close(); });
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}/functions/v1/apply-agent`;
  const { Entry } = createRequire(import.meta.url)('@napi-rs/keyring');
  const key = createHash('sha256').update(`${endpoint}\n${bindingId}`).digest('hex');
  t.after(() => { new Entry('InterviewIQ Apply Agent', key).deletePassword(); });
  const options = { endpoint, dataRoot: root, label: 'Synthetic test computer', readCode: async () => 'TEST2-TEST2-TEST2-TEST2' };
  const paired = await pairMachine(options);
  assert.equal(paired.binding_id, bindingId);
  assert.ok(!(await readFile(paired.config_path, 'utf8')).includes(token));
  const args = [process.execPath, 'fixture', '--agent-config', paired.config_path];
  assert.equal(getApplyAgentRuntimeContext({ argv: args }).token, token);
  assert.equal(exchanges, 1);
  await assert.rejects(pairMachine(options), /invalid, expired or already used/i);
  assert.equal(getApplyAgentRuntimeContext({ argv: args }).bindingId, bindingId);
});

// Import inside the test so an absent companion fails the functional check.
test('uses the next loopback port and exposes only versioned health to approved origins', async t => {
  const { startApplyAgentServer } = await import('../../scripts/apply-agent-server.js');
  const root = await mkdtemp(path.join(os.tmpdir(), 'iq-agent-health-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const meta = path.join(root, 'runtime.json');
  await writeFile(meta, 'stale');
  const occupied = createServer().listen(0, '127.0.0.1');
  t.after(() => occupied.close());
  await once(occupied, 'listening');
  const skip = occupied.address().port;
  const companion = await startApplyAgentServer({ dataRoot: root, ports: [skip, 0] });
  t.after(() => companion.close());
  assert.notEqual(companion.port, skip);
  assert.deepEqual(JSON.parse(await readFile(meta, 'utf8')), { port: companion.port, protocolVersion: 1 });
  const url = `http://127.0.0.1:${companion.port}`;
  const origin = 'https://job-assist.wasmer.app';
  const health = await fetch(`${url}/health`, { headers: { Origin: origin } });
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { service: 'interviewiq-apply-agent', protocolVersion: 1 });
  assert.equal(health.headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal(health.headers.get('Cache-Control'), 'no-store');
  const preflight = await fetch(`${url}/health`, { method: 'OPTIONS', headers: { Origin: origin,
    'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Private-Network': 'true' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Private-Network'), 'true');
  for (const blocked of ['https://wasmer.app', 'https://job-assist.wasmer.app.invalid', 'null', undefined]) {
    const response = await fetch(`${url}/health`, { headers: blocked ? { Origin: blocked } : {} });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
  }
  const write = await fetch(`${url}/health`, { method: 'POST', headers: { Origin: origin }, body: '{}' });
  assert.equal(write.status, 405);
  const unknown = await fetch(`${url}/pair/complete`, { headers: { Origin: origin } });
  assert.equal(unknown.status, 404);
  await companion.close();
  // A crash can also leave metadata behind: only a live probe proves availability.
  await assert.rejects(fetch(`${url}/health`, { headers: { Origin: origin } }));
});
