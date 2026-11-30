// SPDX-License-Identifier: Apache-2.0
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_MAIN = path.resolve(__dirname, '..', 'server', 'dist', 'main.js');

export function arHome() {
  return (
    process.env.BROWSER_AGENT_HOME ||
    process.env.BROWSER_AUTOMATION_HOME || // old name, still honoured
    path.join(os.homedir(), '.ar_browser')
  );
}
export function infoFile() {
  return path.join(arHome(), 'daemon.json');
}
export function outDir() {
  return path.join(arHome(), 'cli-out');
}

/** First free TCP port at or above `start` on 127.0.0.1. */
export function freePort(start, span = 40) {
  const tryPort = (p) =>
    new Promise((resolve) => {
      const s = net.createServer();
      s.once('error', () => resolve(false));
      s.once('listening', () => s.close(() => resolve(true)));
      s.listen(p, '127.0.0.1');
    });
  return (async () => {
    for (let p = start; p < start + span; p++) {
      if (await tryPort(p)) return p;
    }
    throw new Error(`no free port in ${start}-${start + span - 1}`);
  })();
}

/** Turn an MCP tool result into JSON-friendly output; images are written to outDir and replaced by a path. */
export function flatten(result, dir, counter) {
  const out = { isError: result.isError === true, content: [] };
  for (const c of result.content ?? []) {
    if (c.type === 'image') {
      const ext = c.mimeType === 'image/png' ? 'png' : 'jpg';
      const file = path.join(dir, `shot-${Date.now()}-${counter.n++}.${ext}`);
      fs.writeFileSync(file, Buffer.from(c.data, 'base64'));
      out.content.push({ type: 'image', path: file });
    } else if (c.type === 'text') {
      out.content.push({ type: 'text', text: c.text });
    }
  }
  if (result.structuredContent) {
    out.structured = JSON.parse(
      JSON.stringify(result.structuredContent, (k, v) =>
        k === 'dataBase64' && typeof v === 'string' ? `<${v.length} base64 chars, see image path>` : v
      )
    );
  }
  return out;
}

export async function runDaemon(opts = {}) {
  if (!fs.existsSync(SERVER_MAIN)) {
    throw new Error(`Server not built: ${SERVER_MAIN} (run npm run build in server/)`);
  }
  const wsPort = opts.wsPort ?? (await freePort(18795));
  const httpPort = opts.httpPort ?? (await freePort(18890));
  const dir = opts.out ?? outDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(arHome(), { recursive: true });
  const token = randomBytes(16).toString('hex');

  const transport = new StdioClientTransport({
    command: process.execPath,
    // No pairing token unless BROWSER_AGENT_REQUIRE_TOKEN=1 is set (the server inherits this environment); then it uses the
    // shared token in ~/.ar_browser/bridge-token.
    args: [SERVER_MAIN],
    env: { ...process.env, BROWSER_AGENT_WS_PORT: String(wsPort) },
    stderr: 'ignore',
  });
  const client = new Client({ name: 'browser-agent-cli', version: '0.2.0' });
  await client.connect(transport);
  const { tools } = await client.listTools();

  const counter = { n: 0 };
  const server = http.createServer(async (req, res) => {
    const send = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (req.method === 'GET' && req.url === '/health') {
      return send(200, { ok: true, pid: process.pid, wsPort, tools: tools.length });
    }
    if (req.headers.authorization !== `Bearer ${token}`) {
      return send(401, { error: 'unauthorized' });
    }
    if (req.method === 'GET' && req.url === '/tools') {
      return send(200, {
        tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
      });
    }
    if (req.method === 'POST' && req.url === '/stop') {
      send(200, { ok: true });
      setTimeout(shutdown, 50);
      return;
    }
    if (req.method === 'POST' && req.url === '/call') {
      let body = '';
      for await (const chunk of req) body += chunk;
      try {
        const { tool, args, profile } = JSON.parse(body);
        if (typeof profile === 'string' && profile !== '') {
          // Route this call (and the following ones) to a Chrome profile; one agent acts at a time.
          const sel = await client.callTool({ name: 'browser_use_profile', arguments: { profile } }, undefined, { timeout: 30_000 });
          if (sel.isError) return send(200, flatten(sel, dir, counter));
        }
        const r = await client.callTool({ name: tool, arguments: args ?? {} }, undefined, { timeout: 180_000 });
        return send(200, flatten(r, dir, counter));
      } catch (e) {
        return send(500, { error: String(e?.message ?? e) });
      }
    }
    send(404, { error: 'not found' });
  });
  await new Promise((resolve) => server.listen(httpPort, '127.0.0.1', resolve));

  const info = { pid: process.pid, httpPort, wsPort, token, outDir: dir, startedAt: new Date().toISOString() };
  fs.writeFileSync(infoFile(), JSON.stringify(info, null, 2), { mode: 0o600 });

  async function shutdown() {
    try {
      fs.unlinkSync(infoFile());
    } catch {
      /* already gone */
    }
    await client.close().catch(() => undefined);
    server.close();
    process.exit(0);
  }
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, shutdown);
  return info;
}
