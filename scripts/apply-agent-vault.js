/* Only device metadata is written to disk. Browser sessions remain separate. */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { APPLY_AGENT_CONFIG_VERSION, normalizeApplyAgentEndpoint, parseApplyAgentToken, validateApplyAgentConfig } from './apply-agent-context.js';

const require = createRequire(import.meta.url);
const BINDING_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function keyringEntry(key) {
  const { Entry } = require('@napi-rs/keyring');
  // Linux must use a persistent desktop store, not the transient kernel keyring.
  return new Entry('InterviewIQ Apply Agent', key, { linux: { store: 'secret-service' } });
}
function entryFor({ endpoint, bindingId }, makeEntry) {
  return makeEntry(createHash('sha256').update(`${endpoint}\n${bindingId}`).digest('hex'));
}
function validReference(config) {
  return config?.vault === 'os' && config.version === APPLY_AGENT_CONFIG_VERSION &&
    typeof config.bindingId === 'string' && BINDING_ID.test(config.bindingId) &&
    Object.keys(config).every(key => ['vault', 'version', 'endpoint', 'bindingId'].includes(key));
}
export function checkVaultAvailable(makeEntry = keyringEntry) {
  try { makeEntry('availability-check').getPassword(); }
  catch { throw new Error('OS credential store is unavailable. Unlock it and try again; no plaintext fallback is used.'); }
}
export function readVaultConfig(config, makeEntry = keyringEntry) {
  if (!validReference(config)) throw new Error('Invalid apply-agent vault reference');
  const reference = { ...config, endpoint: normalizeApplyAgentEndpoint(config.endpoint) };
  let credential;
  try { credential = entryFor(reference, makeEntry).getPassword(); }
  catch { throw new Error('Could not read the OS credential store. Unlock it and restart the companion.'); }
  if (!credential) throw new Error('Agent credential is missing from the OS credential store. Pair again with --repair.');
  if (parseApplyAgentToken(credential)?.bindingId !== reference.bindingId) throw new Error('Agent credential does not match its binding');
  return { version: reference.version, endpoint: reference.endpoint, token: credential };
}
export async function saveVaultConfig(file, config, makeEntry = keyringEntry) {
  const valid = validateApplyAgentConfig(config);
  const reference = { version: valid.version, endpoint: valid.endpoint, vault: 'os', bindingId: parseApplyAgentToken(valid.token).bindingId };
  const temporary = `${file}.${randomUUID()}.tmp`;
  let entry, previous;
  try { previous = JSON.parse(readFileSync(file, 'utf8')); } catch { /* New installation or explicit repair. */ }
  try {
    entry = entryFor(reference, makeEntry);
    entry.setPassword(valid.token);
  } catch { throw new Error('Could not save the pairing to the OS credential store. Unlock it and request a new code.'); }
  try {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(temporary, `${JSON.stringify(reference, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    await rename(temporary, file);
  } catch {
    // The old config remains authoritative unless the replacement was published.
    if (!validReference(previous) || previous.bindingId !== reference.bindingId || previous.endpoint !== reference.endpoint) {
      try { entry.deletePassword(); } catch { /* Best-effort removal of an unpublished entry. */ }
    }
    throw new Error('Could not write the local pairing metadata. Check permissions and try again with a new code.');
  } finally { await rm(temporary, { force: true }).catch(() => {}); }
  if (validReference(previous) && (previous.bindingId !== reference.bindingId || previous.endpoint !== reference.endpoint)) {
    try { entryFor(previous, makeEntry).deletePassword(); } catch { /* Do not invalidate a successful repair. */ }
  }
}
