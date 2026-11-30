// SPDX-License-Identifier: Apache-2.0
import { execFileSync, spawn } from 'node:child_process';
import readline from 'node:readline';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { infoFile, runDaemon } from './daemon.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAIN = path.join(__dirname, 'main.mjs');

function readInfo() {
  try {
    return JSON.parse(fs.readFileSync(infoFile(), 'utf8'));
  } catch {
    return null;
  }
}

function request(info, method, urlPath, body, auth = true) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: info.httpPort,
        path: urlPath,
        method,
        headers: {
          ...(auth ? { authorization: `Bearer ${info.token}` } : {}),
          ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}),
        },
        timeout: 200_000,
      },
      (res) => {
        let buf = '';
        res.on('data', (c) => (buf += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, json: JSON.parse(buf) });
          } catch {
            reject(new Error(`bad response (${res.statusCode}): ${buf.slice(0, 200)}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('daemon request timed out')));
    if (data) req.write(data);
    req.end();
  });
}

async function alive(info) {
  if (!info) return false;
  try {
    const r = await request(info, 'GET', '/health', undefined, false);
    return r.status === 200;
  } catch {
    return false;
  }
}

/** Return daemon info, starting a detached daemon if none is running. */
async function ensureDaemon() {
  let info = readInfo();
  if (await alive(info)) return info;
  const child = spawn(process.execPath, [MAIN, 'daemon', '--detached'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  for (let i = 0; i < 80; i++) {
    await new Promise((r) => setTimeout(r, 250));
    info = readInfo();
    if (await alive(info)) return info;
  }
  throw new Error('daemon did not start (run `browser-agent daemon` to see errors)');
}

export async function callTool(tool, args = {}, profile) {
  const info = await ensureDaemon();
  const r = await request(info, 'POST', '/call', { tool, args, ...(profile ? { profile: String(profile) } : {}) });
  if (r.status !== 200) throw new Error(r.json?.error ?? `daemon error ${r.status}`);
  return r.json;
}

// ---- arg parsing ------------------------------------------------------------------------------

function parseValue(v) {
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

/** Split argv into positionals and --flags (--flag value, --flag=value, --bool). */
export function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, inline] = a.slice(2).split(/=(.*)/s, 2);
      if (inline !== undefined) flags[k] = parseValue(inline);
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) flags[k] = parseValue(argv[++i]);
      else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

/** `{"a":1}` or key=value pairs -> object. */
export function argsFrom(rest) {
  if (rest.length === 1 && rest[0].trim().startsWith('{')) return JSON.parse(rest[0]);
  const o = {};
  for (const r of rest) {
    const i = r.indexOf('=');
    if (i < 1) throw new Error(`expected key=value or a JSON object, got "${r}"`);
    o[r.slice(0, i)] = parseValue(r.slice(i + 1));
  }
  return o;
}

// ---- output -----------------------------------------------------------------------------------

function show(out, flags) {
  if (flags.json) {
    console.log(JSON.stringify(out, null, 2));
    return out.isError ? 1 : 0;
  }
  for (const c of out.content) {
    if (c.type === 'image') console.log(`image: ${c.path}`);
    else if (c.type === 'text') {
      try {
        const j = JSON.parse(c.text);
        const { automationSessionId, tier, needsEvidenceAfterNavigate, ...rest } = j; // server bookkeeping
        console.log(JSON.stringify(rest, null, 2));
      } catch {
        console.log(c.text);
      }
    }
  }
  return out.isError ? 1 : 0;
}

/** --on <text>: make the tab whose URL or title contains <text> this agent's default tab before the command. */
async function selectOn(flags) {
  if (flags.on === undefined || flags.on === true) return null;
  const out = await callTool('browser_use_tab', { match: String(flags.on) }, flags.profile);
  return out.isError ? out : null;
}

async function run(tool, args, flags) {
  const failed = await selectOn(flags);
  if (failed) return show(failed, flags);
  if (flags.tab !== undefined && args.tabId === undefined) args.tabId = Number(flags.tab);
  const out = await callTool(tool, args, flags.profile);
  return show(out, flags);
}

/** Text currently on the system clipboard (for --clip). */
export function clipboardText() {
  try {
    if (process.platform === 'win32') {
      return execFileSync('powershell', ['-NoProfile', '-Command', 'Get-Clipboard -Raw'], { encoding: 'utf8', windowsHide: true }).trim();
    }
    if (process.platform === 'darwin') return execFileSync('pbpaste', { encoding: 'utf8' }).trim();
    return execFileSync('xclip', ['-selection', 'clipboard', '-o'], { encoding: 'utf8' }).trim();
  } catch {
    throw new Error('could not read the clipboard');
  }
}

/** A URL given as "-" is read from stdin (pipe it in: no shell escaping at all). */
async function urlArg(flags, value) {
  if (flags.clip) return clipboardText();
  if (value === '-') {
    let buf = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) buf += chunk;
    return buf.trim();
  }
  return value;
}

/** Split a typed line into words; "double" and 'single' quotes group words and a backslash escapes a space or quote. Nothing else is special. */
export function splitLine(line) {
  const out = [];
  let cur = '';
  let quote = null;
  let has = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    // A backslash escapes a following space or quote (so \" and "\ " work); before anything else it is literal,
    // which keeps Windows paths like C:\temp\x and \\server\share intact.
    if (ch === '\\' && i + 1 < line.length && /[\s"']/.test(line[i + 1])) {
      cur += line[++i];
      has = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur !== '' || has) out.push(cur);
      cur = '';
      has = false;
    } else cur += ch;
  }
  if (cur !== '' || has) out.push(cur);
  return out;
}

// ---- commands ---------------------------------------------------------------------------------

export const CONTROL_USAGE = `Control the browser from a shell (no MCP host needed). The first command starts a background daemon;
the Chrome extension (v0.2.2+) auto-connects to it.

  browser-agent daemon [--ws-port n] [--http-port n]   run the daemon in the foreground
  browser-agent stop                                   stop the daemon
  browser-agent status                                 daemon + whether the extension is connected
  browser-agent wait [--timeout 60]                    wait until the extension is connected
  browser-agent tools [--json] [name]                  list tools (or show one tool's schema)
  browser-agent call <tool> [json | key=value ...]     call any tool
  browser-agent profiles                               Chrome profiles that have the extension connected
  browser-agent use <label>                            send following commands to that profile ('use ""' = default)
  (any command)  --profile <label>                     run just this command on that profile
  browser-agent shell                                  interactive prompt: no shell quoting problems with & ? % in URLs
  (URLs with & ? % break in most shells unless quoted: see docs/SHELL_QUOTING.md)
  browser-agent open <url> | open --clip | open -      open a new tab and work on it (--clip: URL from the clipboard; '-': URL from stdin; same for nav)
  browser-agent use-tab <text | tab id>                work on the tab whose URL or title contains <text>
  (any command)  --on <text>                           run that command on the tab matching <text>

Shortcuts (all accept --tab <id> and --json):
  tabs | windows | snapshot | text
  nav <url> | click <ref> | dblclick <ref> | rclick <ref> | fill <ref> <text> | press <key>
  drag <ref> <toRef> | scroll <up|down> | wait-for <text>
  click --x n --y n [--on-shot] [--right] [--hold ms] [--audit] [--engine cdp] | wheel --x n --y n --dy n | wait-change [--change] [--region x,y,w,h] [--timeout s]
  shot [--region x,y,w,h] [--scale n] [--full] [--restore] [--out file] [--mode auto|cdp|visible]   (--restore: briefly un-minimize a minimized window)
  viewport <mobile|tablet|laptop|desktop|WxH> | scheme <light|dark|none> | reset
  record start | record stop <name> [--gif]
  window open [url] [--width n --height n | --phone | --tablet]   (--phone: real 375 px page in a popup window) | window focus <id> | window resize <id> --width n --height n
  clip read | clip write <text>
`;

/** "x,y,w,h" in page pixels. */
function parseRegion(v) {
  const p = String(v).split(',').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isFinite(n)) || p[2] <= 0 || p[3] <= 0) throw new Error('--region needs x,y,w,h in page pixels, e.g. --region 100,40,200,60');
  return { x: p[0], y: p[1], w: p[2], h: p[3] };
}

function parseSize(s) {
  const m = /^(\d+)x(\d+)$/.exec(s);
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null;
}

export async function control(cmd, rest) {
  const { pos, flags } = parseArgs(rest);
  switch (cmd) {
    case 'daemon': {
      const info = await runDaemon({
        wsPort: flags['ws-port'] ? Number(flags['ws-port']) : undefined,
        httpPort: flags['http-port'] ? Number(flags['http-port']) : undefined,
      });
      if (!flags.detached) {
        console.log(`browser-agent daemon: pid ${info.pid}, extension port ${info.wsPort}, control port ${info.httpPort}`);
        console.log('The Chrome extension connects on its own within ~30 s. Ctrl+C to stop.');
        console.log('"Pairing token needed" in the popup? The helper was started with --require-token: run  browser-agent token  and paste it in the popup (Advanced), then Connect.');
      }
      return 'keep-running';
    }
    case 'stop': {
      const info = readInfo();
      if (!(await alive(info))) {
        console.log('daemon is not running');
        return 0;
      }
      await request(info, 'POST', '/stop', {});
      console.log('daemon stopped');
      return 0;
    }
    case 'status': {
      const info = readInfo();
      if (!(await alive(info))) {
        console.log('daemon: not running (it starts on the first command)');
        return 1;
      }
      const out = await callTool('browser_get_tabs', {});
      const text = out.content.find((c) => c.type === 'text')?.text ?? '';
      const connected = !out.isError;
      console.log(`daemon: running (pid ${info.pid}, extension port ${info.wsPort}, control port ${info.httpPort})`);
      console.log(`extension: ${connected ? 'connected' : 'NOT connected'}${connected ? '' : ' (reload the extension or click Connect in its popup; if it says "Pairing token needed", paste the token from  browser-agent token )'}`);
      if (!connected && flags.json) console.log(text);
      return connected ? 0 : 1;
    }
    case 'wait': {
      const timeout = Number(flags.timeout ?? 60) * 1000;
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const out = await callTool('browser_get_tabs', {});
        if (!out.isError) {
          console.log('extension connected');
          return 0;
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
      console.error('timed out waiting for the extension');
      return 1;
    }
    case 'tools': {
      const info = await ensureDaemon();
      const r = await request(info, 'GET', '/tools');
      const list = r.json.tools;
      if (pos[0]) {
        const t = list.find((x) => x.name === pos[0] || x.name === `browser_${pos[0]}`);
        if (!t) {
          console.error(`no tool "${pos[0]}"`);
          return 1;
        }
        console.log(JSON.stringify(t, null, 2));
        return 0;
      }
      if (flags.json) console.log(JSON.stringify(list, null, 2));
      else for (const t of list) console.log(`${t.name.padEnd(32)} ${(t.description ?? '').split('. ')[0].slice(0, 90)}`);
      return 0;
    }
    case 'call': {
      if (!pos[0]) throw new Error('usage: browser-agent call <tool> [json | key=value ...]');
      const tool = pos[0].startsWith('browser_') ? pos[0] : `browser_${pos[0]}`;
      return run(tool, argsFrom(pos.slice(1)), flags);
    }
    case 'shell': {
      console.log('browser-agent shell. Type commands as usual (open <url>, shot, tabs, use-tab <text>, ...). Quotes group words. "exit" quits.');
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'browser-agent> ' });
      rl.prompt();
      for await (const line of rl) {
        const words = splitLine(line.trim());
        if (words.length === 0) {
          rl.prompt();
          continue;
        }
        if (['exit', 'quit', 'q'].includes(words[0])) break;
        if (words[0] === 'help') {
          console.log(CONTROL_USAGE);
          rl.prompt();
          continue;
        }
        try {
          const r = await control(words[0], words.slice(1));
          if (r === undefined) console.log(`unknown command "${words[0]}" (type help)`);
        } catch (e) {
          console.error(e?.message ?? e);
        }
        rl.prompt();
      }
      return 0;
    }
    case 'use-tab': {
      if (flags.clear) return run('browser_use_tab', { clear: true }, flags);
      const id = pos[0] !== undefined && /^\d+$/.test(pos[0]) ? { tabId: Number(pos[0]) } : { match: pos.join(' ') };
      if (!id.tabId && !id.match) throw new Error('usage: browser-agent use-tab <url or title text | tab id> | --clear');
      return run('browser_use_tab', id, flags);
    }
    case 'open':
      return run('browser_tab_open', { url: await urlArg(flags, pos[0]), use: flags.use !== false }, flags);
    case 'profiles':
      return run('browser_profiles', {}, flags);
    case 'use':
      return run('browser_use_profile', { profile: pos[0] ?? '' }, flags);
    case 'tabs':
      return run('browser_get_tabs', {}, flags);
    case 'windows':
      return run('browser_window_list', {}, flags);
    case 'snapshot':
      return run('browser_snapshot', { includeText: flags.text === true }, flags);
    case 'text':
      return run('browser_get_page_text', {}, flags);
    case 'nav':
      return run('browser_navigate', { url: await urlArg(flags, pos[0]) }, flags);
    case 'click':
      // click --x 400 --y 300 [--on-shot] [--right] [--hold ms] [--audit] [--engine cdp]   (coordinates, for canvases and games)
      if (flags.x !== undefined || flags.y !== undefined) {
        if (!Number.isFinite(Number(flags.x)) || !Number.isFinite(Number(flags.y))) throw new Error('usage: browser-agent click --x <n> --y <n> [--on-shot] [--right] [--hold ms] [--audit] [--engine cdp]');
        return run('browser_click_at', {
          x: Number(flags.x), y: Number(flags.y),
          ...(flags.right ? { button: 'right' } : {}),
          ...(flags.hold ? { holdMs: Number(flags.hold) } : {}),
          ...(flags['on-shot'] ? { onShot: true } : {}),
          ...(flags.audit ? { audit: true } : {}),
          ...(flags.engine ? { engine: String(flags.engine) } : {}),
        }, flags);
      }
      return run('browser_click_element', { ref: pos[0], ...(flags.right ? { button: 'right' } : {}) }, flags);
    case 'wheel':
      if (!Number.isFinite(Number(flags.x)) || !Number.isFinite(Number(flags.y))) throw new Error('usage: browser-agent wheel --x <n> --y <n> --dy <n> [--dx n] [--on-shot] [--engine cdp]');
      return run('browser_wheel', {
        x: Number(flags.x), y: Number(flags.y), deltaY: Number(flags.dy ?? 0), deltaX: Number(flags.dx ?? 0),
        ...(flags['on-shot'] ? { onShot: true } : {}),
        ...(flags.engine ? { engine: String(flags.engine) } : {}),
      }, flags);
    case 'wait-change':
      return run('browser_wait_change', {
        mode: flags.change ? 'change' : 'settle',
        ...(flags.timeout ? { timeoutMs: Number(flags.timeout) * 1000 } : {}),
        ...(flags.region ? { region: parseRegion(flags.region) } : {}),
      }, flags);
    case 'dblclick':
      return run('browser_double_click', { ref: pos[0] }, flags);
    case 'rclick':
      return run('browser_right_click', { ref: pos[0] }, flags);
    case 'fill':
      return run('browser_fill_input', { ref: pos[0], value: pos.slice(1).join(' ') }, flags);
    case 'press':
      return run('browser_press_key', { key: pos[0] }, flags);
    case 'drag':
      return run('browser_drag', { ref: pos[0], toRef: pos[1] }, flags);
    case 'scroll':
      return run('browser_scroll', { direction: pos[0] ?? 'down', ...(flags.amount ? { amount: Number(flags.amount) } : {}) }, flags);
    case 'wait-for':
      return run('browser_wait_for', { textContains: pos.join(' '), timeoutMs: Number(flags.timeout ?? 10) * 1000 }, flags);
    case 'shot': {
      const failed = await selectOn(flags);
      if (failed) return show(failed, flags);
      const args = { ...(flags.region ? { region: parseRegion(flags.region) } : {}), ...(flags.scale ? { scale: Number(flags.scale) } : {}), mode: flags.mode ?? 'auto', fullPage: flags.full === true, restoreWindow: flags.restore === true, format: flags.png ? 'png' : 'jpeg' };
      if (flags.tab !== undefined) args.tabId = Number(flags.tab);
      const out = await callTool('browser_screenshot_visible', args, flags.profile);
      const img = out.content.find((c) => c.type === 'image');
      if (!img) return show(out, flags);
      if (flags.out) {
        fs.copyFileSync(img.path, String(flags.out));
        console.log(`image: ${path.resolve(String(flags.out))}`);
      } else console.log(`image: ${img.path}`);
      return 0;
    }
    case 'viewport': {
      const size = parseSize(pos[0] ?? '');
      return run('browser_set_viewport', size ?? { preset: pos[0] }, flags);
    }
    case 'scheme':
      return run('browser_set_color_scheme', { scheme: pos[0] }, flags);
    case 'reset':
      return run('browser_reset_emulation', {}, flags);
    case 'record':
      if (pos[0] === 'start') return run('browser_record_start', {}, flags);
      if (pos[0] === 'stop') return run('browser_record_stop', { name: pos[1], gif: flags.gif === true }, flags);
      throw new Error('usage: browser-agent record start | record stop <name> [--gif]');
    case 'window':
      if (pos[0] === 'open' && (flags.phone || flags.tablet)) {
        // A normal Chrome window cannot be narrower than ~516 px; a popup-type window can, so --phone gives a real
        // 375 px wide page (no zoom, no DevTools). Chrome adds ~16 px of frame, so ask for 16 px more than the page width.
        const phone = flags.phone === true;
        return run('browser_window_open', { url: pos[1], popup: phone, width: phone ? 391 : 784, height: phone ? 860 : 1000, ...(flags.focused === false ? { focused: false } : {}) }, flags);
      }
      if (pos[0] === 'open') return run('browser_window_open', { url: pos[1], ...(flags.width ? { width: Number(flags.width) } : {}), ...(flags.height ? { height: Number(flags.height) } : {}) }, flags);
      if (pos[0] === 'focus') return run('browser_window_focus', { windowId: Number(pos[1]) }, flags);
      if (pos[0] === 'resize') return run('browser_window_resize', { windowId: Number(pos[1]), ...(flags.width ? { width: Number(flags.width) } : {}), ...(flags.height ? { height: Number(flags.height) } : {}), ...(flags.state ? { state: flags.state } : {}) }, flags);
      throw new Error('usage: browser-agent window open|focus|resize ...');
    case 'clip':
      if (pos[0] === 'read') return run('browser_clipboard_read', {}, flags);
      if (pos[0] === 'write') return run('browser_clipboard_write', { text: pos.slice(1).join(' ') }, flags);
      throw new Error('usage: browser-agent clip read | clip write <text>');
    default:
      return undefined;
  }
}

export const CONTROL_COMMANDS = new Set([
  'daemon', 'stop', 'status', 'wait', 'tools', 'call', 'profiles', 'use', 'use-tab', 'open', 'shell', 'tabs', 'windows', 'snapshot', 'text', 'nav', 'click', 'dblclick',
  'rclick', 'fill', 'press', 'drag', 'scroll', 'wait-for', 'wheel', 'wait-change', 'shot', 'viewport', 'scheme', 'reset', 'record', 'window', 'clip',
]);
