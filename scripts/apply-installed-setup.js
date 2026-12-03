/* Native enrollment: the browser approves a request ID, never a device token. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import { APPLY_AGENT_CONFIG_VERSION, DEFAULT_APPLY_AGENT_ENDPOINT, applyAgentConfigPath } from './apply-agent-context.js';
import { checkVaultAvailable, saveVaultConfig } from './apply-agent-vault.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function enrollInstalledCompanion({ dataRoot, replaces, reveal, fetchImpl = fetch,
  wait = delay, save = saveVaultConfig, verifyVault = checkVaultAvailable, now = Date.now, signal }) {
  verifyVault();
  const bindingId = randomUUID();
  const secret = randomBytes(32).toString('base64url');
  const token = `aiq1_${bindingId}.${secret}`;
  const endpoint = DEFAULT_APPLY_AGENT_ENDPOINT;
  async function setup(operation, args, nativeToken) {
    signal?.throwIfAborted();
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
        headers: { 'Content-Type': 'application/json', ...(nativeToken ? { Authorization: `Bearer ${nativeToken}` } : {}) },
        body: JSON.stringify({ operation, ...args }),
      });
    } catch { return null; }
    if (response.status === 404) throw new Error('This approval expired or is unavailable. Close the setup tab and open InterviewIQ Companion again.');
    if (response.status === 429 || response.status >= 500) return null;
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.ok || !body.setup) throw new Error('The app could not verify this setup request. Open InterviewIQ Companion again.');
    return body.setup;
  }

  const request = await setup('setup.begin', {
    bindingId, hash: createHash('sha256').update(secret).digest('hex'), label: os.hostname(), ...(replaces ? { replaces } : {}),
  });
  const expiry = Math.min(now() + 5 * 60_000, Date.parse(request?.expiresAt));
  if (!ID.test(request?.id ?? '') || !Number.isFinite(expiry) || expiry <= now()) {
    throw new Error('Online companion setup is unavailable. Try again shortly.');
  }
  await reveal(request.id);
  while (now() < expiry) {
    const result = await setup('setup.finish', { id: request.id }, token);
    if (result?.bindingId) {
      if (result.bindingId !== bindingId) throw new Error('The approved device did not match this installation.');
      try { await save(applyAgentConfigPath(dataRoot), { version: APPLY_AGENT_CONFIG_VERSION, endpoint, token }); }
      catch { throw new Error(`The pairing could not be saved. In Jobs, revoke the new device ending in ${bindingId.slice(-8)} and try again.`); }
      return bindingId;
    }
    await wait(3000, undefined, { signal });
  }
  throw new Error('The approval window expired. Open InterviewIQ Companion again to retry.');
}
