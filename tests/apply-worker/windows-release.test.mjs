import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, mkdir, copyFile, symlink } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const impl = () => import('../../packaging/windows/release.mjs');
const repo = 'gaurav123337/interviewiq';
const tag = 'apply-companion-v1.2.3';
const sha = 'c'.repeat(40);
const installer = 'InterviewIQ-Companion-Windows-x64.exe';
const bytes = Buffer.from('inert fixture, not an executable');
const digest = createHash('sha256').update(bytes).digest('hex');
const env = { GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
  GITHUB_REF_PROTECTED: 'true', GITHUB_WORKFLOW_REF: `${repo}/.github/workflows/windows-companion-release.yml@refs/heads/main`,
  GITHUB_SHA: sha, GITHUB_WORKFLOW_SHA: sha, GITHUB_RUN_ID: '123456789', GITHUB_RUN_ATTEMPT: '2', RELEASE_TAG: tag,
  OWNER_APPROVED: 'true', REDISTRIBUTION_CONFIRMED: 'true', APPLY_WINDOWS_RELEASE_ENABLED: 'true',
  APPLY_WINDOWS_REDISTRIBUTION_CLEARED: 'true', APPLY_WINDOWS_TAG_RULESET_ID: '42',
  APPLY_WINDOWS_INSTALLER_PUBLISHER: 'CN=Fixture Publisher', APPLY_WINDOWS_INSTALLER_SIGNER_THUMBPRINT: 'A'.repeat(40) };
const rule = { id: 42, source_type: 'Repository', source: repo, target: 'tag', enforcement: 'active',
  bypass_actors: [], conditions: { ref_name: { include: ['refs/tags/apply-companion-v*'], exclude: [] } }, rules: [{ type: 'update' }, { type: 'deletion' }] };
const asset = { id: 10, name: installer, state: 'uploaded', digest: `sha256:${digest}`,
  browser_download_url: `https://github.com/${repo}/releases/download/${tag}/${installer}` };
const published = { id: 9, tag_name: tag, draft: false, prerelease: false, immutable: true, assets: [asset] };

