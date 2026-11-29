// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function cursorConfigPath() {
  return path.join(os.homedir(), '.cursor', 'mcp.json');
}

export function claudeConfigPaths() {
  const out = [];
  const roaming = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const classic = path.join(roaming, 'Claude', 'claude_desktop_config.json');
  if (fs.existsSync(path.dirname(classic))) out.push(classic);

  const packages = path.join(process.env.LOCALAPPDATA || '', 'Packages');
  if (fs.existsSync(packages)) {
    for (const name of fs.readdirSync(packages)) {
      if (!name.startsWith('Claude_')) continue;
      const p = path.join(
        packages,
        name,
        'LocalCache',
        'Roaming',
        'Claude',
        'claude_desktop_config.json'
      );
      if (fs.existsSync(path.dirname(p))) out.push(p);
    }
  }
  return [...new Set(out)];
}

export function resolveTargets({ cursor, claude, claudePort, cursorPort }) {
  const targets = [];
  if (cursor) {
    targets.push({ label: 'Cursor', path: cursorConfigPath(), port: cursorPort });
  }
  if (claude) {
    const claudePaths = claudeConfigPaths();
    for (const p of claudePaths) {
      targets.push({ label: 'Claude', path: p, port: claudePort });
    }
    if (claudePaths.length === 0) {
      const roaming = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
      targets.push({
        label: 'Claude',
        path: path.join(roaming, 'Claude', 'claude_desktop_config.json'),
        port: claudePort,
      });
    }
  }
  return targets;
}
