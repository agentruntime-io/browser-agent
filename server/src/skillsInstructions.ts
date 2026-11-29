// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { arBrowserSkillsDir } from './arBrowserPaths.js';

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n/;

function stripFrontmatter(raw: string): string {
    return raw.replace(FRONTMATTER, '').trim();
}

function compressWhitespace(s: string): string {
    return s.replace(/\s+/g, ' ').trim();
}

export function loadSkillBody(name: string): string | null {
    const p = path.join(arBrowserSkillsDir(), name, 'SKILL.md');
    if (!fs.existsSync(p)) return null;
    return stripFrontmatter(fs.readFileSync(p, 'utf8'));
}

/** LIGHT-tier excerpt for MCP instructions (full skills under ~/.ar_browser/skills/). */
export function skillsInstructionsAppendix(): string {
    const body = loadSkillBody('browser-agent');
    if (!body) {
        return ' Skills: see ~/.ar_browser/skills/browser-agent/SKILL.md after server bootstrap. ';
    }
    const lightStart = body.indexOf('### LIGHT');
    const heavyStart = body.indexOf('### HEAVY');
    let excerpt = body;
    if (lightStart >= 0 && heavyStart > lightStart) {
        excerpt = body.slice(lightStart, heavyStart);
    } else {
        excerpt = body.slice(0, 1800);
    }
    return (
        ' LIGHT workflow (full skill: ~/.ar_browser/skills/browser-agent/SKILL.md): ' +
        compressWhitespace(excerpt)
    );
}

export function listSkillNames(): string[] {
    const dir = arBrowserSkillsDir();
    if (!fs.existsSync(dir)) return [];
    return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, 'SKILL.md')))
        .map((d) => d.name)
        .sort();
}