// Compile the same x64 GUI subsystem used in the package. Never send a URL to the real shell.
test('native EU handoff probes without opening and acknowledges only a strictly validated, OS-accepted dispatch', { skip: process.platform !== 'win32' }, async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'iq-native-handoff-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const source = fileURLToPath(new URL('../../packaging/windows/Launcher.cs', import.meta.url));
  const compile = (dest, extra = []) => execFileSync(csc, ['/nologo', '/target:winexe', '/platform:x64', '/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll', `/out:${dest}`, source, ...extra], { cwd: tmp, windowsHide: true });
  const run = (exe, argv) => { const r = spawnSync(exe, argv, { cwd: tmp, windowsHide: true, timeout: 8000, encoding: 'utf8' });
    if (r.error) throw r.error; assert.equal(r.signal, null); return [r.status, r.stdout, r.stderr]; };
  const real = path.join(tmp, 'launcher.exe'); compile(real);
  const probe = run(real, ['--check-eu-handoff']); // Actual capability varies by desktop; neither result may open anything.
  assert.ok(probe[0] === 0 || probe[0] === 1, `Unexpected probe exit ${probe[0]}`);
  assert.deepEqual(probe.slice(1), [probe[0] === 0 ? 'eu-handoff-v1' : '', '']);
  assert.deepEqual(run(real, ['--open-eu-posting']), [2, '', '']);
  assert.deepEqual(run(real, ['--check-eu-handoff', 'extra']), [2, '', '']);

  // This entry point exists only in a separate TEMP executable. There is no environment override or simulated success in the product.
  const fixture = path.join(tmp, 'fixture.cs');
  await writeFile(fixture, `using System; using System.Runtime.InteropServices;
    static class Fixture { [STAThread] static int Main(string[] args) {
      string[] request = new string[args.Length - 2]; Array.Copy(args, 2, request, 0, request.Length);
      int probes=0, opens=0; bool exact=true;
      int? rc=Launcher.TryEuHandoff(request, delegate { probes++; if(args[0]=="throw") throw new Exception(); return args[0]=="yes" || args[0]=="expire"; },
        delegate(ref Launcher.ShellInfo s, long deadline) { opens++;
          exact = deadline.ToString(System.Globalization.CultureInfo.InvariantCulture) == request[2] && s.Size == Marshal.SizeOf(typeof(Launcher.ShellInfo)) && s.Mask == 0x500 && s.Verb == "open" && s.File == request[1] &&
            s.Parameters == null && s.Directory == null && s.Class == null && s.Window == IntPtr.Zero && s.Show == 1;
          if(args[1]=="throw") throw new Exception(); return args[1]=="yes"; }, Console.Out,
        delegate { return args[0]=="expire" && probes>0 ? Int64.Parse(request[2], System.Globalization.CultureInfo.InvariantCulture) : DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); });
      Console.Error.Write(probes+","+opens+","+(exact?"exact":"wrong")); return rc ?? 99;
    } }`);
  const fake = path.join(tmp, 'fixture.exe'); compile(fake, ['/main:Fixture', fixture]);
  const check = (ready, accepted, args, expected) => assert.deepEqual(run(fake, [ready, accepted, ...args]), expected, JSON.stringify(args));
  const p = '--check-eu-handoff', o = '--open-eu-posting', root = 'https://job-boards.eu.greenhouse.io', url = root + '/fixture_a-7/jobs/123';
  const open = raw => [o, raw, String(Date.now() + 90000)];
  check('yes','throw',[p], [0,'eu-handoff-v1','1,0,exact']);
  for (const unavailable of ['no','throw']) {
    check(unavailable,'yes',[p], [1,'','1,0,exact']); check(unavailable,'yes',open(url), [1,'','1,0,exact']);
  }
  for (const raw of [url, root + '/a/jobs/1', `${root}/${'z'.repeat(100)}/jobs/${'9'.repeat(15)}`]) {
    check('yes','yes',open(raw), [0,'eu-handoff-accepted-v1','1,1,exact']);
  }
  check('expire','yes',open(url), [1,'','1,0,exact']); // Windows capability probing consumed the remaining lifetime.
  for (const declined of ['no','throw']) check('yes',declined,open(url), [1,'','1,1,exact']);
  for (const invalid of [[p, url], [o], [o,url], [o,url,'extra'], [...open(url),'extra'], [o,url,String(Date.now()-1000)], [o,url,String(Date.now()+600000)], ...[
    '', url + '?utm_source=test', url + '#apply', url + '/', url + '\n', url + ' ', ' ' + url,
    url.replace('https:', 'http:'), url.replace('https:', 'HTTPS:'), url.replace('https://', 'https://user:pass@'),
    url.replace('.io/', '.io:443/'), url.replace('.io/', '.io:444/'), url.replace('.io/', '.io.example/'), url.replace('.io/', '.io./'),
    url.replace('fixture_a-7', 'Fixture'), url.replace('fixture_a-7', '%66ixture'), url.replace('fixture_a-7', 'one/../two'),
    url.replace('fixture_a-7', 'one\\two'), url.replace('fixture_a-7', 'x&start'), url.replace('fixture_a-7', 'x"y'),
    url.replace('fixture_a-7', 'z'.repeat(101)), url.replace('123', '0'), url.replace('123', '01'), url.replace('123', '١'),
    url.replace('123', '1'.repeat(16)), url + '&&start', 'https://example.invalid/jobs/1', 'file:///C:/example'
  ].map(raw => open(raw))]) check('yes','yes',invalid, [2,'','0,0,exact']);
});

