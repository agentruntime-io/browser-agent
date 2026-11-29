// SPDX-License-Identifier: Apache-2.0
/**
 * Live test for: shadow DOM + iframes, @ref text snapshots, downloads, login + persistent session,
 * captcha detection, and (with --headed) screen-rect -> real OS click.
 * Uses a local fixture server for determinism, plus a few real sites (network required).
 *   node scripts/live-advanced-test.mjs [--headed] [--no-network]
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const here = path.dirname(fileURLToPath(import.meta.url));
const main = path.resolve(here, '../dist/main.js');
const headed = process.argv.includes('--headed');
const noNetwork = process.argv.includes('--no-network');
const outDir = path.resolve(here, '../../.live-test');
fs.mkdirSync(outDir, { recursive: true });
const downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ar-dl-'));
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ar-profile-'));

// ---------- fixture server ----------
const MAIN = `<!doctype html><title>Fixture</title><body>
<h1>Fixture page</h1>
<button id="top" onclick="document.getElementById('log').textContent+=' top-clicked'">Top button</button>
<my-widget></my-widget>
<iframe src="/frame" width="520" height="320" style="border:1px solid #888"></iframe>
<p><a href="/file.txt" id="dl">Download report</a></p>
<div id="log"></div>
<script>
class W extends HTMLElement{constructor(){super();const r=this.attachShadow({mode:'open'});
r.innerHTML='<label>Card number <input id="cc"></label><button id="pay">Pay now</button><div id="out"></div>';
r.getElementById('pay').onclick=()=>{r.getElementById('out').textContent='paid:'+r.getElementById('cc').value;};}}
customElements.define('my-widget',W);
</script></body>`;
const FRAME = `<!doctype html><body style="margin:0"><form onsubmit="return false">
<label>Name <input id="nm"></label>
<button id="go" onclick="document.getElementById('res').textContent='hello:'+document.getElementById('nm').value">Say hello</button></form>
<div id="res"></div><iframe src="/frame2" width="300" height="80"></iframe></body>`;
const FRAME2 = `<!doctype html><body><button onclick="document.getElementById('n').textContent='nested-clicked'">Nested go</button><div id="n"></div></body>`;
const LOGIN = `<!doctype html><title>Login</title><form method="post" action="/login">
<label>Username <input name="username" id="username"></label>
<label>Password <input name="password" id="password" type="password"></label>
<button type="submit">Login</button></form>`;

const server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    const cookie = req.headers.cookie ?? '';
    if (url === '/') return res.setHeader('content-type', 'text/html'), res.end(MAIN);
    if (url === '/frame') return res.setHeader('content-type', 'text/html'), res.end(FRAME);
    if (url === '/frame2') return res.setHeader('content-type', 'text/html'), res.end(FRAME2);
    if (url === '/file.txt') {
        res.setHeader('content-type', 'text/plain');
        res.setHeader('content-disposition', 'attachment; filename="report.txt"');
        return res.end('quarterly numbers: 42\n');
    }
    if (url === '/login' && req.method === 'GET') return res.setHeader('content-type', 'text/html'), res.end(LOGIN);
    if (url === '/login' && req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
            const p = new URLSearchParams(body);
            if (p.get('username') === 'tomsmith' && p.get('password') === 'secret') {
                res.writeHead(302, { 'set-cookie': 'sid=ok123; Max-Age=3600; Path=/; HttpOnly', location: '/secure' });
            } else {
                res.writeHead(302, { location: '/login?err=1' });
            }
            res.end();
        });
        return;
    }
    if (url === '/secure') {
        if (!cookie.includes('sid=ok123')) return res.writeHead(302, { location: '/login' }), res.end();
        return res.setHeader('content-type', 'text/html'), res.end('<title>Secure</title><h2>Welcome to the Secure Area</h2>');
    }
    res.statusCode = 404;
    res.end('nope');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// ---------- harness ----------
const checks = [];
const check = (name, ok, detail = '') => {
    checks.push({ name, ok });
    console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? '  — ' + detail : ''}`);
};

function parse(res) {
    if (res.structuredContent) return res.structuredContent;
    const t = res.content?.find((c) => c.type === 'text')?.text;
    try {
        return JSON.parse(t);
    } catch {
        return { raw: t };
    }
}

async function connect(extraEnv = {}) {
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [main, '--managed'],
        env: {
            ...process.env,
            BROWSER_AGENT_DRIVER: 'managed',
            BROWSER_AGENT_HEADED: headed ? '1' : '0',
            BROWSER_AGENT_ALLOW_EVAL: '1',
            BROWSER_AGENT_SESSION_LOG: '0',
            BROWSER_AGENT_DOWNLOAD_DIR: downloadDir,
            ...extraEnv
        },
        stderr: 'pipe'
    });
    transport.stderr?.on('data', (d) => process.env.LIVE_VERBOSE && process.stderr.write(`  [server] ${d}`));
    const client = new Client({ name: 'live-adv', version: '0.0.1' });
    await client.connect(transport);
    const call = async (name, args = {}) => {
        try {
            const res = await client.callTool({ name, arguments: args });
            return { ...parse(res), __error: !!res.isError, __text: res.content?.find((c) => c.type === 'text')?.text };
        } catch (e) {
            return { __error: true, __text: String(e) };
        }
    };
    return { client, call, close: () => client.close() };
}

const refOf = (snapshot, re) => {
    const line = snapshot.split('\n').find((l) => re.test(l));
    const m = line && /@(\S+)/.exec(line);
    return m ? m[1] : null;
};

// =============================================================================================
console.log(`\n== Session 1 (${headed ? 'headed' : 'headless'}) ==`);
let s = await connect();
let { call } = s;

console.log('\n[shadow DOM + iframes + @ref snapshot]');
await call('browser_navigate', { url: `${base}/` });
let snap = await call('browser_snapshot', {});
console.log(snap.snapshot?.split('\n').map((l) => '    ' + l).join('\n'));
check('snapshot returns text', typeof snap.snapshot === 'string' && snap.nodeCount > 0, `${snap.nodeCount} nodes`);
const cc = refOf(snap.snapshot, /Card number/);
const pay = refOf(snap.snapshot, /Pay now/);
const nm = refOf(snap.snapshot, /"Name"/);
const hello = refOf(snap.snapshot, /Say hello/);
const nested = refOf(snap.snapshot, /Nested go/);
check('shadow-DOM input found', !!cc, cc ?? 'missing');
check('shadow-DOM button found', !!pay, pay ?? 'missing');
check('iframe input found with f-prefixed ref', !!nm && /^f\d+\./.test(nm), nm ?? 'missing');
check('nested iframe button found', !!nested && /^f\d+\./.test(nested), nested ?? 'missing');

await call('browser_fill_input', { ref: `@${cc}`, value: '4242' });
await call('browser_click_element', { ref: pay });
let txt = await call('browser_get_page_text', {});
check('shadow DOM fill+click works', /paid:4242/.test(txt.text ?? ''));
await call('browser_fill_input', { ref: `@${nm}`, value: 'Ada' });
await call('browser_click_element', { ref: `@${hello}` });
txt = await call('browser_get_page_text', {});
check('iframe fill+click works', /hello:Ada/.test(txt.text ?? ''), 'page text includes iframe text');
await call('browser_click_element', { ref: nested });
txt = await call('browser_get_page_text', {});
check('nested iframe click works', /nested-clicked/.test(txt.text ?? ''));

const json = await call('browser_get_page_structure', {});
const jsonSize = JSON.stringify(json.nodes ?? []).length;
check('text snapshot much smaller than JSON', snap.snapshot.length < jsonSize / 2, `${snap.snapshot.length} chars vs ${jsonSize} JSON`);
check('includeFrames:false hides frame controls', !(await call('browser_snapshot', { includeFrames: false })).snapshot.includes('Say hello'));

console.log('\n[downloads]');
snap = await call('browser_snapshot', {});
const dl = refOf(snap.snapshot, /Download report/);
await call('browser_click_element', { ref: dl });
const d = await call('browser_downloads', { waitMs: 5000 });
const first = d.downloads?.[d.downloads.length - 1];
check('download completed', first?.state === 'completed', JSON.stringify(first));
check('downloaded file content correct', !!first?.path && fs.readFileSync(first.path, 'utf8').includes('quarterly numbers: 42'));

console.log('\n[login flow]');
await call('browser_navigate', { url: `${base}/secure` });
let cur = await call('browser_get_current_tab', {});
check('unauthenticated /secure redirects to /login', /\/login/.test(cur.url ?? ''), cur.url);
snap = await call('browser_snapshot', {});
await call('browser_fill_input', { ref: refOf(snap.snapshot, /Username/), value: 'tomsmith' });
await call('browser_fill_input', { ref: refOf(snap.snapshot, /Password/), value: 'secret' });
await call('browser_click_element', { ref: refOf(snap.snapshot, /"Login"/) });
txt = await call('browser_get_page_text', {});
check('login succeeds', /Secure Area/.test(txt.text ?? ''));

if (!noNetwork) {
    console.log('\n[captcha detection — real reCAPTCHA demo]');
    await call('browser_navigate', { url: 'https://www.google.com/recaptcha/api2/demo', waitUntil: 'load' });
    await call('browser_wait', { ms: 2500 });
    snap = await call('browser_snapshot', {});
    console.log(snap.snapshot?.split('\n').slice(0, 8).map((l) => '    ' + l).join('\n'));
    check('captcha flagged', snap.captcha?.provider === 'recaptcha', JSON.stringify(snap.captcha));
    check('captcha iframe controls visible in snapshot', /\[frame f\d+/.test(snap.snapshot ?? ''));

    console.log('\n[real site login — the-internet.herokuapp.com]');
    await call('browser_navigate', { url: 'https://the-internet.herokuapp.com/login' });
    snap = await call('browser_snapshot', {});
    await call('browser_fill_input', { ref: refOf(snap.snapshot, /Username/), value: 'tomsmith' });
    await call('browser_fill_input', { ref: refOf(snap.snapshot, /Password/), value: 'SuperSecretPassword!' });
    await call('browser_click_element', { ref: refOf(snap.snapshot, /Login/) });
    txt = await call('browser_get_page_text', {});
    check('real login succeeds', /You logged into a secure area/.test(txt.text ?? ''));

    console.log('\n[navigation timing: waitUntil]');
    for (const wu of ['commit', 'domcontentloaded', 'load']) {
        const t0 = Date.now();
        await call('browser_navigate', { url: 'https://example.com', waitUntil: wu });
        console.log(`    ${wu.padEnd(17)} ${Date.now() - t0}ms`);
    }
}

// screen-rect -> OS click (headed only)
if (headed) {
    console.log('\n[get_element_screen_rect -> real OS click]');
    await call('browser_navigate', { url: `${base}/` });
    snap = await call('browser_snapshot', {});
    const top = refOf(snap.snapshot, /Top button/);
    const r = await call('browser_get_element_screen_rect', { ref: top });
    console.log('    ', JSON.stringify({ cx: r.centerX, cy: r.centerY, dpr: r.chromeInsets?.dpr, win: r.window }));
    check('screen rect returned', typeof r.centerX === 'number');
    if (typeof r.centerX === 'number' && process.platform === 'win32') {
        const dpr = r.chromeInsets?.dpr ?? 1;
        const ps = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public class W { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint f,uint x,uint y,uint d,int e); }
"@
[W]::SetProcessDPIAware() | Out-Null
[W]::SetCursorPos(${Math.round(r.centerX * dpr)}, ${Math.round(r.centerY * dpr)}) | Out-Null
Start-Sleep -Milliseconds 200
[W]::mouse_event(2,0,0,0,0); [W]::mouse_event(4,0,0,0,0)`;
        spawnSync('powershell', ['-NoProfile', '-Command', ps], { stdio: 'ignore' });
        await call('browser_wait', { ms: 400 });
        txt = await call('browser_get_page_text', {});
        check('OS click at mapped coords hit the button', /top-clicked/.test(txt.text ?? ''), (txt.text ?? '').slice(-40).replace(/\n/g, ' '));
    }
} else {
    const r = await call('browser_get_element_screen_rect', { ref: 'e1' });
    check('headless screen_rect gives a clear unsupported error', r.__error && /visible window|headed/i.test(r.__text ?? ''), (r.__text ?? '').slice(0, 90));
}

await s.close();

// =============================================================================================
console.log('\n== Session 2: persistent profile keeps the login ==');
s = await connect({ BROWSER_AGENT_USER_DATA_DIR: profileDir });
({ call } = s);
await call('browser_navigate', { url: `${base}/login` });
snap = await call('browser_snapshot', {});
await call('browser_fill_input', { ref: refOf(snap.snapshot, /Username/), value: 'tomsmith' });
await call('browser_fill_input', { ref: refOf(snap.snapshot, /Password/), value: 'secret' });
await call('browser_click_element', { ref: refOf(snap.snapshot, /"Login"/) });
await s.close();
await new Promise((r) => setTimeout(r, 800));
s = await connect({ BROWSER_AGENT_USER_DATA_DIR: profileDir });
({ call } = s);
await call('browser_navigate', { url: `${base}/secure` });
txt = await call('browser_get_page_text', {});
check('session survives browser restart (profile)', /Secure Area/.test(txt.text ?? ''));
await s.close();

server.close();
const failed = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
if (failed.length) console.log('FAILED:', failed.map((f) => f.name).join('; '));
process.exit(failed.length ? 1 : 0);
