// SPDX-License-Identifier: Apache-2.0
// Builds the Chrome Web Store upload zip from extension/ on any machine (Windows, macOS, Linux).
//   node scripts/build-extension-zip.mjs            -> dist/AgentRuntime-Browser-Agent-<manifest version>.zip
// Needs PowerShell (Windows) or the `zip` command (macOS, Linux). The zip has manifest.json at its root, as the store requires.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extDir = path.join(root, 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
const outDir = path.join(root, 'dist');
fs.mkdirSync(outDir, { recursive: true });
const zipPath = path.join(outDir, `AgentRuntime-Browser-Agent-${manifest.version}.zip`);
if (fs.existsSync(zipPath)) fs.rmSync(zipPath);

// Everything the manifest points at must exist before we zip.
const needed = [
  manifest.background?.service_worker,
  manifest.action?.default_popup,
  ...Object.values(manifest.icons ?? {}),
  ...Object.values(manifest.action?.default_icon ?? {}),
].filter(Boolean);
const missing = needed.filter((f) => !fs.existsSync(path.join(extDir, f)));
if (missing.length) {
  console.error(`manifest points at missing files: ${missing.join(', ')}`);
  process.exit(1);
}

if (process.platform === 'win32') {
  execFileSync(
    'powershell',
    ['-NoProfile', '-Command', `Compress-Archive -Path '${path.join(extDir, '*')}' -DestinationPath '${zipPath}' -Force`],
    { stdio: 'inherit' }
  );
} else {
  execFileSync('zip', ['-r', '-q', zipPath, '.'], { cwd: extDir, stdio: 'inherit' });
}

const kb = Math.round(fs.statSync(zipPath).size / 1024);
console.log(`Created ${zipPath} (${kb} kB), extension version ${manifest.version}`);
console.log('Upload it in the Chrome Web Store developer dashboard.');