// No git, service, signature, certificate, or installer is consulted by these fixtures.
test('repair/Stop harness runs real companion JS on loopback with a simulated vault, never a live pairing', { skip: process.platform !== 'win32' }, async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'iq-lifecycle-fixture-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const runtime = path.join(tmp, 'runtime'); await mkdir(runtime);
  const node = path.join(runtime, 'node.exe'); await copyFile(process.execPath, node);
  await symlink(fileURLToPath(new URL('../../scripts/', import.meta.url)), path.join(tmp, 'scripts'), 'junction');
  // The local fixture must never read a real OS vault, inherit application settings or contact any non-loopback URL.
  const vault = new URL('../../scripts/apply-agent-vault.js', import.meta.url).href;
  const preload = `import {createRequire} from 'node:module'; const req=createRequire(${JSON.stringify(vault)});
    const key=req.resolve('@napi-rs/keyring'); req.cache[key]={id:key,filename:key,loaded:true,exports:{Entry:class {
      constructor(service,account){if(service!=='InterviewIQ Apply Agent'||account!=='availability-check')throw Error('Unexpected vault use');} getPassword(){return null;}
    }}}; const underlying=globalThis.fetch; globalThis.fetch=(url,opts)=>{if(new URL(url).hostname!=='127.0.0.1')throw Error('Network blocked');return underlying(url,opts);};`;
  execFileSync(node, ['--import', 'data:text/javascript,' + encodeURIComponent(preload),
    fileURLToPath(new URL('../../packaging/windows/smoke-lifecycle.mjs', import.meta.url)), tmp], {
    cwd: tmp, timeout: 40_000, env: { SystemRoot: process.env.SystemRoot, TEMP: tmp, TMP: tmp, LOCALAPPDATA: tmp, PATH: path.join(process.env.SystemRoot, 'System32') } });
});
test('source gate rejects other execution contexts, versions and unapproved configuration', async () => {
  const { checkContext } = await impl();
  checkContext(env, '1.2.3');
  for (const change of [{ GITHUB_REPOSITORY: 'fork/interviewiq' }, { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_REF: 'refs/tags/' + tag }, { GITHUB_REF_PROTECTED: 'false' }, { GITHUB_WORKFLOW_REF: 'other' },
    { GITHUB_WORKFLOW_SHA: 'a'.repeat(40) }, { RELEASE_TAG: tag + '\n' }, { RELEASE_TAG: 'apply-companion-v1.2.4' },
    { OWNER_APPROVED: 'false' }, { REDISTRIBUTION_CONFIRMED: 'false' }, { APPLY_WINDOWS_RELEASE_ENABLED: '' },
    { APPLY_WINDOWS_REDISTRIBUTION_CLEARED: 'false' }, { APPLY_WINDOWS_INSTALLER_PUBLISHER: 'x\ny' },
    { APPLY_WINDOWS_INSTALLER_SIGNER_THUMBPRINT: 'a'.repeat(40) }]) assert.throws(() => checkContext({ ...env, ...change }, '1.2.3'));
});

test('tag policy requires an active official update AND deletion restriction covering the exact tag', async () => {
  const { checkRuleset } = await impl();
  checkRuleset(rule, env);
  const { bypass_actors: _omitted, ...redacted } = rule;
  assert.throws(() => checkRuleset(redacted, env));
  for (const change of [{ source: 'fork/interviewiq' }, { target: 'branch' }, { enforcement: 'evaluate' }, { id: 7 },
    { rules: [{ type: 'update' }] }, { bypass_actors: [{ actor_type: 'RepositoryRole' }] },
    { conditions: { ref_name: { include: ['refs/tags/other*'], exclude: [] } } },
    { conditions: { ref_name: { include: ['~ALL'], exclude: ['refs/tags/apply-companion-v*'] } } }]) {
    assert.throws(() => checkRuleset({ ...rule, ...change }, env));
  }
});

