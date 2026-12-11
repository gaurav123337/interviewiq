/* Offline only. All IDs, certificate identities, ZIP contents and release bytes below are
   synthetic. The fake API has no default transport and has no installer-byte endpoint. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const repo = 'gaurav123337/interviewiq', tag = 'apply-companion-v4.3.2', filename = 'InterviewIQ-Companion-Windows-x64.exe';
const url = `https://github.com/${repo}/releases/download/${tag}/${filename}`;
const commit = 'a'.repeat(40), newer = 'b'.repeat(40), subject = 'CN=Synthetic Fixture Only, O=Not a Real Publisher', thumb = 'AB'.repeat(20);
const hash = data => createHash('sha256').update(data).digest('hex');
const sha256 = hash('synthetic fixture: not an executable');
const env = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: repo, GITHUB_REF: 'refs/heads/main', GITHUB_REF_PROTECTED: 'true',
  GITHUB_WORKFLOW_REF: `${repo}/.github/workflows/deploy.yml@refs/heads/main`, GITHUB_EVENT_NAME: 'push', GITHUB_JOB: 'companion-release',
  GITHUB_RUN_ID: '855', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: newer, GITHUB_WORKFLOW_SHA: newer, APPLY_WINDOWS_INSTALLER_URL: url, APPLY_WINDOWS_INSTALLER_RUN_ID: '731',
  APPLY_WINDOWS_INSTALLER_RUN_ATTEMPT: '2', APPLY_WINDOWS_INSTALLER_PUBLISHER: subject, APPLY_WINDOWS_INSTALLER_SIGNER_THUMBPRINT: thumb };
const proof = { version: 1, repository: repo, tag, commit, installer: filename, sha256, publisher: subject, signerThumbprint: thumb, runId: '731', runAttempt: '2' };
const result = { tag, url, sha256, publisher: subject };
const attempt = 'actions/runs/731/attempts/2', jobsKey = `${attempt}/jobs?per_page=100`, artifactsKey = 'actions/runs/731/artifacts?per_page=100';
const assetKey = `releases/tags/${tag}`, refKey = `git/ref/tags/${tag}`, zipKey = 'actions/artifacts/990/zip';
const compareKey = `compare/${commit}...${newer}?per_page=1`;
function pack(entries) {
  return execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-c', [
    'import io,json,sys,zipfile', 'buf=io.BytesIO()', 'with zipfile.ZipFile(buf,"w",zipfile.ZIP_DEFLATED) as z:',
    ' for name,body in json.load(sys.stdin): z.writestr(name,body)', 'sys.stdout.buffer.write(buf.getvalue())',
  ].join('\n')], { input: JSON.stringify(entries) });
}
const originalZip = pack([['companion-release.json', JSON.stringify(proof)]]);
function fixture() {
  const repository = { id: 91, full_name: repo, private: false, fork: false };
  const run = { id: 731, run_attempt: 2, head_branch: 'main', head_sha: commit, event: 'workflow_dispatch',
    path: '.github/workflows/windows-companion-release.yml', repository, head_repository: { ...repository }, status: 'completed', conclusion: 'success' };
  const jobs = ['Sign Windows companion', 'Verify signed installer on clean Windows', 'Publish Windows companion'].map((name, n) => ({ name, id: n + 20,
    run_id: 731, run_attempt: 2, head_sha: commit, head_branch: 'main', status: 'completed', conclusion: 'success',
    started_at: `2026-01-01T00:0${n * 2}:00Z`, completed_at: `2026-01-01T00:0${n * 2 + 1}:59Z` }));
  const artifact = { id: 990, name: 'companion-release-proof-731-2', expired: false, size_in_bytes: originalZip.length,
    digest: `sha256:${hash(originalZip)}`, created_at: '2026-01-01T00:05:10Z',
    workflow_run: { id: 731, head_sha: commit, head_branch: 'main', repository_id: 91, head_repository_id: 91 } };
  const asset = { id: 554, name: filename, state: 'uploaded', digest: `sha256:${sha256}`, size: 42,
    url: `https://api.github.com/repos/${repo}/releases/assets/554`, browser_download_url: url };
  const release = { id: 200, tag_name: tag, target_commitish: commit, draft: false, prerelease: false, immutable: true,
    published_at: '2026-01-01T00:05:00Z', assets: [asset] };
  const routes = { [attempt]: run, [jobsKey]: { total_count: 3, jobs }, [artifactsKey]: { total_count: 1, artifacts: [artifact] },
    'branches/main': { name: 'main', protected: true, commit: { sha: newer } }, [compareKey]: { status: 'ahead', merge_base_commit: { sha: commit } },
    [refKey]: { ref: `refs/tags/${tag}`, object: { type: 'commit', sha: commit } }, [assetKey]: release, [zipKey]: originalZip };
  const calls = [];
  const get = route => { calls.push(route); assert(Object.hasOwn(routes, route), `unexpected API path: ${route}`);
    return Buffer.isBuffer(routes[route]) ? routes[route] : Buffer.from(JSON.stringify(routes[route])); };
  return { routes, calls, get, run, jobs, artifact, asset, release, setZip(zip) {
    routes[zipKey] = zip; artifact.size_in_bytes = zip.length; artifact.digest = `sha256:${hash(zip)}`;
  } };
}
const verifier = () => import('./verify-companion-release.mjs');

test('deploy never passes a configured URL or ready flag to the SPA', () => {
  const deploy = readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8');
  assert(!deploy.includes('VITE_APPLY_WINDOWS_INSTALLER_URL'), 'legacy URL-only build gate is still wired');
  const job = /\n  companion-release:\r?\n([\s\S]+?)\r?\n  build-and-deploy:/.exec(deploy)?.[1];
  assert(job && job.includes('actions: read') && job.includes('contents: read') && !job.includes(': write'));
  assert(!job.includes('secrets.') && job.includes('persist-credentials: false') && job.includes('github.ref_protected'));
  assert.match(job, /^    if: .*vars\.APPLY_WINDOWS_INSTALLER_URL != ''/m, 'an unset selector should skip the entire optional job');
  assert.match(deploy, /!cancelled\(\).*needs\.pipeline-sql\.result == 'success'.*needs\.pipeline-worker-sql\.result == 'success'/,
    'skipping the optional job must preserve both mandatory SQL gates');
  assert.match(deploy, /needs\.companion-release\.outputs\.manifest/);
  assert.match(deploy, /trap .*EXIT[\s\S]*?npm run build/, 'the verified handoff must not leak into later fixture builds');
});
test('a complete synthetic publication yields only the public fields, never fetching installer bytes', async () => {
  const { verifyCompanionRelease } = await verifier(), f = fixture();
  assert.deepEqual(verifyCompanionRelease(env, f.get), result);
  assert.deepEqual(f.calls.toSorted(), Object.keys(f.routes).toSorted());
  const annotated = 'c'.repeat(40);
  f.routes[refKey].object = { type: 'tag', sha: annotated };
  f.routes[`git/tags/${annotated}`] = { sha: annotated, tag, object: { type: 'commit', sha: commit } };
  assert.deepEqual(verifyCompanionRelease(env, f.get), result);
});
test('no installer, malformed/fork URLs, absent approvals and untrusted build refs never request data', async () => {
  const { verifyCompanionRelease } = await verifier(); let calls = 0; const never = () => { calls++; throw Error('unexpected API request'); };
  assert.equal(verifyCompanionRelease({ ...env, APPLY_WINDOWS_INSTALLER_URL: '' }, never), null);
  const cases = [ { GITHUB_REPOSITORY: 'fork/interviewiq' }, { GITHUB_EVENT_NAME: 'pull_request_target' }, { GITHUB_REF_PROTECTED: 'false' },
    { GITHUB_REF: 'refs/tags/main' }, { GITHUB_WORKFLOW_SHA: commit }, { GITHUB_WORKFLOW_REF: `${repo}/.github/workflows/other.yml@refs/heads/main` }, { GITHUB_JOB: 'other' },
    { APPLY_WINDOWS_INSTALLER_RUN_ID: '../another-repo' }, { APPLY_WINDOWS_INSTALLER_RUN_ATTEMPT: '02' },
    { APPLY_WINDOWS_INSTALLER_PUBLISHER: '' }, { APPLY_WINDOWS_INSTALLER_PUBLISHER: 'CN=Fixture\nextra=1' },
    { APPLY_WINDOWS_INSTALLER_SIGNER_THUMBPRINT: '' }, { APPLY_WINDOWS_INSTALLER_SIGNER_THUMBPRINT: thumb.toLowerCase() },
    ...[url.replace(repo, 'fork/interviewiq'), url.replace(tag, 'latest'), url.replace(filename, 'Unsigned.exe'), url + '?source=x',
      url + '#next', url + '\n', url.replace('https:', 'http:'), 'https://github.com.evil.test/download'].map(value => ({ APPLY_WINDOWS_INSTALLER_URL: value })) ];
  for (const change of cases) assert.throws(() => verifyCompanionRelease({ ...env, ...change }, never));
  assert.equal(calls, 0);
});
test('requires the protected main commit, exact dispatcher workflow and all three successful jobs on the same attempt', async () => {
  const { verifyCompanionRelease } = await verifier();
  const cases = [ f => f.run.repository.full_name = 'other/interviewiq', f => f.run.head_repository.id++, f => f.run.repository.private = true,
    f => f.run.head_repository.full_name = 'fork/interviewiq', f => f.run.event = 'pull_request', f => f.run.path = '.github/workflows/windows-companion.yml',
    f => f.run.status = 'in_progress', f => f.run.conclusion = 'failure', f => f.run.head_branch = 'feature', f => f.run.run_attempt--,
    f => f.run.id++, f => f.run.head_sha = newer, f => f.routes['branches/main'].protected = false,
    f => f.routes[compareKey].merge_base_commit.sha = newer, f => f.routes[compareKey].status = 'diverged',
    f => f.routes[refKey].ref = 'refs/heads/main', f => f.routes[refKey].object.sha = newer, f => f.routes[refKey].object.type = 'tree',
    f => f.jobs[0].conclusion = 'skipped', f => f.jobs[1].name = 'Unsigned smoke test', f => f.jobs[2].conclusion = 'failure',
    f => f.jobs[0].run_id++, f => f.jobs[1].run_attempt--, f => f.jobs[2].head_sha = newer,
    f => { f.jobs.push({ ...f.jobs[1] }); f.routes[jobsKey].total_count++; }, f => f.routes[jobsKey].total_count = 105 ];
  for (const change of cases) { const f = fixture(); change(f); assert.throws(() => verifyCompanionRelease(env, f.get), String(change)); }
});
test('rejects unrelated, expired, ambiguous, substituted or oversized proof artifacts', async () => {
  const { verifyCompanionRelease } = await verifier();
  const cases = [ f => f.artifact.name = 'companion-release-proof-731-1', f => f.artifact.id = '../assets/554', f => f.artifact.expired = true,
    f => f.artifact.workflow_run.id++, f => f.artifact.workflow_run.head_sha = newer, f => f.artifact.workflow_run.repository_id++,
    f => f.artifact.workflow_run.head_repository_id++, f => f.artifact.workflow_run.head_branch = 'feature', f => f.artifact.digest = null,
    f => f.artifact.digest = `sha256:${sha256}`, f => f.artifact.created_at = '2025-12-31T00:00:00Z',
    f => f.artifact.size_in_bytes = 5_000_000, f => f.artifact.size_in_bytes++, f => f.routes[zipKey] = Buffer.from('replaced zip'),
    f => { f.routes[artifactsKey].artifacts.push({ ...f.artifact, id: 991 }); f.routes[artifactsKey].total_count++; } ];
  for (const change of cases) { const f = fixture(); change(f); assert.throws(() => verifyCompanionRelease(env, f.get), String(change)); }
  for (const entries of [[['../companion-release.json', JSON.stringify(proof)]], [['companion-release.json', 'x'.repeat(65_536)]],
    [['companion-release.json', JSON.stringify(proof)], ['other', 'no']], [['companion-release.json', '{"ready":true}']]]) {
    const f = fixture(); f.setZip(pack(entries)); assert.throws(() => verifyCompanionRelease(env, f.get));
  }
});
test('published immutable version, exact asset, GitHub digest and owner-approved signer are independently mandatory', async () => {
  const { verifyCompanionRelease } = await verifier();
  const cases = [ f => f.release.draft = true, f => f.release.prerelease = true, f => f.release.immutable = false, f => delete f.release.immutable,
    f => f.release.tag_name = 'apply-companion-v1.0.0', f => f.release.published_at = '2025-12-31T00:00:00Z', f => f.asset.id = 0,
    f => f.asset.state = 'new', f => f.asset.name = 'Other.exe', f => f.asset.size = 0, f => f.asset.browser_download_url = url + '?other',
    f => f.asset.url = 'https://api.github.com/repos/fork/other/releases/assets/554', f => f.asset.digest = null,
    f => f.asset.digest = `sha256:${'0'.repeat(64)}`, f => f.release.assets.push({ ...f.asset, id: 555 }) ];
  for (const change of cases) { const f = fixture(); change(f); assert.throws(() => verifyCompanionRelease(env, f.get), String(change)); }
  for (const change of [{ version: 2 }, { repository: 'fork/interviewiq' }, { tag: 'latest' }, { commit: newer }, { installer: 'Unsigned.exe' },
    { runId: 731 }, { runAttempt: 2 }, { runAttempt: '1' }, { publisher: subject.toLowerCase() }, { signerThumbprint: 'CC'.repeat(20) },
    { sha256: '0'.repeat(64) }, { sha256: sha256.toUpperCase() }]) {
    const f = fixture(); f.setZip(pack([['companion-release.json', JSON.stringify({ ...proof, ...change })]]));
    assert.throws(() => verifyCompanionRelease(env, f.get), JSON.stringify(change));
  }
});
test('Vite consumes only this deploy attempt’s private handoff, never an environment-provided URL/manifest', async () => {
  const { readCompanionBuildManifest } = await verifier(), dir = mkdtempSync(join(tmpdir(), 'iq-companion-gate-'));
  try {
    const build = { ...env, RUNNER_TEMP: dir, GITHUB_JOB: 'build-and-deploy', VITE_APPLY_WINDOWS_INSTALLER_URL: url,
      VITE_APPLY_WINDOWS_INSTALLER_READY: 'true', VITE_APPLY_WINDOWS_INSTALLER_MANIFEST: JSON.stringify(result) };
    assert.equal(readCompanionBuildManifest(build), null);
    const file = join(dir, 'companion-release-855-1.json'); writeFileSync(file, JSON.stringify(result));
    assert.deepEqual(readCompanionBuildManifest(build), result);
    for (const change of [{ GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_REPOSITORY: 'fork/interviewiq' }, { GITHUB_JOB: 'test' },
      { GITHUB_REF_PROTECTED: 'false' }, { GITHUB_RUN_ATTEMPT: '2' }]) assert.equal(readCompanionBuildManifest({ ...build, ...change }), null);
    writeFileSync(file, JSON.stringify({ ready: true, url })); assert.equal(readCompanionBuildManifest(build), null);
    writeFileSync(file, 'bad json'); assert.equal(readCompanionBuildManifest(build), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
