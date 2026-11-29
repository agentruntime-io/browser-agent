// SPDX-License-Identifier: Apache-2.0
// Builds a Firefox copy of the extension from extension/ (the Chrome manifest stays as it is).
//   node scripts/build-firefox.mjs   -> extension-firefox/   (load manifest.json there via about:debugging)
//
// What differs from the Chrome build:
//   - background: Firefox has no extension service workers, it runs background.scripts as an event page.
//   - browser_specific_settings.gecko.id: Firefox wants an add-on id for Manifest V3.
//   - content_security_policy: without "upgrade-insecure-requests" so ws://127.0.0.1 stays plain ws (see below).
//   - no "debugger" permission (Firefox has no chrome.debugger; cdp.js already skips it when it is missing),
//     no minimum_chrome_version, and no web_accessible_resources (they only listed chrome-extension:// pages).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'extension');
const outDir = path.join(root, 'extension-firefox');

const GECKO_ID = 'browser-agent@agentruntime.io';
const GECKO_MIN_VERSION = '128.0'; // scripting world:'MAIN' and MV3 background event pages with modules

const manifest = JSON.parse(fs.readFileSync(path.join(srcDir, 'manifest.json'), 'utf8'));

const entry = manifest.background?.service_worker;
if (!entry) {
  console.error('extension/manifest.json has no background.service_worker to convert');
  process.exit(1);
}

delete manifest.minimum_chrome_version;
delete manifest.web_accessible_resources;
manifest.background = { scripts: [entry], type: manifest.background.type ?? 'module' };
manifest.permissions = (manifest.permissions ?? []).filter((p) => p !== 'debugger');
manifest.browser_specific_settings = { gecko: { id: GECKO_ID, strict_min_version: GECKO_MIN_VERSION } };
// Firefox's default Manifest V3 policy adds "upgrade-insecure-requests", which turns ws://127.0.0.1:<port> into
// wss:// (a TLS handshake the local helper cannot answer), so the extension never connects. Setting the policy
// ourselves drops that directive. Measured with a plain TCP listener: Firefox sent a TLS ClientHello, Chrome sends ws.
manifest.content_security_policy = { extension_pages: "script-src 'self'; object-src 'self'" };

// Everything the manifest points at must exist.
const needed = [
  entry,
  manifest.action?.default_popup,
  ...Object.values(manifest.icons ?? {}),
  ...Object.values(manifest.action?.default_icon ?? {}),
].filter(Boolean);
const missing = needed.filter((f) => !fs.existsSync(path.join(srcDir, f)));
if (missing.length) {
  console.error(`manifest points at missing files: ${missing.join(', ')}`);
  process.exit(1);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.cpSync(srcDir, outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

console.log(`Created ${outDir} (extension version ${manifest.version}, Firefox ${GECKO_MIN_VERSION} or newer)`);
console.log('Load it: Firefox > about:debugging#/runtime/this-firefox > Load Temporary Add-on > pick manifest.json in that folder.');
console.log('Then grant the site access: about:addons > AgentRuntime Browser Agent > Permissions > "Access your data for all websites".');