test('protects signer and publisher from missing reviewers, self-review and extra deployment refs', async () => {
  const { checkEnvironment } = await impl();
  const name = 'windows-companion-signing';
  const reviewers = { type: 'required_reviewers', prevent_self_review: true, reviewers: [{ type: 'User', reviewer: { id: 14 } }] };
  const policy = { name, can_admins_bypass: false, protection_rules: [reviewers], deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } };
  const branch = { total_count: 1, branch_policies: [{ name: 'main', type: 'branch' }] };
  const check = (p, b = branch) => checkEnvironment(name, p, b, ['User:14']);
  check(policy);
  const { can_admins_bypass: _omitted, ...redacted } = policy; assert.throws(() => check(redacted));
  for (const altered of [{ ...policy, name: 'other' }, { ...policy, can_admins_bypass: true }, { ...policy, protection_rules: [] },
    { ...policy, protection_rules: [{ ...reviewers, reviewers: [...reviewers.reviewers, { type: 'Team', reviewer: { id: 14 } }] }] },
    { ...policy, protection_rules: [{ ...reviewers, reviewers: [] }] }, { ...policy, protection_rules: [{ ...reviewers, prevent_self_review: false }] },
    { ...policy, deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } }]) assert.throws(() => check(altered));
  for (const altered of [{ ...branch, total_count: 2 }, { ...branch, branch_policies: [{ name: 'main', type: 'tag' }] },
    { ...branch, branch_policies: [{ name: '*', type: 'branch' }] }]) assert.throws(() => check(policy, altered));
});

test('tag resolution checks the official exact ref and peels annotated commit tags, never trees', async () => {
  const { checkTag } = await impl();
  const ref = { ref: `refs/tags/${tag}`, object: { type: 'commit', sha } };
  await checkTag(env, async () => ref);
  const annotated = { ...ref, object: { type: 'tag', sha: 'b'.repeat(40) } };
  await checkTag(env, async url => url.startsWith('/git/ref/') ? annotated : { tag, sha: annotated.object.sha, object: ref.object });
  for (const wrong of [{ ...ref, ref: 'refs/tags/other' }, { ...ref, object: { type: 'commit', sha: 'a'.repeat(40) } },
    { ...ref, object: { type: 'tree', sha } }]) await assert.rejects(checkTag(env, async () => wrong));
});

test('immutable public release evidence pins exactly one uploaded official asset, its digest and its bytes', async () => {
  const { verifyPublic } = await impl();
  const download = async () => new Response(bytes);
  assert.deepEqual(await verifyPublic(env, published, 9, digest, download), {
    version: 1, repository: repo, tag, commit: sha, installer, sha256: digest, publisher: env.APPLY_WINDOWS_INSTALLER_PUBLISHER,
    signerThumbprint: env.APPLY_WINDOWS_INSTALLER_SIGNER_THUMBPRINT, runId: '123456789', runAttempt: '2' });
  for (const change of [{ id: 8 }, { draft: true }, { prerelease: true }, { immutable: false }, { tag_name: 'other' },
    { assets: [asset, asset] }, { assets: [{ ...asset, name: 'unsigned.exe' }] }, { assets: [{ ...asset, digest: null }] },
    { assets: [{ ...asset, state: 'new' }] }, { assets: [{ ...asset, browser_download_url: 'https://example.invalid/asset' }] }]) {
    await assert.rejects(verifyPublic(env, { ...published, ...change }, 9, digest, download));
  }
  await assert.rejects(verifyPublic(env, published, 9, digest, async () => new Response('changed bytes')));
  await assert.rejects(verifyPublic(env, published, 9, digest, async () => new Response(null, { status: 404 })));
});

test('refuses existing drafts/releases and requires the real most recent older baseline for upgrade', async () => {
  const { previousRelease } = await impl();
  assert.equal(previousRelease([], tag), null);
  assert.throws(() => previousRelease([{ ...published, draft: true }], tag));
  assert.throws(() => previousRelease([published], tag));
  const older = v => { const t = 'apply-companion-v' + v; return { ...published, tag_name: t,
    assets: [{ ...asset, browser_download_url: `https://github.com/${repo}/releases/download/${t}/${installer}` }] }; };
  assert.equal(previousRelease([older('1.1.9'), older('1.1.10')], tag).tag_name, 'apply-companion-v1.1.10');
  assert.throws(() => previousRelease([{ ...older('1.2.0'), immutable: false }], tag));
  assert.throws(() => previousRelease([older('2.0.0')], tag));
});

