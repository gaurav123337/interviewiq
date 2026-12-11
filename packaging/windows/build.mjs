/* Build and smoke-test a Windows payload independently of the SPA. The only
   inputs are the locked npm tree, the build Node runtime and Playwright Chromium. */
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readApprovals } from './release.mjs';

const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const here = fileURLToPath(new URL('.', import.meta.url));
const stageRelease = process.argv[2] === '--stage-release';
const payloadOnly = stageRelease || process.argv.includes('--payload-only');
if (process.platform !== 'win32' || process.arch !== 'x64' || !process.versions.node.startsWith('22.')) throw new Error('Build with Windows x64 and Node 22.');
// CI uses explicit fresh destinations: never discover an EXE left by another run.
const parent = path.join(root, '.virtual-tester');
let output;
if (!payloadOnly) {
  if (process.env.INTERVIEWIQ_DEV_OUTPUT) { output = process.env.INTERVIEWIQ_DEV_OUTPUT; await mkdir(output); }
  else { await mkdir(parent, { recursive: true }); output = await mkdtemp(path.join(parent, 'windows-companion-')); }
}
// Inno Setup cannot read some deep Chromium resources from a long checkout path.
const work = stageRelease ? process.argv[3] : await mkdtemp(path.join(os.tmpdir(), 'iqc-'));
if (stageRelease) { if (!path.isAbsolute(work)) throw Error('A fresh absolute release staging directory is required'); await mkdir(work); }
if (!payloadOnly) process.once('exit', () => {
  try { rmSync(work, { recursive: true, force: true, maxRetries: 3 }); }
  catch { console.warn(`Could not remove temporary build files: ${work}`); }
});
const payload = path.join(work, 'payload');
const files = ['apply-adapters-lib.js', 'apply-agent-context.js', 'apply-agent-runtime.js', 'apply-agent-server.js',
  'apply-agent-vault.js', 'apply-browser.js', 'apply-companion.js', 'apply-engine-lib.js', 'apply-installed-setup.js',
  'apply-pair.js', 'apply-pipeline-discovery.js', 'apply-pipeline-discovery-lib.js', 'apply-pipeline-lib.js',
  'apply-pipeline-worker.js', 'apply-pipeline-worker-lib.js', 'apply-portal-adapters.js', 'job-sites-db.js', 'telegram-notify-lib.js'];
await mkdir(path.join(payload, 'scripts'), { recursive: true });
for (const file of files) await cp(path.join(root, 'scripts', file), path.join(payload, 'scripts', file));
await writeFile(path.join(payload, 'package.json'), '{"type":"module","private":true}\n');
await cp(path.join(here, 'verify-package.mjs'), path.join(payload, 'verify-package.mjs'));
if (stageRelease) {
  await readApprovals();
  const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  execFileSync(shell, ['-NoProfile', '-NonInteractive', '-File', path.join(here, 'stage-reviewed-inputs.ps1'), '-Payload', payload], { stdio: 'inherit' });
} else {
  await mkdir(path.join(payload, 'runtime'));
  await cp(process.execPath, path.join(payload, 'runtime', 'node.exe'));
  await cp(path.join(path.dirname(process.execPath), 'LICENSE'), path.join(payload, 'runtime', 'LICENSE'));

  const modules = new Set();
  const nodeModules = path.join(root, 'node_modules');
  async function stagePackage(name, from = root) {
    let parent = from;
    let source, text;
    while (path.relative(root, parent).split(path.sep)[0] !== '..') {
      source = path.join(parent, 'node_modules', name);
      text = await readFile(path.join(source, 'package.json'), 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (text) break;
      if (parent === root) throw new Error(`Runtime dependency ${name} is missing. Run npm ci first.`);
      parent = path.dirname(parent);
    }
    if (!text || modules.has(source)) return;
    modules.add(source);
    const target = path.join(payload, 'node_modules', path.relative(nodeModules, source));
    await cp(source, target, { recursive: true, filter: file => !path.relative(source, file).split(path.sep).includes('node_modules') });
    for (const dep of Object.keys(JSON.parse(text).dependencies ?? {})) await stagePackage(dep, source);
  }
  for (const name of ['playwright', 'pdf-lib', '@napi-rs/keyring', '@napi-rs/keyring-win32-x64-msvc']) await stagePackage(name);
  const browsers = path.join(payload, 'browsers');
  if (payloadOnly && process.env.INTERVIEWIQ_TEST_CHROMIUM_CACHE) {
    // Local verification can reuse the matching Playwright cache. Full builds
    // always download the pinned browser into a clean directory.
    const source = process.env.INTERVIEWIQ_TEST_CHROMIUM_CACHE;
    const manifest = JSON.parse(await readFile(path.join(payload, 'node_modules/playwright-core/browsers.json'), 'utf8'));
    for (const browser of manifest.browsers.filter(item => ['chromium', 'chromium-headless-shell', 'ffmpeg', 'winldd'].includes(item.name))) {
      const dir = `${browser.name.replaceAll('-', '_')}-${browser.revisionOverrides?.['win64'] ?? browser.revision}`;
      await cp(path.join(source, dir), path.join(browsers, dir), { recursive: true });
    }
  } else {
    execFileSync(process.execPath, [path.join(payload, 'node_modules/playwright/cli.js'), 'install', 'chromium'],
      { cwd: payload, env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsers }, stdio: 'inherit' });
  }
}
const launcher = path.join(payload, 'InterviewIQCompanion.exe');
const framework = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET/Framework64/v4.0.30319');
execFileSync(path.join(framework, 'csc.exe'), ['/nologo', '/target:winexe', '/platform:x64', '/reference:System.Windows.Forms.dll',
  '/reference:System.Drawing.dll', `/out:${launcher}`, path.join(here, 'Launcher.cs')], { stdio: 'inherit' });
if (!stageRelease) execFileSync(launcher, ['--check-package'], { cwd: work, timeout: 70_000, stdio: 'inherit' });
console.log(`Assembled Windows payload: ${payload}`);
if (!payloadOnly) {
  const iscc = process.env.INTERVIEWIQ_ISCC ?? path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Inno Setup 6/ISCC.exe');
  const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  execFileSync(iscc, ['/Qp', `/DCompanionVersion=${version}`, `/DCompanionPayload=${payload}`, `/DCompanionOutput=${output}`, path.join(here, 'Companion.iss')], { stdio: 'inherit' });
  console.log(`Unsigned test installer: ${path.join(output, 'InterviewIQ-Companion-Windows-x64.exe')}`);
}
