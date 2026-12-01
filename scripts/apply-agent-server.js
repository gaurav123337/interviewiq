/* Read-only discovery. Pairing codes go from the local terminal straight to
   Supabase; run controls still use the authenticated cloud queue. */
import { createServer } from 'node:http';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const HOST = '127.0.0.1';
const PORTS = [43110, 43111, 43112, 43113, 43114, 43115];
const PROTOCOL_VERSION = 1;
const ORIGINS = ['https://gaurav123337.github.io', 'https://job-assist.wasmer.app', 'http://127.0.0.1:8137', 'http://localhost:8137'];

export async function startApplyAgentServer({ dataRoot, ports = PORTS, origins = ORIGINS }) {
  const allowed = new Set(origins);
  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000 }, (req, res) => {
    const { origin, host } = req.headers;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Private-Network');
    if (host !== `${HOST}:${server.address()?.port}` || !allowed.has(origin)) return res.writeHead(403).end();
    res.setHeader('Access-Control-Allow-Origin', origin);
    if (req.url !== '/health') return res.writeHead(404).end();
    if (req.method === 'OPTIONS' && req.headers['access-control-request-method'] === 'GET' && !req.headers['access-control-request-headers']) {
      res.setHeader('Access-Control-Allow-Methods', 'GET');
      if (req.headers['access-control-request-private-network'] === 'true') res.setHeader('Access-Control-Allow-Private-Network', 'true');
      return res.writeHead(204).end();
    }
    if (req.method !== 'GET') return res.writeHead(405, { Allow: 'GET, OPTIONS' }).end();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ service: 'interviewiq-apply-agent', protocolVersion: PROTOCOL_VERSION }));
  });

  for (const port of ports) {
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen({ host: HOST, port, exclusive: true }, () => { server.removeListener('error', reject); resolve(); });
      });
      break;
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
    }
  }
  if (!server.listening) throw new Error('All InterviewIQ local ports are busy; close another companion or free a port.');
  const { port } = server.address();
  const file = path.join(dataRoot, 'runtime.json');
  const temporary = `${file}.${randomUUID()}.tmp`;
  const stop = () => new Promise(resolve => server.close(resolve));
  try {
    await mkdir(dataRoot, { recursive: true, mode: 0o700 });
    await writeFile(temporary, JSON.stringify({ port, protocolVersion: PROTOCOL_VERSION }), { flag: 'wx', mode: 0o600 });
    await rename(temporary, file);
  } catch (error) {
    await stop();
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
  // Metadata is informational. Leave it on shutdown so closing one process
  // cannot delete a newer instance's file; discovery always probes live ports.
  return { port, close: stop };
}
