// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { arBrowserLogsDir } from './arBrowserPaths.js';
import type { SessionLogEntry } from './sessionLog.js';

export type SessionSummary = {
    automationSessionId: string;
    logPath: string;
    toolCount: number;
    errorCount: number;
    waitForTimeouts: number;
    toolsByName: Record<string, number>;
    firstTs?: string;
    lastTs?: string;
    durationMs?: number;
    urls: string[];
};

function parseLogLines(filePath: string): SessionLogEntry[] {
    const raw = fs.readFileSync(filePath, 'utf8');
    const rows: SessionLogEntry[] = [];
    for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try {
            rows.push(JSON.parse(line) as SessionLogEntry);
        } catch {
            /* skip */
        }
    }
    return rows;
}

export function resolveLogPathForSummary(explicit?: string): string | null {
    if (explicit?.trim()) return path.resolve(explicit.trim());
    const dir = arBrowserLogsDir();
    if (!fs.existsSync(dir)) return null;
    const files = fs
        .readdirSync(dir)
        .filter((f) => f.startsWith('ba-session-') && f.endsWith('.jsonl'))
        .map((f) => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs }))
        .sort((a, b) => b.m - a.m);
    return files[0] ? path.join(dir, files[0].f) : null;
}

export function summarizeSessionLog(
    automationSessionId: string,
    logPath: string
): SessionSummary {
    const rows = parseLogLines(logPath).filter((r) => r.automationSessionId === automationSessionId);
    const toolsByName: Record<string, number> = {};
    let errorCount = 0;
    let waitForTimeouts = 0;
    const urls = new Set<string>();

    for (const r of rows) {
        toolsByName[r.tool] = (toolsByName[r.tool] ?? 0) + 1;
        if (r.isError || !r.ok) errorCount++;
        if (r.tool === 'browser_wait_for' && r.resultExcerpt?.includes('"ok":false')) waitForTimeouts++;
        if (r.url) urls.add(r.url);
    }

    const firstTs = rows[0]?.ts;
    const lastTs = rows[rows.length - 1]?.ts;
    let durationMs: number | undefined;
    if (firstTs && lastTs) {
        durationMs = new Date(lastTs).getTime() - new Date(firstTs).getTime();
    }

    return {
        automationSessionId,
        logPath,
        toolCount: rows.length,
        errorCount,
        waitForTimeouts,
        toolsByName,
        firstTs,
        lastTs,
        durationMs,
        urls: [...urls]
    };
}
