// Humans publish releases. This workflow only reads GitHub and writes its own run evidence.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicUrl, jsonGet, publicAsset, verifyTimestampDestination } from './release-https.mjs';

const repo = 'gaurav123337/interviewiq', prefix = 'apply-companion-v';
const assetName = 'InterviewIQ-Companion-Windows-x64.exe';
const assetUrl = tag => `https://github.com/${repo}/releases/download/${tag}/${assetName}`;
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, oid = /^[0-9a-f]{40}$/, hash = /^[0-9a-f]{64}$/, decimal = /^[1-9]\d*$/;
const positiveId = id => Number.isSafeInteger(id) && id > 0;
const envNames = ['windows-companion-signing', 'windows-companion-publication'];
const archives = ['runtime', 'modules', 'chromium', 'chromium-headless-shell', 'ffmpeg', 'winldd'];

export function checkApprovals(p, lockDigest) {
  assert.equal(p.version, 1); assert.ok(typeof p.lockSha256 === 'string' && hash.test(p.lockSha256), 'Release disabled: no independently approved lockfile pin'); assert.equal(p.lockSha256, lockDigest, 'Unapproved npm lockfile');
  assert.deepEqual(Object.keys(p.archives).sort(), [...archives].sort());
  for (const name of archives) assert.match(p.archives[name], hash, `Missing reviewed ${name} archive SHA-256`);
  for (const name of envNames) {
    const ids = p.reviewers[name];
    assert.ok(Array.isArray(ids) && ids.length && ids.every(x => typeof x === 'string' && /^(User|Team):[1-9]\d*$/.test(x)) && new Set(ids).size === ids.length, `Pin exact reviewers: ${name}`);
  }
  assert.ok(Array.isArray(p.publicationUsers) && p.publicationUsers.length && p.publicationUsers.every(positiveId), 'Pin release-owner user IDs');
  const tsa = publicUrl(p.timestampService);
  assert.ok(!tsa.search && tsa.href === p.timestampService, 'Pin the exact public RFC 3161 timestamp endpoint');
  if (p.policyWitnessOrigin !== null) { const u = publicUrl(p.policyWitnessOrigin); assert.equal(u.origin, p.policyWitnessOrigin); }
}
export async function readApprovals() {
  const p = JSON.parse(await readFile(new URL('./release-approvals.json', import.meta.url), 'utf8'));
  const lock = (await readFile(new URL('../../package-lock.json', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
  checkApprovals(p, createHash('sha256').update(lock).digest('hex')); return p;
}
export function checkContext(e, version) {
  assert.equal(e.GITHUB_REPOSITORY, repo); assert.equal(e.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.equal(e.GITHUB_REF, 'refs/heads/main'); assert.equal(e.GITHUB_REF_PROTECTED, 'true');
  assert.equal(e.GITHUB_WORKFLOW_REF, `${repo}/.github/workflows/windows-companion-release.yml@refs/heads/main`);
  assert.match(e.GITHUB_SHA, oid); assert.equal(e.GITHUB_WORKFLOW_SHA, e.GITHUB_SHA);
  assert.match(version, semver); assert.equal(e.RELEASE_TAG, prefix + version);
  for (const key of ['OWNER_APPROVED', 'REDISTRIBUTION_CONFIRMED', 'APPLY_WINDOWS_RELEASE_ENABLED', 'APPLY_WINDOWS_REDISTRIBUTION_CLEARED']) assert.equal(e[key], 'true', `Missing owner clearance: ${key}`);
  for (const key of ['GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'APPLY_WINDOWS_TAG_RULESET_ID']) assert.match(e[key], decimal);
  const subject = e.APPLY_WINDOWS_INSTALLER_PUBLISHER;
  assert.ok(typeof subject === 'string' && subject.trim() === subject && subject.length > 0 && subject.length <= 1024 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(subject));
  assert.match(e.APPLY_WINDOWS_INSTALLER_SIGNER_THUMBPRINT, /^[0-9A-F]{40}$/);
}
export function checkWitness(w, challenge, now) {
  for (const [key, value] of Object.entries(challenge)) assert.equal(w[key], value, `Unbound policy witness: ${key}`);
  const age = now - Date.parse(w.observedAt); assert.ok(age >= 0 && age <= 120000, 'Policy observation missing or stale');
  assert.deepEqual(w.tagBypassActors, []); assert.equal(w.signingAdminsCanBypass, false); assert.equal(w.publicationAdminsCanBypass, false);
}
export function checkRuleset(r, e) {
  assert.equal(String(r.id), e.APPLY_WINDOWS_TAG_RULESET_ID); assert.equal(r.source_type, 'Repository'); assert.equal(r.source, repo);
  assert.equal(r.target, 'tag'); assert.equal(r.enforcement, 'active');
  assert.deepEqual(Object.keys(r.conditions), ['ref_name']); assert.deepEqual(r.conditions.ref_name.exclude, []);
  assert.ok(r.conditions.ref_name.include.some(pattern => ['~ALL', 'refs/tags/apply-companion-v*', `refs/tags/${e.RELEASE_TAG}`].includes(pattern)));
  for (const type of ['update', 'deletion']) assert.ok(r.rules.some(rule => rule.type === type));
  assert.deepEqual(r.bypass_actors, [], 'No authoritative evidence of zero tag bypass actors');
}
export function checkEnvironment(name, environment, refs, allowed) {
  assert.equal(environment.name, name); assert.equal(environment.can_admins_bypass, false, `Unknown or enabled administrative bypass: ${name}`);
  const rules = environment.protection_rules.filter(r => r.type === 'required_reviewers');
  assert.equal(rules.length, 1); assert.equal(rules[0].prevent_self_review, true);
  const ids = rules[0].reviewers.map(r => { assert.ok(positiveId(r.reviewer?.id)); return `${r.type}:${r.reviewer.id}`; });
  assert.ok(allowed?.length); assert.deepEqual(ids.sort(), [...allowed].sort(), `Unexpected release reviewers: ${name}`);
  assert.equal(environment.deployment_branch_policy?.custom_branch_policies, true); assert.equal(environment.deployment_branch_policy.protected_branches, false);
  assert.equal(refs.total_count, 1); assert.deepEqual(refs.branch_policies.map(r => [r.name, r.type]), [['main', 'branch']]);
}
export async function checkTag(e, get) {
  const ref = await get(`/git/ref/tags/${e.RELEASE_TAG}`); assert.equal(ref.ref, `refs/tags/${e.RELEASE_TAG}`);
  let obj = ref.object; assert.match(obj.sha, oid);
  if (e.EXPECTED_TAG_OBJECT) assert.equal(obj.sha, e.EXPECTED_TAG_OBJECT, 'Tag changed during release');
  if (obj.type === 'tag') { const a = await get(`/git/tags/${obj.sha}`); assert.equal(a.tag, e.RELEASE_TAG); assert.equal(a.sha, obj.sha); obj = a.object; }
  assert.equal(obj.type, 'commit'); assert.equal(obj.sha, e.GITHUB_SHA); return ref.object.sha;
}
function checkAsset(release, tag, sha256) {
  assert.equal(release.tag_name, tag); assert.equal(release.assets.length, 1);
  const [asset] = release.assets; assert.equal(asset.name, assetName); assert.equal(asset.state, 'uploaded');
  assert.equal(asset.browser_download_url, assetUrl(tag)); assert.match(sha256, hash); assert.equal(asset.digest, `sha256:${sha256}`);
  return asset;
}
function compare(a, b) {
  const x = a.slice(prefix.length).split('.').map(BigInt), y = b.slice(prefix.length).split('.').map(BigInt);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}
export function previousRelease(releases, tag) {
  assert.ok(!releases.some(r => r.tag_name === tag), 'Release already exists; do not resume it');
  const previous = releases.filter(r => !r.draft && !r.prerelease && r.tag_name.startsWith(prefix) && semver.test(r.tag_name.slice(prefix.length))).sort((a,b) => compare(b.tag_name,a.tag_name))[0];
  if (!previous) return null;
  assert.ok(compare(previous.tag_name, tag) < 0); assert.equal(previous.immutable, true);
  checkAsset(previous, previous.tag_name, previous.assets[0]?.digest?.slice(7)); return previous;
}
export function checkCleanReports(e, reports) {
  assert.deepEqual(reports.map(r => `${r.windows}:${r.scenario}`).sort(), ['10:fresh','10:transition','11:fresh','11:transition']);
  assert.equal(new Set(reports.map(r => r.restoreId)).size, 4, 'Each case needs a separately restored desktop');
  if (e.PREVIOUS_TAG) { assert.ok(e.PREVIOUS_TAG.startsWith(prefix) && semver.test(e.PREVIOUS_TAG.slice(prefix.length))); assert.match(e.PREVIOUS_SHA256, hash); }
  else assert.equal(e.PREVIOUS_SHA256 ?? '', '');
  for (const r of reports) {
    assert.match(r.restoreId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(r.version, 2); assert.equal(r.runId,e.GITHUB_RUN_ID); assert.equal(r.runAttempt,e.GITHUB_RUN_ATTEMPT);
    assert.equal(r.commit,e.GITHUB_SHA); assert.equal(r.tag,e.RELEASE_TAG); assert.equal(r.publisher,e.APPLY_WINDOWS_INSTALLER_PUBLISHER); assert.equal(r.signerThumbprint,e.APPLY_WINDOWS_INSTALLER_SIGNER_THUMBPRINT);
    assert.ok(Number.isInteger(r.osBuild) && r.osBuild >= 10240 && (r.osBuild >= 22000) === (r.windows === '11'));
    for (const [actual,expected] of [[r.installerSha256,e.INSTALLER_SHA256],[r.launcherSha256,e.LAUNCHER_SHA256],[r.uninstallerSha256,e.UNINSTALLER_SHA256]]) { assert.match(expected,hash); assert.equal(actual,expected); }
    assert.equal(r.previousTag,e.PREVIOUS_TAG ?? ''); assert.equal(r.previousSha256,e.PREVIOUS_SHA256 ?? '');
    assert.deepEqual(r.checks, {pristine:true,defaultInstall:true,signaturesAndHashes:true,startupOff:true,bundledRuntime:true,optInShortcut:true,repairStop:true,uninstall:true,userState:true,
      ...(r.scenario === 'fresh' ? {freshCandidate:true} : {statePreserved:true,[e.PREVIOUS_TAG ? 'priorUpgrade':'sameVersionReinstall']:true})});
    assert.deepEqual(r.simulated,['pending-enrollment','stdin-stop']); assert.deepEqual(r.notRun,['interactive-tray','live-pairing',...(!e.PREVIOUS_TAG?['prior-version-upgrade']:[])]);
  }
}
export async function verifyPublic(e, release, id, sha256, download) {
  assert.equal(release.id,id); assert.equal(release.draft,false); assert.equal(release.prerelease,false); assert.equal(release.immutable,true);
  const asset = checkAsset(release,e.RELEASE_TAG,sha256), response = await download(asset.browser_download_url);
  assert.equal(response.status,200); const h = createHash('sha256'); for await (const chunk of response.body) h.update(chunk);
  assert.equal(h.digest('hex'),sha256,'Public bytes differ from signed/clean candidate');
  return {version:1,repository:repo,tag:e.RELEASE_TAG,commit:e.GITHUB_SHA,installer:assetName,sha256,publisher:e.APPLY_WINDOWS_INSTALLER_PUBLISHER,signerThumbprint:e.APPLY_WINDOWS_INSTALLER_SIGNER_THUMBPRINT,runId:e.GITHUB_RUN_ID,runAttempt:e.GITHUB_RUN_ATTEMPT};
}
// The active job window also binds published_at and the proof artifact in the existing SPA verifier.
export async function observePublication(e, policy, proofFile, api, {now = Date.now, wait = () => new Promise(r => setTimeout(r,15000)), ready, timeoutMs = 30*60000}) {
  assert.equal(e.SIGNED_PUBLISHER,e.APPLY_WINDOWS_INSTALLER_PUBLISHER); assert.equal(e.SIGNED_THUMBPRINT,e.APPLY_WINDOWS_INSTALLER_SIGNER_THUMBPRINT); assert.match(e.INSTALLER_SHA256,hash);
  const checkBaseline = list => { const prev = previousRelease(list,e.RELEASE_TAG); assert.equal(prev?.tag_name ?? '',e.PREVIOUS_TAG ?? ''); assert.equal(prev?.assets[0].digest.slice(7) ?? '',e.PREVIOUS_SHA256 ?? ''); };
  await api.checkSource(); checkBaseline(await api.list()); assert.equal(await api.immutableEnabled(),true); assert.equal(await api.byTag(),null,'Preexisting public release');
  const start=now(), end=start+timeoutMs; await ready();
  let release;
  while (now()<end) { release=await api.byTag(); if (release) break; await wait(); }
  assert.ok(release && now()<end,'No owner publication within the active job window');
  const inWindow = t => Date.parse(t)>=Math.floor(start/1000)*1000 && Date.parse(t)<=Math.min(now(),end);
  assert.ok(positiveId(release.id) && inWindow(release.published_at) && policy.publicationUsers.includes(release.author?.id),'Not the expected owner publication');
  const asset=checkAsset(release,e.RELEASE_TAG,e.INSTALLER_SHA256);
  assert.ok(positiveId(asset.id) && inWindow(asset.created_at) && policy.publicationUsers.includes(asset.uploader?.id),'Not a newly uploaded owner asset');
  const proof=await verifyPublic(e,release,release.id,e.INSTALLER_SHA256,api.download);
  await api.checkSource(); assert.equal(await api.immutableEnabled(),true); checkBaseline((await api.list()).filter(r=>r.id!==release.id));
  const current=await api.publicByTag(); assert.equal(current?.id,release.id); assert.equal(current.immutable,true);
  assert.equal(current.draft,false); assert.equal(current.prerelease,false); assert.equal(current.author?.id,release.author.id); assert.equal(current.published_at,release.published_at);
  const finalAsset=checkAsset(current,e.RELEASE_TAG,e.INSTALLER_SHA256); assert.equal(finalAsset.id,asset.id); assert.equal(finalAsset.uploader?.id,asset.uploader.id); assert.equal(finalAsset.created_at,asset.created_at);
  await writeFile(proofFile,JSON.stringify(proof)+'\n',{flag:'wx'});
}
function github(e,policy) {
  const root=`https://api.github.com/repos/${repo}`;
  async function get(route,token=e.GH_TOKEN,optional=false) {
    const headers={Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'}; if(token) headers.Authorization=`Bearer ${token}`;
    return jsonGet(root+route,{origin:'https://api.github.com',headers},{optional});
  }
  return {
    async checkSource() {
      const {version}=JSON.parse(await readFile(new URL('../../package.json',import.meta.url),'utf8')); checkContext(e,version);
      const branch=await get('/branches/main'); assert.equal(branch.protected,true); assert.equal(branch.commit.sha,e.GITHUB_SHA);
      const rule=await get(`/rulesets/${e.APPLY_WINDOWS_TAG_RULESET_ID}`);
      const settings=await Promise.all(envNames.map(async name=>{const base=`/environments/${name}`; return [await get(base),await get(base+'/deployment-branch-policies')];}));
      if(!Object.hasOwn(rule,'bypass_actors') || settings.some(([v])=>!Object.hasOwn(v,'can_admins_bypass'))) {
        assert.ok(policy.policyWitnessOrigin,'GitHub redacted bypass controls; independent policy evidence required');
        const [signingId,publicationId]=settings.map(([v])=>v.id); assert.ok(positiveId(signingId) && positiveId(publicationId) && signingId!==publicationId);
        const challenge={repository:repo,tag:e.RELEASE_TAG,commit:e.GITHUB_SHA,runId:e.GITHUB_RUN_ID,runAttempt:e.GITHUB_RUN_ATTEMPT,rulesetId:e.APPLY_WINDOWS_TAG_RULESET_ID,signingEnvironmentId:signingId,publicationEnvironmentId:publicationId,nonce:randomUUID()};
        const url=new URL('/v1/windows-release-policy',policy.policyWitnessOrigin); url.search=new URLSearchParams(challenge);
        // Authority is the separate security-owner TLS origin pinned in protected source, never a dispatch URL. No GitHub credentials or redirects.
        const w=await jsonGet(url,{origin:policy.policyWitnessOrigin,headers:{'Cache-Control':'no-store'},timeoutMs:15000},{max:16384});
        checkWitness(w,challenge,Date.now());
        if(!Object.hasOwn(rule,'bypass_actors')) rule.bypass_actors=w.tagBypassActors;
        for(const [i,[v]] of settings.entries()) if(!Object.hasOwn(v,'can_admins_bypass')) v.can_admins_bypass=i?w.publicationAdminsCanBypass:w.signingAdminsCanBypass;
      }
      checkRuleset(rule,e); settings.forEach(([v,refs],i)=>checkEnvironment(envNames[i],v,refs,policy.reviewers[envNames[i]])); return checkTag(e,get);
    },
    async list() { const all=[]; for(let page=1;;page++){const batch=await get(`/releases?per_page=100&page=${page}`); all.push(...batch); if(batch.length<100)return all;} },
    async immutableEnabled() { assert.ok(e.RELEASE_SETTINGS_TOKEN,'Read-only release settings credential required'); return (await get('/immutable-releases',e.RELEASE_SETTINGS_TOKEN)).enabled; },
    // Use the run's read token for polling (shared runner IPs have a low anonymous request limit).
    async byTag() { const r = await get(`/releases/tags/${e.RELEASE_TAG}`, e.GH_TOKEN, true); return r?.draft ? null : r; },
    publicByTag:()=>get(`/releases/tags/${e.RELEASE_TAG}`,null),
    download: publicAsset,
  };
}
if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const e=process.env, policy=await readApprovals(), api=github(e,policy);
  if(process.argv[2]==='timestamp-target') {
    await verifyTimestampDestination(e.APPLY_WINDOWS_TIMESTAMP_URL,policy.timestampService);
  } else if(process.argv[2]==='source') {
    const tagObject=await api.checkSource(), prev=previousRelease(await api.list(),e.RELEASE_TAG);
    await appendFile(e.GITHUB_OUTPUT,`tag_object=${tagObject}\nprevious_tag=${prev?.tag_name ?? ''}\nprevious_sha256=${prev?.assets[0].digest.slice(7) ?? ''}\n`);
  } else if(process.argv[2]==='clean') {
    const reports=await Promise.all(['10','11'].flatMap(os=>['fresh','transition'].map(async scenario=>JSON.parse(await readFile(path.join(e.RUNNER_TEMP,'reports',`${os}-${scenario}`,`smoke-${os}-${scenario}.json`),'utf8')))));
    checkCleanReports(e,reports); for(const r of reports) console.log(`Windows ${r.windows} ${r.scenario}:`,r.checks,'simulated:',r.simulated,'not run:',r.notRun);
  } else if(process.argv[2]==='observe') {
    await observePublication(e,policy,e.PROOF_FILE,api,{ready:async()=>{
      const msg=`OWNER CEREMONY OPEN: ${e.RELEASE_TAG}, commit ${e.GITHUB_SHA}, private candidate runs/${e.GITHUB_RUN_ID}-${e.GITHUB_RUN_ATTEMPT}/${assetName}, SHA-256 ${e.INSTALLER_SHA256}. Follow the protected runbook now. This job only reads.`;
      console.log(msg); await appendFile(e.GITHUB_STEP_SUMMARY,msg+'\n');
    }});
  } else throw Error('Expected source, clean or observe');
}