const archiveNames = ['runtime','modules','chromium','chromium-headless-shell','ffmpeg','winldd'];
const approvals = { version: 1, lockSha256: digest, archives: Object.fromEntries(archiveNames.map(n => [n, createHash('sha256').update(n).digest('hex')])),
  reviewers: { 'windows-companion-signing': ['User:14'], 'windows-companion-publication': ['Team:57'] }, publicationUsers: [14], timestampService: 'https://timestamp.digicert.com/', policyWitnessOrigin: null };
test('only complete protected input pins for this lockfile and exact role identities qualify', async () => {
  const { checkApprovals } = await impl(); assert.equal(typeof checkApprovals, 'function');
  checkApprovals(approvals, digest);
  for (const name of archiveNames) assert.throws(() => checkApprovals({ ...approvals, archives: { ...approvals.archives, [name]: null } }, digest));
  for (const changes of [{ lockSha256: '0'.repeat(64) }, { reviewers: {} }, { publicationUsers: [] }, { policyWitnessOrigin: 'http://other.test' }])
    assert.throws(() => checkApprovals({ ...approvals, ...changes }, digest));
});
test('a policy witness must explicitly observe all bypass controls for this fresh challenge and these exact resources', async () => {
  const { checkWitness } = await impl(); assert.equal(typeof checkWitness, 'function');
  const q = {repository:repo, tag, commit:sha, runId:'31', runAttempt:'1', rulesetId:'42', signingEnvironmentId:12, publicationEnvironmentId:13, nonce:'fresh'};
  const now = Date.parse('2026-01-01T12:00:00Z');
  const w = { ...q, observedAt:new Date(now).toISOString(), tagBypassActors:[], signingAdminsCanBypass:false, publicationAdminsCanBypass:false };
  checkWitness(w, q, now);
  for(const change of [{nonce:'old'},{commit:'other'},{signingEnvironmentId:77},{observedAt:new Date(now-600000).toISOString()},
    {tagBypassActors:undefined},{tagBypassActors:['role']},{signingAdminsCanBypass:undefined},{publicationAdminsCanBypass:true}]) assert.throws(()=>checkWitness({...w,...change}, q, now));
});
test('four pristine scenarios require actual named checks, same bytes, restore identity, and honest upgrade status', async () => {
  const { checkCleanReports } = await impl();
  for (const previous of ['', 'apply-companion-v1.1.0']) {
    const e = { ...env, INSTALLER_SHA256: digest, LAUNCHER_SHA256: 'b'.repeat(64), UNINSTALLER_SHA256:'d'.repeat(64), PREVIOUS_TAG:previous, PREVIOUS_SHA256:previous ? 'e'.repeat(64) : '' };
    const reports = ['10','11'].flatMap(windows => ['fresh','transition'].map(scenario => ({version:2,windows,scenario,restoreId:`12345678-1234-4abc-8def-0000000000${windows==='10'?'1':'2'}${scenario==='fresh'?'1':'2'}`,osBuild:windows==='10'?19045:22631,
      tag,commit:sha,runId:env.GITHUB_RUN_ID,runAttempt:env.GITHUB_RUN_ATTEMPT,publisher:env.APPLY_WINDOWS_INSTALLER_PUBLISHER,signerThumbprint:env.APPLY_WINDOWS_INSTALLER_SIGNER_THUMBPRINT,
      installerSha256:digest, launcherSha256:e.LAUNCHER_SHA256,uninstallerSha256:e.UNINSTALLER_SHA256,previousTag:previous,previousSha256:e.PREVIOUS_SHA256,
      checks:{pristine:true,defaultInstall:true,signaturesAndHashes:true,startupOff:true,bundledRuntime:true,optInShortcut:true,repairStop:true,uninstall:true,userState:true,
        ...(scenario==='fresh'?{freshCandidate:true}:{statePreserved:true,[previous?'priorUpgrade':'sameVersionReinstall']:true})},
      simulated:['pending-enrollment','stdin-stop'], notRun:['interactive-tray','live-pairing',...(!previous?['prior-version-upgrade']:[])] })));
    checkCleanReports(e,reports);
    for(const change of [a=>a.pop(),a=>a[2]=a[1],a=>a[1].restoreId=a[0].restoreId,a=>a[0].checks.bundledRuntime=false,a=>delete a[0].checks.freshCandidate,
      a=>a[1].checks[previous?'sameVersionReinstall':'priorUpgrade']=true,a=>a[0].previousTag='other',a=>a[2].installerSha256=e.LAUNCHER_SHA256,
      a=>a[1].launcherSha256=digest,a=>a[0].uninstallerSha256=digest,a=>a[1].runAttempt='1',a=>a[0].notRun=[],a=>a[3].simulated=[]]) {
      const altered=structuredClone(reports); change(altered); assert.throws(()=>checkCleanReports(e,altered));
    }
  }
});
test('read-only owner ceremony emits the stable proof only for a new immutable exact publication in its window', async t => {
  const { observePublication } = await impl(); assert.equal(typeof observePublication,'function');
  const tmp=await mkdtemp(path.join(os.tmpdir(),'iq-observe-')); t.after(()=>rm(tmp,{recursive:true,force:true}));
  const now=Date.parse('2026-01-01T12:00:00Z'); const when=new Date(now+1000).toISOString();
  const e={...env,SIGNED_PUBLISHER:env.APPLY_WINDOWS_INSTALLER_PUBLISHER,SIGNED_THUMBPRINT:env.APPLY_WINDOWS_INSTALLER_SIGNER_THUMBPRINT,INSTALLER_SHA256:digest,PREVIOUS_TAG:'',PREVIOUS_SHA256:''};
  for(const bad of ['existing','immutableOff','baselineChanged','old','wrongOwner','wrongUploader','mutable','wrongDigest','changedBytes','missingPublic','late','none']) {
    const out=path.join(tmp,bad+'.json'); let reads=0, ready=0, clock=now,checks=0;
    const release={...published,author:{id:bad==='wrongOwner'?99:14},published_at:bad==='old'?new Date(now-60000).toISOString():when,immutable:bad!=='mutable',
      assets:[{...asset,uploader:{id:bad==='wrongUploader'?99:14},created_at:when,digest:bad==='wrongDigest'?null:asset.digest}]};
    const api={checkSource:async()=>{checks++;}, list:async()=>bad==='baselineChanged'?[{...published,tag_name:'apply-companion-v2.0.0'}]:[],immutableEnabled:async()=>bad!=='immutableOff',
      byTag:async()=>{reads++; return bad==='existing'||reads>=3?release:null;}, publicByTag:async()=>bad==='missingPublic'?null:release,
      download:async()=>new Response(bad==='changedBytes'?'bad':bytes)};
    const options={now:()=>clock,wait:async()=>{clock+=bad==='late'?3600000:1000;},ready:async()=>{ready++;},timeoutMs:10000};
    const task=observePublication(e,approvals,out,api,options);
    if(bad==='none'){await task;assert.equal(ready,1);assert.ok(checks>=2);assert.deepEqual(JSON.parse(await readFile(out)),{version:1,repository:repo,tag,commit:sha,installer,sha256:digest,publisher:e.SIGNED_PUBLISHER,signerThumbprint:e.SIGNED_THUMBPRINT,runId:e.GITHUB_RUN_ID,runAttempt:e.GITHUB_RUN_ATTEMPT});}
    else {await assert.rejects(task);await assert.rejects(readFile(out),{code:'ENOENT'});}
  }
});
test('release workflow transports no candidate executable through public Actions artifacts and has no Release write permission', async()=>{
  const workflow=await readFile(new URL('../../.github/workflows/windows-companion-release.yml',import.meta.url),'utf8');
  assert.doesNotMatch(workflow,/contents: write|name: companion-(?:signed|payload)-/); assert.match(workflow,/scenario: \['fresh', 'transition'\]/);
  assert.ok(!workflow.includes('merge-multiple: true'), 'never merge matching run artifacts into trusted reports');
  for (const os of ['10','11']) for (const scenario of ['fresh','transition']) assert.ok(workflow.includes(`name: companion-smoke-${os}-${scenario}-`+'${{ github.run_id }}-${{ github.run_attempt }}'));
  for(const name of ['Sign Windows companion','Verify signed installer on clean Windows','Publish Windows companion']) assert.ok(workflow.includes('name: '+name));
});

