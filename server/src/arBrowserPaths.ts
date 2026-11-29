// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** User data root: %USERPROFILE%\.ar_browser or ~/.ar_browser (override: BROWSER_AGENT_HOME). */
export function arBrowserRoot(): string {
    const override = process.env.BROWSER_AGENT_HOME?.trim();
    if (override) return path.resolve(override);
    return path.join(os.homedir(), '.ar_browser');
}

export function arBrowserLogsDir(): string {
    return path.join(arBrowserRoot(), 'logs');
}

export function arBrowserSessionsDir(): string {
    return path.join(arBrowserRoot(), 'sessions');
}

export function arBrowserSkillsDir(): string {
    return path.join(arBrowserRoot(), 'skills');
}

export function ensureArBrowserLayout(): void {
    for (const d of [
        arBrowserRoot(),
        arBrowserLogsDir(),
        path.join(arBrowserLogsDir(), 'screenshots'),
        arBrowserSessionsDir(),
        arBrowserSkillsDir()
    ]) {
        fs.mkdirSync(d, { recursive: true });
    }
}

/** Copy bundled skills into ~/.ar_browser when missing. */
export function bootstrapArBrowserAssets(): void {
    ensureArBrowserLayout();
    const serverSrc = path.dirname(fileURLToPath(import.meta.url));
    const repoRoot = path.resolve(serverSrc, '..', '..');
    const bundledSkills = path.join(repoRoot, 'skills');

    if (fs.existsSync(bundledSkills)) {
        for (const name of fs.readdirSync(bundledSkills)) {
            const src = path.join(bundledSkills, name);
            if (!fs.statSync(src).isDirectory()) continue;
            const dest = path.join(arBrowserSkillsDir(), name);
            syncBundledDirIfMissingOrOlder(src, dest);
        }
    }
}

function syncBundledDirIfMissingOrOlder(src: string, dest: string): void {
    const srcSkill = path.join(src, 'SKILL.md');
    const destSkill = path.join(dest, 'SKILL.md');
    if (!fs.existsSync(dest)) {
        copyDirRecursive(src, dest);
        return;
    }
    if (fs.existsSync(srcSkill) && fs.existsSync(destSkill)) {
        if (fs.statSync(srcSkill).mtimeMs > fs.statSync(destSkill).mtimeMs) {
            copyDirRecursive(src, dest);
        }
    }
}

function copyDirRecursive(src: string, dest: string): void {
    fs.mkdirSync(dest, { recursive: true });
    for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, ent.name);
        const d = path.join(dest, ent.name);
        if (ent.isDirectory()) copyDirRecursive(s, d);
        else fs.copyFileSync(s, d);
    }
}

export function resolveSessionLogPath(): string | null {
    const raw = process.env.BROWSER_AGENT_SESSION_LOG?.trim() ?? '';
    if (raw === '0' || raw.toLowerCase() === 'false' || raw.toLowerCase() === 'off') {
        return null;
    }
    ensureArBrowserLayout();
    if (raw === '1' || raw.toLowerCase() === 'true' || raw.toLowerCase() === 'on' || raw === '') {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        return path.join(arBrowserLogsDir(), `ba-session-${stamp}.jsonl`);
    }
    return path.resolve(raw);
}
