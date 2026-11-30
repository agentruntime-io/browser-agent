// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';

export function readMcpFile(filePath) {
  if (!fs.existsSync(filePath)) return { mcpServers: {} };
  const raw = fs.readFileSync(filePath, 'utf8');
  if (!raw.trim()) return { mcpServers: {} };
  const doc = JSON.parse(raw);
  // Keep every other top-level key (Claude Desktop stores preferences in the same file).
  const rest = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
  return { ...rest, mcpServers: rest.mcpServers ? { ...rest.mcpServers } : {} };
}

export function writeMcpFile(filePath, doc) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '').slice(0, 15);
    fs.copyFileSync(filePath, `${filePath}.bak-${stamp}`);
  }
  fs.writeFileSync(filePath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
}

function winPath(p) {
  return path.normalize(p);
}

export const MCP_SERVER_KEY = 'browser-agent';

// Earlier installs used this key. Install and uninstall remove it, so a host never lists the server twice.
export const LEGACY_MCP_SERVER_KEYS = ['browser-automation'];

// The helper needs no pairing step by default. `requireToken` adds --require-token, which makes it ask the extension for the
// pairing token (see `browser-agent token`). The old --insecure-no-token flag is never written: a re-run of install drops it.
export function serverEntry(nodeExe, mainJs, port, { requireToken = false } = {}) {
  return {
    command: nodeExe,
    args: [winPath(mainJs), ...(requireToken ? ['--require-token'] : [])],
    env: { BROWSER_AGENT_WS_PORT: String(port) },
  };
}

export function applyBrowserServer(doc, { nodeExe, mainJs, port, remove, requireToken }) {
  for (const legacy of LEGACY_MCP_SERVER_KEYS) delete doc.mcpServers[legacy];
  if (remove) {
    delete doc.mcpServers[MCP_SERVER_KEY];
  } else {
    doc.mcpServers[MCP_SERVER_KEY] = serverEntry(nodeExe, mainJs, port, { requireToken });
  }
  return doc;
}
