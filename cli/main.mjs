#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applyBrowserServer, readMcpFile, writeMcpFile, MCP_SERVER_KEY } from './mcp.mjs';
import { resolveTargets } from './hosts.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SERVER_MAIN = path.join(REPO_ROOT, 'server', 'dist', 'main.js');
const EXTENSION_DIR = path.join(REPO_ROOT, 'extension');

function usage() {
  console.log(`browser-agent — install the browser MCP server for Cursor / Claude

Usage:
  browser-agent install [options]
  browser-agent uninstall [options]
  browser-agent doctor
  browser-agent paths
  browser-agent token                   print the pairing token (only needed if the helper runs with --require-token)
  browser-agent status | tabs | shot | call <tool> ...   control the browser from a shell (see: browser-agent help-control)

Install options:
  --cursor          Wire Cursor (~/.cursor/mcp.json)     (default: on)
  --no-cursor
  --claude          Wire Claude Desktop                  (default: on)
  --no-claude
  --port <n>        WebSocket port when only one host    (default: 18791)
  --cursor-port <n> Port for Cursor                      (default: 18791)
  --claude-port <n> Port for Claude                      (default: 18792)
  --require-token   Make the helper ask the extension for a pairing token (see: browser-agent token). Off by default.

Examples:
  npx @agentruntime-labs/browser-agent install
  browser-agent install --no-claude --port 18791
  browser-agent uninstall --claude
`);
}

function parseFlags(argv) {
  const flags = {
    cursor: true,
    claude: true,
    cursorPort: 18791,
    claudePort: 18792,
    requireToken: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--require-token') flags.requireToken = true;
    else if (a === '--cursor') flags.cursor = true;
    else if (a === '--no-cursor') flags.cursor = false;
    else if (a === '--claude') flags.claude = true;
    else if (a === '--no-claude') flags.claude = false;
    else if (a === '--port') flags.cursorPort = flags.claudePort = Number(argv[++i]);
    else if (a === '--cursor-port') flags.cursorPort = Number(argv[++i]);
    else if (a === '--claude-port') flags.claudePort = Number(argv[++i]);
    else if (a === '--help' || a === '-h') return { help: true };
  }
  return flags;
}

function nodeForMcp() {
  return process.execPath;
}

/** The pairing token and where it lives. The helper creates it on first start; this creates it earlier if needed. */
async function pairingToken() {
  const mod = await import(pathToFileURL(path.join(REPO_ROOT, 'server', 'dist', 'bridgeToken.js')).href);
  return { token: mod.loadOrCreateBridgeToken(), file: mod.bridgeTokenPath() };
}

function cmdInstall(flags) {
  if (!fs.existsSync(SERVER_MAIN)) {
    console.error(`MCP server not built.\n  Missing: ${SERVER_MAIN}\n  Run: cd server && npm install && npm run build`);
    process.exit(1);
  }
  const nodeExe = nodeForMcp();
  const targets = resolveTargets({
    cursor: flags.cursor,
    claude: flags.claude,
    cursorPort: flags.cursorPort,
    claudePort: flags.claudePort,
  });
  if (targets.length === 0) {
    console.error('Pick at least one host: --cursor and/or --claude');
    process.exit(1);
  }
  for (const t of targets) {
    const doc = readMcpFile(t.path);
    applyBrowserServer(doc, {
      nodeExe,
      mainJs: SERVER_MAIN,
      port: t.port,
      remove: false,
      requireToken: flags.requireToken,
    });
    writeMcpFile(t.path, doc);
    console.log(`Updated ${t.label}: ${t.path} (port ${t.port})`);
  }
  console.log(`
Next:
  1. Chrome extension: ${EXTENSION_DIR}
     (Chrome Web Store when published — until then: Load unpacked)
  2. Restart Cursor / Claude Desktop. The extension connects by itself.
`);
  if (flags.requireToken) {
    console.log(`The helper now asks for a pairing token. Pair each browser once: run
  npx @agentruntime-labs/browser-agent token
and paste the result into the extension popup (Advanced → Pairing token), then press Connect.
`);
  }
}

async function cmdToken() {
  if (!fs.existsSync(SERVER_MAIN)) {
    console.error(`MCP server not built.\n  Missing: ${SERVER_MAIN}\n  Run: cd server && npm install && npm run build`);
    process.exit(1);
  }
  const { token, file } = await pairingToken();
  // Token alone on stdout, so it can be piped: browser-agent token | clip
  console.log(token);
  console.error(
    `Paste it in the extension popup: Advanced → Pairing token, then Connect. Stored in ${file} (delete the file to make a new one). ` +
      'The helper only checks it when it runs with --require-token (or BROWSER_AGENT_REQUIRE_TOKEN=1).'
  );
}

function cmdUninstall(flags) {
  const targets = resolveTargets({
    cursor: flags.cursor,
    claude: flags.claude,
    cursorPort: 18791,
    claudePort: 18792,
  });
  for (const t of targets) {
    const doc = readMcpFile(t.path);
    applyBrowserServer(doc, { remove: true });
    writeMcpFile(t.path, doc);
    console.log(`Removed ${MCP_SERVER_KEY} from ${t.label}: ${t.path}`);
  }
}

function cmdDoctor() {
  const ok = fs.existsSync(SERVER_MAIN);
  console.log(`Repo root:     ${REPO_ROOT}`);
  console.log(`MCP server:    ${SERVER_MAIN} ${ok ? 'OK' : 'MISSING (run npm run build in server/)'}`);
  console.log(`Extension:     ${EXTENSION_DIR} ${fs.existsSync(EXTENSION_DIR) ? 'OK' : 'MISSING'}`);
  console.log(`Node:          ${process.version}`);
  process.exit(ok ? 0 : 1);
}

function cmdPaths() {
  console.log(JSON.stringify({ repoRoot: REPO_ROOT, serverMain: SERVER_MAIN, extensionDir: EXTENSION_DIR }, null, 2));
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'help-control') {
  const { CONTROL_USAGE } = await import('./control.mjs');
  console.log(CONTROL_USAGE);
  process.exit(0);
}
if (!cmd || cmd === '--help' || cmd === '-h') {
  usage();
  process.exit(cmd ? 0 : 1);
}

const CONTROL = new Set([
  'daemon', 'stop', 'status', 'wait', 'tools', 'call', 'profiles', 'use', 'use-tab', 'open', 'shell', 'tabs', 'windows', 'snapshot', 'text', 'nav', 'click', 'dblclick',
  'rclick', 'fill', 'press', 'drag', 'scroll', 'wait-for', 'wheel', 'wait-change', 'shot', 'viewport', 'scheme', 'reset', 'record', 'window', 'clip',
]);
if (CONTROL.has(cmd)) {
  const { control } = await import('./control.mjs');
  try {
    const code = await control(cmd, rest);
    if (code === 'keep-running') {
      // daemon: stay alive; the HTTP server and child process keep the event loop busy.
    } else process.exit(code ?? 0);
  } catch (e) {
    console.error(`browser-agent ${cmd}: ${e?.message ?? e}`);
    process.exit(1);
  }
} else {
const flags = parseFlags(rest);
if (flags.help) {
  usage();
  process.exit(0);
}

switch (cmd) {
  case 'install':
    cmdInstall(flags);
    break;
  case 'uninstall':
    cmdUninstall(flags);
    break;
  case 'doctor':
    cmdDoctor();
    break;
  case 'paths':
    cmdPaths();
    break;
  case 'token':
    await cmdToken();
    break;
  default:
    console.error(`Unknown command: ${cmd}`);
    usage();
    process.exit(1);
}
}
