// SPDX-License-Identifier: Apache-2.0
﻿/**
 * Live smoke test: spawns the MCP server in managed mode and drives it over stdio with a strict MCP client
 * (which validates structuredContent against each tool's outputSchema, like real clients do).
 *   node scripts/live-managed-test.mjs [--headed]
 * Requires network access.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const main = path.resolve(here, '../dist/main.js');
const headed = process.argv.includes('--headed');
const mode = headed ? 'headed' : 'headless';
const outDir = path.resolve(here, '../../.live-test');
fs.mkdirSync(outDir, { recursive: true });

const results = [];
const checks = [];

function parse(res) {
    if (res.structuredContent) return res.structuredContent;
    const t = res.content?.find((c) => c.type === 'text')?.text;
    try {
        return JSON.parse(t);
    } catch {
        return { raw: t };
    }
}

const transport = new StdioClientTransport({
    command: process.execPath,
    args: [main, '--managed'],
    env: {
        ...process.env,
        BROWSER_AGENT_DRIVER: 'managed',
        BROWSER_AGENT_HEADED: headed ? '1' : '0',
        BROWSER_AGENT_ALLOW_EVAL: '1',
        BROWSER_AGENT_SESSION_LOG: '0'
    },
    stderr: 'pipe'
});
transport.stderr?.on('data', (d) => process.stderr.write(`  [server] ${d}`));

const client = new Client({ name: 'live-test', version: '0.0.1' });
await client.connect(transport);

/** Call a tool; returns { data, isError }. A thrown McpError (schema mismatch) counts as failure. */
async function call(label, name, args = {}, { expectError = false } = {}) {
    const t0 = Date.now();
    let res;
    try {
        res = await client.callTool({ name, arguments: args });
    } catch (e) {
        const ms = Date.now() - t0;
        results.push({ label, name, ms, ok: false, error: String(e).slice(0, 300) });
        console.log(`✗ ${label} (${name}) ${ms}ms THROW ${String(e).slice(0, 200)}`);
        return { data: { error: String(e) }, isError: true };
    }
    const ms = Date.now() - t0;
    const data = parse(res);
    const ok = expectError ? !!res.isError : !res.isError;
    results.push({ label, name, ms, ok, error: ok ? undefined : JSON.stringify(data).slice(0, 300) });
    console.log(`${ok ? '✓' : '✗'} ${label} (${name}) ${ms}ms${ok ? '' : ' ' + JSON.stringify(data).slice(0, 250)}`);
    return { data, isError: !!res.isError };
}
function check(label, cond, detail = '') {
    checks.push({ label, ok: !!cond });
    console.log(`   ${cond ? '✔' : '✘'} ${label}${detail ? ' — ' + detail : ''}`);
}
const find = (nodes, pred) => nodes?.find(pred);

const tools = await client.listTools();
console.log(`Tools exposed: ${tools.tools.length} (mode=${mode})`);
await call('status', 'browser_extension_status');

// 1. static page (link sits right on the 720px fold)
await call('nav example.com', 'browser_navigate', { url: 'https://example.com' });
const s1 = (await call('structure example.com', 'browser_get_page_structure', {})).data;
check('example.com link found', s1.nodes?.some((n) => n.tag === 'a'), `nodes=${s1.nodes?.length}`);

// 2. form: fill + click + verify server received it
await call('nav form', 'browser_navigate', { url: 'https://httpbin.org/forms/post' });
const s2 = (await call('structure form', 'browser_get_page_structure', {})).data;
const cust = find(s2.nodes, (n) => /custname|customer name/i.test(n.name));
check('input label resolved (<label> text or name)', !!cust, cust?.name);
if (cust) await call('fill', 'browser_fill_input', { ref: cust.ref, value: 'Test User' });
const radio = find(s2.nodes, (n) => n.inputType === 'radio');
if (radio) await call('click radio', 'browser_click_element', { ref: radio.ref });
const submit = find(s2.nodes, (n) => n.tag === 'button');
if (submit) {
    await call('submit', 'browser_click_element', { ref: submit.ref });
    await call('wait url', 'browser_wait_for', { urlContains: '/post', timeoutMs: 8000 });
    const t = (await call('text', 'browser_get_page_text', {})).data;
    check('server echoed our value', /Test User/.test(t.text ?? ''));
}

