#!/usr/bin/env node
/* One local launcher for discovery, interactive pairing and the existing worker. */
import os from 'node:os';
import { spawn } from 'node:child_process';
import { enrollInstalledCompanion } from './apply-installed-setup.js';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveApplyAgentDataRoot } from './apply-agent-context.js';
import { getApplyAgentRuntimeContext } from './apply-agent-runtime.js';
import { startApplyAgentServer } from './apply-agent-server.js';
import { pairMachine } from './apply-pair.js';
import { main as runWorker } from './apply-pipeline-worker.js';

export async function main(argv = process.argv, env = process.env) {
  const args = argv.slice(2);
  if (args.includes('--help')) {
    console.log('Usage: npm run apply:companion -- [--repair]\nUse --repair only when replacing this computer’s local pairing.');
    return;
  }
  const installed = args.includes('--installed');
  const launcher = env.INTERVIEWIQ_COMPANION_LAUNCHER;
  if (installed && (process.platform !== 'win32' || !launcher || !path.isAbsolute(launcher) || env.INTERVIEWIQ_APPLY_AGENT_CONFIG)) {
    throw new Error('Open InterviewIQ Companion from the Windows Start menu.');
  }
  if (args.some(arg => arg !== '--repair' && arg !== '--installed') || env.INTERVIEWIQ_LEGACY_OWNER === '1' || env.INTERVIEWIQ_LEGACY_DATA_ROOT) {
    throw new Error('Use a paired companion terminal without legacy-owner options. See --help.');
  }
  const repair = args.includes('--repair');
  if (Object.keys(env).some(key => /^INTERVIEWIQ_APPLY_(?:SYNTHETIC|FIXTURE_)/i.test(key))) {
    throw new Error('The companion does not run with synthetic fixture options.');
  }
  const dataRoot = resolveApplyAgentDataRoot({ env, home: os.homedir() });
  if (repair && env.INTERVIEWIQ_APPLY_AGENT_CONFIG) throw new Error('Unset the custom agent config before repairing the default binding.');
  const server = await startApplyAgentServer({ dataRoot });
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  if (installed) { process.stdin.once('data', stop); process.stdin.once('end', stop); process.stdin.resume(); }
  let revoked = false;
  try {
    console.log(`InterviewIQ companion listening locally on port ${server.port}.`);
    let needsPair = repair;
    let replaces;
    if (!needsPair || installed) {
      try {
        const runtime = getApplyAgentRuntimeContext({ argv, env });
        if (installed && repair) replaces = runtime.bindingId;
        if (existsSync(path.join(runtime.stateRoot, 'browser-owner.json'))) {
          throw new Error('A previous worker still owns the browser profile. Close it or recover its stale owner marker before restarting. Do not pair again.');
        }
      } catch (error) {
        if (error.code !== 'APPLY_AGENT_UNPAIRED' || env.INTERVIEWIQ_APPLY_AGENT_CONFIG) throw error;
        needsPair = true;
      }
    }
    if (needsPair) {
      if (installed) {
        await enrollInstalledCompanion({ dataRoot, replaces, signal: shutdown.signal, reveal: id => {
          // The launcher only receives a public approval ID, never a bearer credential.
          return new Promise((resolve, reject) => {
            const popup = spawn(launcher, ['--show-approval', id], { stdio: 'ignore', windowsHide: true });
            popup.once('spawn', () => { popup.unref(); resolve(); });
            popup.once('error', () => reject(new Error('Could not open the companion approval window.')));
          });
        } });
      } else {
        if (repair) console.log('Stop any old worker and verify the old binding is revoked in Jobs before exchanging a code. This command does not revoke it.');
        console.log('In Jobs → Your personal agent, create a code and paste it here.');
        await pairMachine({ dataRoot });
        console.log('Paired. In Jobs, select Refresh agents and choose this computer.');
      }
    }
    if (!shutdown.signal.aborted) await runWorker(argv, env, event => { if (event.status === 'revoked') revoked = true; }, shutdown.signal);
  } catch (error) {
    if (!shutdown.signal.aborted) throw error;
  } finally {
    if (installed) { process.stdin.removeListener('data', stop); process.stdin.removeListener('end', stop); process.stdin.pause(); }
    await server.close();
  }
  if (revoked && !shutdown.signal.aborted) throw new Error(installed
    ? 'The cloud rejected the pairing or its access. Check it in Jobs. If revoked, open InterviewIQ Companion (Repair) from Start.'
    : 'The cloud rejected this binding or its access. Check the binding in Jobs. If it was revoked, use npm run apply:companion -- --repair.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
