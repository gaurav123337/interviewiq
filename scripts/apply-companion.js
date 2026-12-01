#!/usr/bin/env node
/* One local launcher for discovery, interactive pairing and the existing worker. */
import os from 'node:os';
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
  if (args.some(arg => arg !== '--repair') || env.INTERVIEWIQ_LEGACY_OWNER === '1' || env.INTERVIEWIQ_LEGACY_DATA_ROOT) {
    throw new Error('Use a paired companion terminal without legacy-owner options. See --help.');
  }
  const repair = args.includes('--repair');
  if (Object.keys(env).some(key => /^INTERVIEWIQ_APPLY_(?:SYNTHETIC|FIXTURE_)/i.test(key))) {
    throw new Error('The companion does not run with synthetic fixture options.');
  }
  const dataRoot = resolveApplyAgentDataRoot({ env, home: os.homedir() });
  if (repair && env.INTERVIEWIQ_APPLY_AGENT_CONFIG) throw new Error('Unset the custom agent config before repairing the default binding.');
  const server = await startApplyAgentServer({ dataRoot });
  let revoked = false;
  try {
    console.log(`InterviewIQ companion listening locally on port ${server.port}.`);
    let needsPair = repair;
    if (!needsPair) {
      try {
        const runtime = getApplyAgentRuntimeContext({ argv, env });
        if (existsSync(path.join(runtime.stateRoot, 'browser-owner.json'))) {
          throw new Error('A previous worker still owns the browser profile. Close it or recover its stale owner marker before restarting. Do not pair again.');
        }
      }
      catch (error) {
        if (error.code !== 'APPLY_AGENT_UNPAIRED' || env.INTERVIEWIQ_APPLY_AGENT_CONFIG) throw error;
        needsPair = true;
      }
    }
    if (needsPair) {
      if (repair) console.log('Stop any old worker and verify the old binding is revoked in Jobs before exchanging a code. This command does not revoke it.');
      console.log('In Jobs → Your personal agent, create a code and paste it here.');
      await pairMachine({ dataRoot });
      console.log('Paired. In Jobs, select Refresh agents and choose this computer.');
    }
    await runWorker(argv, env, event => { if (event.status === 'revoked') revoked = true; });
  } finally {
    await server.close();
  }
  if (revoked) throw new Error('The cloud rejected this binding or its access. Check the binding in Jobs. If it was revoked, use npm run apply:companion -- --repair.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
