// Release-only HTTPS GETs: validate all resolver answers at each hop, then connect to ONE of
// those IPs. TLS SNI, certificate validation and the Host header still use the approved DNS name.
import assert from 'node:assert/strict';
import { lookup as dnsLookup } from 'node:dns/promises';
import { get as httpsGet } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const blocked = new BlockList(), globalV6 = new BlockList();
for (const [base, bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],
  ['192.0.0.0',24],['192.0.2.0',24],['192.31.196.0',24],['192.52.193.0',24],['192.88.99.0',24],['192.168.0.0',16],['192.175.48.0',24],
  ['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]]) blocked.addSubnet(base,bits,'ipv4');
globalV6.addSubnet('2000::',3,'ipv6');
for (const [base,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['2620:4f:8000::',48],['3fff::',20]]) blocked.addSubnet(base,bits,'ipv6');
function publicAnswer({address,family}) {
  if (isIP(address) !== family || address.includes('%')) return false;
  return family === 4 ? !blocked.check(address,'ipv4') : family === 6 && globalV6.check(address,'ipv6') && !blocked.check(address,'ipv6');
}
export function publicUrl(input) {
  const url = new URL(input), host = url.hostname;
  assert.ok(url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash && !isIP(host), 'Expected public HTTPS origin');
  assert.ok(host.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host), 'Expected public DNS name');
  assert.ok(!/(?:^|\.)(?:localhost|local|localdomain|internal|intranet|corp|home|lan|test|invalid|example|onion|arpa|alt|example\.(?:com|net|org))$/.test(host), 'Reserved DNS name');
  return url;
}
function connect(url,pinned,headers,signal) {
  return new Promise((accept,reject) => {
    const req = httpsGet(url,{headers,signal,agent:false,rejectUnauthorized:true,servername:url.hostname,family:pinned.family,
      lookup: (_host, opts, cb) => opts.all ? cb(null,[pinned]) : cb(null,pinned.address,pinned.family)},accept);
    req.on('error',reject);
  });
}
async function resolvePublicAnswers(host, lookup, signal) {
  signal.throwIfAborted();
  const rows = await new Promise((accept,reject) => {
    const abort = () => reject(signal.reason); signal.addEventListener('abort',abort,{once:true});
    Promise.resolve().then(() => lookup(host,{all:true,verbatim:true})).then(accept,reject)
      .finally(() => signal.removeEventListener('abort',abort));
  });
  signal.throwIfAborted();
  assert.ok(Array.isArray(rows) && rows.length && rows.every(publicAnswer),'Nonpublic or ambiguous DNS answers');
  return rows;
}
// SignTool performs the RFC 3161 request itself. Pin the owner-reviewed target
// and preflight its DNS; the signing runner must also restrict its native egress.
export async function verifyTimestampDestination(input, approved, lookup=dnsLookup) {
  assert.ok(typeof input === 'string' && input === approved, 'Timestamp endpoint is not the reviewed target');
  const url = publicUrl(input); assert.ok(!url.search && url.href === input, 'Expected canonical public timestamp URL');
  await resolvePublicAnswers(url.hostname,lookup,AbortSignal.timeout(10000));
  return url.href;
}
export async function safeGet(input, {origin,redirectOrigins=[],headers={},timeoutMs=30000,lookup=dnsLookup,request=connect}) {
  let url = publicUrl(input); assert.equal(url.origin,origin);
  const signal = AbortSignal.timeout(timeoutMs);
  for (let hop=0;;hop++) {
    const rows = await resolvePublicAnswers(url.hostname,lookup,signal);
    const pinned = rows.find(r=>r.family===4) ?? rows[0];
    const res = await request(url,pinned,{'User-Agent':'InterviewIQ-Release-Verifier', ...(hop===0 ? headers : {})},signal);
    if (![301,302,303,307,308].includes(res.statusCode)) return res;
    res.destroy(); assert.ok(hop<3 && redirectOrigins.length && typeof res.headers.location==='string','Unexpected or excessive HTTPS redirect');
    url=publicUrl(new URL(res.headers.location,url)); assert.ok(redirectOrigins.includes(url.origin),'Unapproved asset redirect origin');
  }
}
async function* bounded(body,max) {
  let size=0; for await (const chunk of body) { size+=chunk.length; if (size>max) throw Error('Release response too large'); yield chunk; }
}
export async function jsonGet(url,options,{optional=false,max=8*1024*1024}={}) {
  const res=await safeGet(url,options);
  if(optional && res.statusCode===404) { res.destroy(); return null; }
  if(res.statusCode!==200) { res.destroy(); throw Error(`Release metadata read failed (${res.statusCode})`); }
  const chunks=[]; for await(const buf of bounded(res,max)) chunks.push(buf); return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export async function publicAsset(url) {
  const res=await safeGet(url,{origin:'https://github.com',redirectOrigins:['https://release-assets.githubusercontent.com','https://objects.githubusercontent.com','https://github-releases.githubusercontent.com'],timeoutMs:10*60000});
  if (res.statusCode!==200) { res.destroy(); throw Error(`Public asset unavailable (${res.statusCode})`); }
  return {status:200,body:bounded(res,2**31)};
}
// The compiler download is shared with the unsigned development lane. No arbitrary URL CLI.
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  assert.equal(process.argv[2],'compiler');
  const res=await publicAsset('https://github.com/jrsoftware/issrc/releases/download/is-6_7_4/innosetup-6.7.4.exe');
  await pipeline(res.body,createWriteStream(process.argv[3],{flags:'wx'}));
}