// 3. wikipedia search -> Enter
await call('nav wikipedia', 'browser_navigate', { url: 'https://www.wikipedia.org' });
const s3 = (await call('structure wikipedia', 'browser_get_page_structure', {})).data;
const search = find(s3.nodes, (n) => n.tag === 'input' && /search/i.test(n.name + (n.inputType ?? '')));
check('wikipedia search input found', !!search);
const sel = find(s3.nodes, (n) => n.tag === 'select');
check('select name is short (not all options)', !sel || sel.name.length < 80, sel?.name?.slice(0, 60));
if (search) {
    await call('fill_and_submit composite', 'browser_fill_and_submit', { ref: search.ref, value: 'Model Context Protocol' });
    await call('wait results', 'browser_wait_for', { urlContains: 'wikipedia.org/wiki', timeoutMs: 10000 });
    const cur = (await call('current tab', 'browser_get_current_tab')).data;
    check('landed on article', /wikipedia\.org\/wiki\//.test(cur.url ?? ''), cur.url);
}

// 4. dense page
await call('nav HN', 'browser_navigate', { url: 'https://news.ycombinator.com' });
const s4 = (await call('structure HN', 'browser_get_page_structure', { maxNodes: 500 })).data;
const s4b = (await call('structure HN full', 'browser_get_page_structure', { viewportOnly: false, maxNodes: 500 })).data;
check('full page has more nodes than viewport', (s4b.nodes?.length ?? 0) > (s4.nodes?.length ?? 0), `${s4.nodes?.length} vs ${s4b.nodes?.length}`);
await call('scroll down', 'browser_scroll', { direction: 'down' });
const s4c = (await call('structure after scroll', 'browser_get_page_structure', {})).data;
check('scrollY advanced', (s4c.viewport?.scrollY ?? 0) > 0, `scrollY=${s4c.viewport?.scrollY}`);
await call('find_nodes links', 'browser_find_nodes', { tag: 'a', nameContains: 'comment' });

// 5. stale ref must produce a READABLE error (isError, not a schema McpError)
const staleRef = s4.nodes?.[0]?.ref;
await call('nav away', 'browser_navigate', { url: 'https://example.com' });
const stale = await call('click stale ref', 'browser_click_element', { ref: 'e999' }, { expectError: true });
check('stale ref error is readable', /stale_ref/.test(JSON.stringify(stale.data)), JSON.stringify(stale.data).slice(0, 120));
await call('bad tabId', 'browser_get_page_text', { tabId: 424242 }, { expectError: true });
await call('navigate to dead domain', 'browser_navigate', { url: 'https://this-domain-does-not-exist-xyz123.com' }, { expectError: true });

// 6. dropdown / hover / dialog / popup
await call('nav dropdown', 'browser_navigate', { url: 'https://the-internet.herokuapp.com/dropdown' });
const s6 = (await call('structure dropdown', 'browser_get_page_structure', {})).data;
const dd = find(s6.nodes, (n) => n.tag === 'select');
if (dd) {
    await call('select option', 'browser_select_option', { ref: dd.ref, by: 'label', value: 'Option 2' });
    const v = (await call('eval select value', 'browser_evaluate', { expression: "document.querySelector('select').value" })).data;
    check('select applied', v.result === '2', v.result);
}
await call('nav alerts', 'browser_navigate', { url: 'https://the-internet.herokuapp.com/javascript_alerts' });
const s7 = (await call('structure alerts', 'browser_get_page_structure', {})).data;
const alertBtn = find(s7.nodes, (n) => /JS Alert/i.test(n.name));
if (alertBtn) {
    await call('click alert button (dialog auto-handled)', 'browser_click_element', { ref: alertBtn.ref });
    const t = (await call('text after alert', 'browser_get_page_text', {})).data;
    check('page not frozen by alert', /You successfully clicked an alert/.test(t.text ?? ''));
}
await call('nav popup page', 'browser_navigate', { url: 'https://the-internet.herokuapp.com/windows' });
const s8 = (await call('structure popup page', 'browser_get_page_structure', {})).data;
const newWin = find(s8.nodes, (n) => /Click Here/i.test(n.name));
if (newWin) {
    await call('click target=_blank', 'browser_click_element', { ref: newWin.ref });
    const wnp = (await call('wait new page', 'browser_wait_for', { textContains: 'New Window', timeoutMs: 6000 })).data;
    check('wait_for followed popup (ok:true)', wnp.ok === true, JSON.stringify(wnp).slice(0, 100));
    const tabs = (await call('get_tabs', 'browser_get_tabs')).data;
    check('popup registered as 2nd tab', (tabs.tabs?.length ?? 0) >= 2, `tabs=${tabs.tabs?.length}`);
    check('popup is active tab', tabs.tabs?.find((t) => t.active)?.url?.includes('/windows/new'));
}

// 7. tabs
const opened = (await call('tab_open', 'browser_tab_open', { url: 'https://example.com' })).data;
if (opened.tabId) {
    const txt = (await call('read other tab by tabId', 'browser_get_page_text', { tabId: opened.tabId })).data;
    check('tabId routing works', /documentation examples/.test(txt.text ?? ''));
    await call('tab_close', 'browser_tab_close', { tabId: opened.tabId });
}

// 8. diagnostics
await call('console_recent', 'browser_console_recent', {});
await call('network_recent', 'browser_network_recent', {});
const eva = (await call('evaluate', 'browser_evaluate', { expression: '1+1' })).data;
check('evaluate returns 2', eva.result === '2', eva.result);
await call('assert_url', 'browser_assert_url_contains', { substring: 'the-internet' });
await call('debug_snapshot', 'browser_debug_snapshot', {});

// 9. screenshots
for (const fmt of ['jpeg', 'png']) {
    const shot = (await call(`screenshot ${fmt}`, 'browser_screenshot_visible', { format: fmt })).data;
    if (shot.dataBase64) fs.writeFileSync(path.join(outDir, `shot-${mode}.${fmt === 'jpeg' ? 'jpg' : 'png'}`), Buffer.from(shot.dataBase64, 'base64'));
}
await call('nav example for element shot', 'browser_navigate', { url: 'https://example.com' });
const s9 = (await call('structure', 'browser_get_page_structure', {})).data;
if (s9.nodes?.[0]) {
    const es = (await call('screenshot element', 'browser_screenshot_element', { ref: s9.nodes[0].ref })).data;
    if (es.dataBase64) fs.writeFileSync(path.join(outDir, `element-${mode}.png`), Buffer.from(es.dataBase64, 'base64'));
}

// 10. history
await call('nav example2', 'browser_navigate', { url: 'https://example.org' });
await call('go_back', 'browser_go_back', {});
await call('reload', 'browser_reload', {});

// 11. unsupported tools must fail readably
await call('screen rect (headless-unsupported)', 'browser_get_element_screen_rect', { ref: 'e1' }, { expectError: true });

await client.close();
fs.writeFileSync(path.join(outDir, `results-${mode}.json`), JSON.stringify({ results, checks }, null, 2));
const bad = results.filter((r) => !r.ok);
const badChecks = checks.filter((c) => !c.ok);
const slow = [...results].sort((a, b) => b.ms - a.ms).slice(0, 3).map((r) => `${r.label}=${r.ms}ms`);
console.log(`\n[${mode}] calls ${results.length - bad.length}/${results.length} ok; checks ${checks.length - badChecks.length}/${checks.length} ok`);
if (bad.length) console.log('failed calls:', bad.map((b) => b.label).join(', '));
if (badChecks.length) console.log('failed checks:', badChecks.map((b) => b.label).join(', '));
console.log('slowest:', slow.join(', '));
process.exit(bad.length || badChecks.length ? 1 : 0);