test('timestamping accepts only the reviewed exact HTTPS endpoint with exclusively public DNS answers', async () => {
  const { verifyTimestampDestination } = await import('../../packaging/windows/release-https.mjs');
  const expected = 'https://timestamp.digicert.com/', dns = async () => [{ address: '8.8.8.8', family: 4 }];
  assert.equal(await verifyTimestampDestination(expected, expected, dns), expected);
  for (const bad of ['http://timestamp.digicert.com/', 'https://localhost/', 'https://127.0.0.1/', 'https://node.internal/', expected + '?key=invalid']) {
    await assert.rejects(verifyTimestampDestination(bad, bad, dns));
  }
  await assert.rejects(verifyTimestampDestination(expected, 'https://other.digicert.com/', dns));
  await assert.rejects(verifyTimestampDestination(expected, expected, async () => [...await dns(), { address: '::1', family: 6 }]));
});

test('network reads validate every DNS answer and redirect before connecting; only reviewed public addresses reach TLS', async()=>{
  const transport=await import('../../packaging/windows/release-https.mjs').catch(()=>({})); assert.equal(typeof transport.safeGet,'function');
  const gh='https://github.com', cdn='https://release-assets.githubusercontent.com', witness='https://policy.release-owner.org';
  const address='93.184.216.34', publicRows=[{address,family:4},{address:'2606:4700:4700::1111',family:6}];
  for(const ip of ['127.0.0.1','10.1.2.3','169.254.1.1','192.0.2.4','100.64.0.2','224.0.0.1','::1','::ffff:127.0.0.1','fc00::1','2001:db8::1','2002:7f00:1::','3fff::1']) {
    let calls=0;await assert.rejects(transport.safeGet(witness,{origin:witness,lookup:async()=>[...publicRows,{address:ip,family:ip.includes(':')?6:4}],request:async()=>{calls++;}}));assert.equal(calls,0);
  }
  for(const bad of ['https://127.0.0.1','https://a.localhost','https://policy.internal','https://example.org','https://user@github.com','http://github.com','https://github.com:8443']) {
    let calls=0;await assert.rejects(transport.safeGet(bad,{origin:new URL(bad).origin,lookup:async()=>{calls++;return publicRows;}}));assert.equal(calls,0);
  }
  const res=(status,location)=>({statusCode:status,headers:{location},destroy(){}});
  for(const target of [cdn+'/asset','https://other.release-owner.org/file','https://user@release-assets.githubusercontent.com/file']) {
    const calls=[]; const op=transport.safeGet(gh+'/file',{origin:gh,redirectOrigins:[cdn],headers:{Authorization:'inert test header'},lookup:async()=>publicRows,
      request:async(url,pinned,headers)=>{calls.push([url.origin,pinned.address,headers.Authorization]);return calls.length===1?res(302,target):res(200);}});
    if(target.startsWith(cdn)){assert.equal((await op).statusCode,200);assert.deepEqual(calls,[[gh,address,'inert test header'],[cdn,address,undefined]]);}
    else {await assert.rejects(op);assert.equal(calls.length,1);}
  }
  let count=0;await assert.rejects(transport.safeGet(gh,{origin:gh,redirectOrigins:[cdn],lookup:async host=>host==='github.com'?publicRows:[{address:'::1',family:6}],request:async()=>{count++;return res(302,cdn+'/asset');}}));assert.equal(count,1);
  count=0;await assert.rejects(transport.safeGet(gh,{origin:gh,redirectOrigins:[cdn],lookup:async()=>publicRows,request:async()=>{count++;return res(302,cdn+'/again');}}));assert.ok(count<=4);
  await assert.rejects(transport.safeGet(witness,{origin:witness,lookup:async()=>publicRows,request:async()=>res(302,witness+'/other')}));
});
