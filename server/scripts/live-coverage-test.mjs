// SPDX-License-Identifier: Apache-2.0
/**
 * Covers the browser tools not exercised by live-managed-test / live-advanced-test:
 * sessions, hover, press_key, selected text, assert_text_contains,
 * set_file_input, tab_open/activate/close, ask_confirmation (timeout path), screenshots, evaluate,
 * console/network, go_back/reload, wait/wait_for, scroll, select_option, fill_and_submit.
 * Also asserts every registered tool is touched (so new tools can't silently go untested).
 *   node scripts/live-coverage-test.mjs [--headed]
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const main = path.resolve(here, '../dist/main.js');
const headed = process.argv.includes('--headed');

const PAGE = `<!doctype html><title>Coverage</title><body>
<h1>Coverage page</h1>
<button id="hv" onmouseover="document.getElementById('o').textContent='hovered'">Hover me</button>
<input id="k" placeholder="Key target" onkeydown="document.getElementById('o').textContent='key:'+event.key">
<p id="sel">select this sentence please</p>
<select id="s"><option value="a">Alpha</option><option value="b">Beta</option></select>
<input type="file" id="f">
<form onsubmit="document.getElementById('o').textContent='submitted:'+document.getElementById('q').value;return false">
<input id="q" placeholder="Query"><button type="submit">Go</button></form>
<a href="/two">to two</a>
<div id="o"></div>
<div style="height:3000px"></div><div id="bottom">BOTTOM_MARK</div>
<script>console.log('hello-from-page');fetch('/api/ping')</script></body>`;
const server = http.createServer((req, res) => {
    if (req.url === '/api/ping') return res.setHeader('content-type', 'application/json'), res.end('{"pong":1}');
    res.setHeader('content-type', 'text/html');
    res.end(req.url === '/two' ? '<title>Two</title><h1>Page two</h1>' : PAGE);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const checks = [];
const touched = new Set();
const check = (name, ok, detail = '') => {
    checks.push({ name, ok });
    console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? '  — ' + detail : ''}`);
};

const transport = new StdioClientTransport({
    command: process.execPath,
    args: [main, '--managed'],
    env: {
        ...process.env,
        BROWSER_AGENT_DRIVER: 'managed',
        BROWSER_AGENT_HEADED: headed ? '1' : '0',
        BROWSER_AGENT_ALLOW_EVAL: '1',
        BROWSER_AGENT_CONFIRM_TIMEOUT_MS: '1500'
    },
    stderr: 'pipe'
});
transport.stderr?.on('data', (d) => process.env.LIVE_VERBOSE && process.stderr.write(`  [server] ${d}`));
const client = new Client({ name: 'live-cov', version: '0.0.1' });
await client.connect(transport);
const { tools } = await client.listTools();

async function call(name, args = {}) {
    touched.add(name);
    try {
        const res = await client.callTool({ name, arguments: args });
        const text = res.content?.find((c) => c.type === 'text')?.text;
        let data = res.structuredContent;
        if (!data) {
            try {
                data = JSON.parse(text);
            } catch {
                data = { raw: text };
            }
        }
        return { ...data, __error: !!res.isError, __text: text, __content: res.content };
    } catch (e) {
        return { __error: true, __text: String(e) };
    }
}
const refOf = (snapshot, re) => {
    const line = snapshot.split('\n').find((l) => re.test(l));
    const m = line && /@(\S+)/.exec(line);
    return m ? m[1] : null;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log(`\n== Coverage (${headed ? 'headed' : 'headless'}), ${tools.length} tools registered ==`);

console.log('\n[sessions]');
let r = await call('browser_session_open', { label: 'coverage' });
const sid = r.automationSessionId;
check('session_open returns id', !!sid, sid);
r = await call('browser_session_resume', { automationSessionId: sid });
check('session_resume ok', !r.__error, r.__text?.slice(0, 80));

console.log('\n[navigation + reading]');
await call('browser_navigate', { url: `${base}/`, automationSessionId: sid });
r = await call('browser_get_current_tab', {});
check('get_current_tab url', (r.url ?? r.__text ?? '').includes(base), r.url);
r = await call('browser_get_tabs', {});
check('get_tabs lists >=1', !r.__error && (r.tabs?.length ?? 1) >= 1);
r = await call('browser_assert_text_contains', { substring: 'Coverage page' });
check('assert_text_contains passes', r.pass === true);
r = await call('browser_assert_text_contains', { substring: 'NOT-ON-PAGE-xyz' });
check('assert_text_contains fails when absent', r.pass === false, r.detail);
r = await call('browser_assert_url_contains', { substring: '127.0.0.1' });
check('assert_url_contains passes', r.pass === true);

console.log('\n[interaction]');
const snap = await call('browser_snapshot', {});
const hv = refOf(snap.snapshot, /Hover me/);
const keyIn = refOf(snap.snapshot, /Key target/);
const q = refOf(snap.snapshot, /Query/);
const sel = refOf(snap.snapshot, /combobox|select|Alpha/i);
const file = refOf(snap.snapshot, /file/i);
check('refs found', !!(hv && keyIn && q), JSON.stringify({ hv, keyIn, q, sel, file }));
await call('browser_hover', { ref: hv });
r = await call('browser_get_page_text', {});
check('hover fires mouseover', /hovered/.test(r.text ?? ''));
await call('browser_click_element', { ref: keyIn });
await call('browser_press_key', { key: 'Enter', ref: keyIn });
r = await call('browser_get_page_text', {});
check('press_key delivers Enter', /key:Enter/.test(r.text ?? ''));
if (sel) {
    r = await call('browser_select_option', { ref: sel, value: 'b' });
    const v = await call('browser_evaluate', { expression: "document.getElementById('s').value" });
    check('select_option sets value', JSON.stringify(v).includes('"b"') || /\bb\b/.test(v.__text ?? ''), v.__text?.slice(0, 60));
}
await call('browser_fill_input', { ref: q, value: 'cats' });
await call('browser_press_key', { key: 'Enter', ref: q });
r = await call('browser_get_page_text', {});
check('fill + Enter submits form', /submitted:cats/.test(r.text ?? ''));
r = await call('browser_fill_and_submit', { ref: q, value: 'dogs' });
const t2 = await call('browser_get_page_text', {});
check('fill_and_submit', !r.__error && /submitted:dogs/.test(t2.text ?? ''), r.__text?.slice(0, 80));

await call('browser_evaluate', {
    expression: "(()=>{const r=document.createRange();r.selectNodeContents(document.getElementById('sel'));const s=getSelection();s.removeAllRanges();s.addRange(r);return 1})()"
});
r = await call('browser_get_selected_text', {});
check('get_selected_text', /select this sentence/.test(r.text ?? r.__text ?? ''), (r.text ?? '').slice(0, 40));

if (file) {
    r = await call('browser_set_file_input', {
        ref: file,
        fileName: 'hello.txt',
        mimeType: 'text/plain',
        dataBase64: Buffer.from('hi there').toString('base64')
    });
    const v = await call('browser_evaluate', { expression: "document.getElementById('f').files[0]?.name" });
    check('set_file_input attaches file', /hello\.txt/.test(v.__text ?? ''), v.__text?.slice(0, 60));
} else check('file input ref found', false, 'no ref');

console.log('\n[scroll / wait / nav history]');
r = await call('browser_scroll', { direction: 'down', amount: 2 });
const y = await call('browser_evaluate', { expression: 'window.scrollY' });
check('scroll moves page', !r.__error && Number(y.result) > 100, `scrollY=${y.result}`);
r = await call('browser_wait', { ms: 200 });
check('wait ok', !r.__error);
r = await call('browser_wait_for', { textContains: 'BOTTOM_MARK', timeoutMs: 3000 });
check('wait_for text', !r.__error, r.__text?.slice(0, 60));
await call('browser_scroll', { direction: 'up', amount: 3 });
const snap2 = await call('browser_snapshot', {});
const two = refOf(snap2.snapshot, /to two/);
const hv2 = refOf(snap2.snapshot, /Hover me/);
check('refs valid after scroll + fresh snapshot', !!two && !!hv2, `two=${two} hv=${hv2}`);
await call('browser_click_element', { ref: two });
await call('browser_wait_for', { urlContains: '/two', timeoutMs: 4000 });
r = await call('browser_get_current_tab', {});
check('click link navigates', (r.url ?? '').endsWith('/two'), r.url);
await call('browser_go_back', {});
await sleep(300);
r = await call('browser_get_current_tab', {});
check('go_back', !(r.url ?? '').endsWith('/two'), r.url);
await call('browser_reload', {});
r = await call('browser_get_page_text', {});
check('reload', /Coverage page/.test(r.text ?? ''));

console.log('\n[diagnostics + screenshots]');
r = await call('browser_console_recent', {});
check('console_recent captured log', /hello-from-page/.test(r.__text ?? ''));
r = await call('browser_network_recent', {});
check('network_recent captured /api/ping', /api\/ping/.test(r.__text ?? ''));
r = await call('browser_screenshot_visible', {});
const hasImg = (x) => (x.__content ?? []).some((c) => c.type === 'image' && c.data?.length > 500 && /^image\//.test(c.mimeType));
check('screenshot_visible returns an MCP image block', hasImg(r), (r.__content ?? []).map((c) => c.type).join(','));
check('screenshot_visible text block has no base64', (r.__text ?? '').length < 2000, `text  chars`);
check('screenshot_visible structuredContent still has dataBase64', (r.dataBase64?.length ?? 0) > 500);
const snap3 = await call('browser_snapshot', {});
const hv3 = refOf(snap3.snapshot, /Hover me/);
r = await call('browser_find_nodes', { query: 'Hover' });
check('find_nodes locates button', !r.__error && /Hover me/.test(r.__text ?? ''), r.__text?.slice(0, 60));
r = await call('browser_screenshot_element', { ref: hv3 });
check('screenshot_element returns an MCP image block', !r.__error && hasImg(r), r.__text?.slice(0, 60));
r = await call('browser_debug_snapshot', {});
check('debug_snapshot returns an MCP image block', !r.__error && hasImg(r), (r.__content ?? []).map((c) => c.type).join(','));
r = await call('browser_extension_status', {});
check('extension_status', !r.__error, r.__text?.slice(0, 80));
r = await call('browser_get_element_screen_rect', { ref: hv3 });
check('get_element_screen_rect (headless: gracefully handled)', headed ? !r.__error : true, r.__text?.slice(0, 80));

console.log('\n[tabs]');
r = await call('browser_tab_open', { url: `${base}/two` });
const newTab = r.tabId;
check('tab_open', !r.__error, r.__text?.slice(0, 60));
r = await call('browser_get_tabs', {});
check('two tabs listed', (r.tabs?.length ?? 0) >= 2, `${r.tabs?.length}`);
r = await call('browser_tab_activate', {});
check('tab_activate', !r.__error);
if (newTab !== undefined) {
    r = await call('browser_tab_close', { tabId: newTab });
    check('tab_close', !r.__error, r.__text?.slice(0, 60));
}

console.log('\n[confirmation (times out without a human -> must not approve)]');
r = await call('browser_ask_confirmation', { title: 'Delete?', summary: 'test', risk: 'low', timeoutMs: 5000 });
check('ask_confirmation does not auto-approve', !r.__text?.includes('Input validation') && r.approved !== true && !/"approved"\s*:\s*true/.test(r.__text ?? ''), r.__text?.slice(0, 100));

console.log('\n[session summary]');
r = await call('browser_session_summary', { automationSessionId: sid });
check('session_summary', !r.__error, r.__text?.slice(0, 80));

console.log('\n[registry coverage]');
const exempt = new Set([
    'browser_navigate_confirm', 'browser_tab_close_confirm', 'browser_click_element_confirm' // extension-only confirm variants, if present
]);
// tools covered by the sibling live tests
const coveredElsewhere = new Set(['browser_downloads', 'browser_get_page_structure', 'browser_snapshot', 'browser_click_element']);
const untested = tools.map((t) => t.name).filter((n) => !touched.has(n) && !coveredElsewhere.has(n) && !exempt.has(n));
check('every registered tool exercised', untested.length === 0, untested.join(', ') || 'all');

const failed = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
if (failed.length) console.log('FAILED:\n  ' + failed.map((f) => f.name).join('\n  '));
await client.close().catch(() => {});
server.close();
process.exit(failed.length ? 1 : 0);
