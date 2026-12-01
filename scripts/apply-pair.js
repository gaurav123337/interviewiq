#!/usr/bin/env node
/* Exchange a short-lived pairing code from the terminal, never the browser. */
import { chmod, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { APPLY_AGENT_CONFIG_VERSION, DEFAULT_APPLY_AGENT_ENDPOINT, applyAgentConfigPath,
  createApplyAgentContext, normalizeApplyAgentEndpoint, resolveApplyAgentDataRoot } from './apply-agent-context.js';
import { checkVaultAvailable, saveVaultConfig } from './apply-agent-vault.js';

async function promptCode() {
  if (!process.stdin.isTTY) throw new Error('Open a terminal to enter the one-time pairing code interactively.');
  const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
  try { return (await terminal.question('One-time pairing code: ')).trim(); }
  finally { terminal.close(); }
}

export async function pairMachine({ endpoint = DEFAULT_APPLY_AGENT_ENDPOINT, label = os.hostname(),
  dataRoot = resolveApplyAgentDataRoot({ env: process.env, home: os.homedir() }), readCode = promptCode } = {}) {
  const target = normalizeApplyAgentEndpoint(endpoint);
  checkVaultAvailable();
  const code = (await readCode()).trim();
  if (!code) throw new Error('Pairing code is required');
  const name = (label || '').trim().slice(0, 80) || 'Paired agent';
  let response;
  try {
    response = await fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'InterviewIQ-Apply-Agent/1' },
      body: JSON.stringify({ operation: 'pair.exchange', code, label: name }),
      signal: AbortSignal.timeout(20_000),
      redirect: 'error', // Never forward a pairing code to another host.
    });
  } catch { throw new Error('Could not reach the apply-agent endpoint'); }

  const payload = await response.json().catch(() => null);
  if (payload?.error === 'invalid_or_expired_pairing_code') throw new Error('Pairing code is invalid, expired or already used. Create a new code in Jobs.');
  if (!response.ok || payload?.ok !== true || typeof payload.token !== 'string') throw new Error(`Pairing failed (HTTP ${response.status}).`);

  const config = { version: APPLY_AGENT_CONFIG_VERSION, endpoint: target, token: payload.token };
  const context = createApplyAgentContext(config, dataRoot);
  if (context.bindingId !== payload.binding?.id) throw new Error('Pairing response did not match the device credential');
  const configFile = applyAgentConfigPath(dataRoot);
  try {
    await mkdir(context.stateRoot, { recursive: true, mode: 0o700 });
    await chmod(context.stateRoot, 0o700).catch(() => {});
    await saveVaultConfig(configFile, config);
  } catch (error) {
    throw new Error(`The code was used, but local pairing could not be saved. In Jobs, revoke the new binding ending in ${context.bindingId.slice(-8)} before trying again. ${error.message}`);
  }
  return { ok: true, binding_id: context.bindingId, config_path: configFile, state_root: context.stateRoot };
}

async function main(argv = process.argv.slice(2)) {
  const options = {};
  let json = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      console.log('Usage: npm run apply:pair -- [--endpoint URL] [--label NAME] [--json]\nCreate a pairing code in Jobs and paste it at the terminal prompt.');
      return;
    }
    if (arg === '--endpoint') options.endpoint = argv[++index] ?? '';
    else if (arg === '--label') options.label = argv[++index] ?? '';
    else if (arg === '--json') json = true;
    else throw new Error('Unknown pairing option. Enter the pairing code at the prompt, not on the command line.');
  }
  const result = await pairMachine(options);
  if (json) console.log(JSON.stringify(result));
  else console.log('Paired. The device credential is in your OS credential store. Refresh agents in Jobs.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
