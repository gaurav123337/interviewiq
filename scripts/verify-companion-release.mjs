#!/usr/bin/env node
/* A release URL is a selector, never evidence. Only the read-only deploy prebuild may
   resolve it; the frontend and tests do not fetch an installer, a checksum file or a URL from a proof. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, lstatSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INSTALLER, REPOSITORY, installerTag, parsePublicRelease, validPublisher } from './verify-companion-release-public.js';

const WORKFLOW = '.github/workflows/windows-companion-release.yml';
const JOBS = ['Sign Windows companion', 'Verify signed installer on clean Windows', 'Publish Windows companion'];
const MAX_ZIP = 64 * 1024;
const numberId = n => Number.isSafeInteger(n) && n > 0;
const textId = s => typeof s === 'string' && numberId(Number(s)) && String(Number(s)) === s;
const commitSha = s => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s);
const digest = s => typeof s === 'string' && /^sha256:[0-9a-f]{64}$/.test(s);
const succeeded = row => row.status === 'completed' && row.conclusion === 'success';
class GateError extends Error {}
function check(ok, reason) { if (!ok) throw new GateError(reason); }
function deployContext(env, job) {
  return env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY === REPOSITORY && env.GITHUB_REF === 'refs/heads/main'
    && env.GITHUB_REF_PROTECTED === 'true' && commitSha(env.GITHUB_SHA) && env.GITHUB_WORKFLOW_SHA === env.GITHUB_SHA
    && env.GITHUB_WORKFLOW_REF === `${REPOSITORY}/.github/workflows/deploy.yml@refs/heads/main`
    && ['push', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) && env.GITHUB_JOB === job;
}
const parse = bytes => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
function page(data, key) {
  const rows = data[key];
  check(Array.isArray(rows) && rows.length === data.total_count && rows.length <= 100, 'incomplete_metadata_page');
  return rows;
}
function one(rows, name) {
  const matches = rows.filter(row => row.name === name);
  check(matches.length === 1, 'missing_or_ambiguous_evidence');
  return matches[0];
}
function taggedCommit(json, tag) {
  const ref = json(`git/ref/tags/${tag}`);
  check(ref.ref === `refs/tags/${tag}` && commitSha(ref.object?.sha), 'untrusted_tag');
  let target = ref.object;
  if (target.type === 'tag') {
    const annotated = json(`git/tags/${target.sha}`);
    check(annotated.sha === target.sha && annotated.tag === tag, 'untrusted_tag');
    target = annotated.object;
  }
  check(target?.type === 'commit' && commitSha(target.sha), 'untrusted_tag');
  return target.sha;
}
function readProof(zip) {
  // zipfile is part of the hosted runner's Python stdlib. -I excludes the working directory,
  // user site and PYTHONPATH; no archive member becomes a file, module or argument.
  const helper = fileURLToPath(new URL('./verify-companion-release-proof.py', import.meta.url));
  try {
    return parse(execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', helper], {
      input: zip, stdio: ['pipe', 'pipe', 'pipe'], timeout: 5000, maxBuffer: 16 * 1024, windowsHide: true,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    }));
  } catch { throw new GateError('invalid_proof_archive'); }
}
function githubGet(route, maxBuffer) {
  check(process.env.GH_TOKEN, 'missing_read_token');
  // gh handles GitHub's short-lived archive-storage redirect. No API host, pagination URL,
  // archive URL or asset URL supplied in config/API JSON is ever used as a request target.
  return execFileSync('gh', ['api', '--hostname', 'github.com', '--method', 'GET', '-H', 'X-GitHub-Api-Version: 2022-11-28',
    `repos/${REPOSITORY}/${route}`], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000, maxBuffer,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, GH_TOKEN: process.env.GH_TOKEN, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' } });
}
export function verifyCompanionRelease(env, get = githubGet) {
  const url = env.APPLY_WINDOWS_INSTALLER_URL;
  if (!url) return null;
  const tag = installerTag(url), runId = env.APPLY_WINDOWS_INSTALLER_RUN_ID, attempt = env.APPLY_WINDOWS_INSTALLER_RUN_ATTEMPT;
  const publisher = env.APPLY_WINDOWS_INSTALLER_PUBLISHER, thumb = env.APPLY_WINDOWS_INSTALLER_SIGNER_THUMBPRINT;
  check(deployContext(env, 'companion-release'), 'untrusted_consumer_context');
  check(tag && textId(runId) && textId(attempt) && validPublisher(publisher) && typeof thumb === 'string' && /^[A-F0-9]{40}$/.test(thumb), 'invalid_owner_configuration');
  const json = route => parse(get(route, 2 * 1024 * 1024));
  const base = `actions/runs/${runId}`, exactAttempt = `${base}/attempts/${attempt}`, run = json(exactAttempt);
  const commit = run.head_sha, repo = run.repository;
  check(run.id === Number(runId) && run.run_attempt === Number(attempt) && run.path === WORKFLOW && run.event === 'workflow_dispatch'
    && run.head_branch === 'main' && commitSha(commit) && succeeded(run) && repo?.full_name === REPOSITORY && numberId(repo.id)
    && repo.private === false && repo.fork === false && run.head_repository?.full_name === REPOSITORY && run.head_repository.id === repo.id, 'untrusted_release_run');
  const main = json('branches/main');
  check(main.name === 'main' && main.protected === true && commitSha(main.commit?.sha) && taggedCommit(json, tag) === commit, 'untrusted_release_ref');
  // An older signed release remains usable after unrelated frontend pushes. Its commit must
  // still be an ancestor of the current protected main, not just the target of a similarly named tag.
  if (main.commit.sha !== commit) {
    const compare = json(`compare/${commit}...${main.commit.sha}?per_page=1`);
    check(compare.status === 'ahead' && compare.merge_base_commit?.sha === commit, 'release_not_on_main');
  }
  const jobs = page(json(`${exactAttempt}/jobs?per_page=100`), 'jobs');
  const successful = JOBS.map(name => {
    const job = one(jobs, name);
    check(numberId(job.id) && job.run_id === run.id && job.run_attempt === run.run_attempt && job.head_sha === commit
      && job.head_branch === 'main' && succeeded(job), 'release_job_not_verified');
    return job;
  });
  const publish = successful[2];
  const duringPublish = time => Date.parse(time) >= Date.parse(publish.started_at) && Date.parse(time) <= Date.parse(publish.completed_at);
  const artifact = one(page(json(`${base}/artifacts?per_page=100`), 'artifacts'), `companion-release-proof-${runId}-${attempt}`);
  const origin = artifact.workflow_run;
  check(numberId(artifact.id) && artifact.expired === false && numberId(artifact.size_in_bytes) && artifact.size_in_bytes <= MAX_ZIP
    && digest(artifact.digest) && duringPublish(artifact.created_at) && origin?.id === run.id && origin.head_sha === commit
    && origin.head_branch === 'main' && origin.repository_id === repo.id && origin.head_repository_id === repo.id, 'untrusted_proof_artifact');
  const release = json(`releases/tags/${tag}`);
  check(numberId(release.id) && release.tag_name === tag && release.draft === false && release.prerelease === false && release.immutable === true
    && duringPublish(release.published_at) && Array.isArray(release.assets), 'not_an_immutable_publication');
  const asset = one(release.assets, INSTALLER);
  check(numberId(asset.id) && asset.state === 'uploaded' && numberId(asset.size) && asset.browser_download_url === url && digest(asset.digest)
    && asset.url === `https://api.github.com/repos/${REPOSITORY}/releases/assets/${asset.id}`, 'untrusted_release_asset');
  const zip = get(`actions/artifacts/${artifact.id}/zip`, MAX_ZIP);
  check(zip.length === artifact.size_in_bytes && `sha256:${createHash('sha256').update(zip).digest('hex')}` === artifact.digest, 'proof_archive_digest_mismatch');
  const proof = readProof(zip), sha256 = asset.digest.slice(7);
  check(proof?.version === 1 && proof.repository === REPOSITORY && proof.tag === tag && proof.commit === commit && proof.installer === INSTALLER
    && proof.runId === runId && proof.runAttempt === attempt && proof.sha256 === sha256 && proof.publisher === publisher
    && proof.signerThumbprint === thumb, 'proof_does_not_match_publication_or_signer');
  return { tag, url, sha256, publisher };
}

// Only the protected workflow writes this attempt-specific runner-temp handoff from its
// read-only job output. A local/PR build, .env file, URL or caller-supplied ready JSON cannot opt in.
export function readCompanionBuildManifest(env) {
  if (!deployContext(env, 'build-and-deploy') || !env.RUNNER_TEMP || !isAbsolute(env.RUNNER_TEMP)
      || !textId(env.GITHUB_RUN_ID) || !textId(env.GITHUB_RUN_ATTEMPT)) return null;
  try {
    const file = join(env.RUNNER_TEMP, `companion-release-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}.json`), stat = lstatSync(file);
    return stat.isFile() && stat.size <= 4096 ? parsePublicRelease(readFileSync(file, 'utf8')) : null;
  } catch { return null; }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const manifest = verifyCompanionRelease(process.env);
    if (manifest) {
      appendFileSync(process.env.GITHUB_OUTPUT, `manifest=${JSON.stringify(manifest)}\n`);
      console.log('Verified the pinned Windows companion publication.');
    } else console.log('No Windows release configured; using manual setup.');
  } catch (error) {
    // Never log exceptions/response bodies from gh, temporary storage URLs, proof contents or input values.
    console.warn(`::warning title=Windows companion::Installer withheld (${error instanceof GateError ? error.message : 'unavailable_evidence'}); using manual setup.`);
    process.exitCode = 1;
  }
}
