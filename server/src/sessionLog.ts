// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { resolveSessionLogPath } from './arBrowserPaths.js';

export type SessionLogEntry = {
    ts: string;
    seq: number;
    automationSessionId: string;
    tool: string;
    args: Record<string, unknown>;
    ok: boolean;
    isError?: boolean;
    errorExcerpt?: string;
    url?: string;
    nodeCount?: number;
    structureEmpty?: boolean;
    structureHint?: string;
    textLength?: number;
    screenshotPath?: string;
    resultExcerpt?: string;
};

export class SessionLogWriter {
    readonly filePath: string;
    readonly screenshotDir: string;
    private seq = 0;
    private stream: fs.WriteStream;

    constructor(filePath: string) {
        this.filePath = filePath;
        this.screenshotDir = `${filePath.replace(/\.jsonl$/i, '')}-screenshots`;
        fs.mkdirSync(this.screenshotDir, { recursive: true });
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        this.stream = fs.createWriteStream(filePath, { flags: 'a', encoding: 'utf8' });
    }

    static openFromEnv(): SessionLogWriter | null {
        const p = resolveSessionLogPath();
        if (!p) return null;
        return new SessionLogWriter(p);
    }

    append(entry: Omit<SessionLogEntry, 'ts' | 'seq'>): void {
        this.seq += 1;
        const row: SessionLogEntry = { ts: new Date().toISOString(), seq: this.seq, ...entry };
        this.stream.write(JSON.stringify(row) + '\n');
    }

    saveScreenshot(base64: string, mimeType: string): string {
        const ext = mimeType.includes('png') ? 'png' : 'jpg';
        const name = `${String(this.seq + 1).padStart(4, '0')}.${ext}`;
        const full = path.join(this.screenshotDir, name);
        fs.writeFileSync(full, Buffer.from(base64, 'base64'));
        return full;
    }

    close(): void {
        this.stream.end();
    }
}

type SummarizeExtras = { _screenshotB64?: string; _screenshotMime?: string };

export function summarizeToolResult(
    automationSessionId: string,
    tool: string,
    args: Record<string, unknown>,
    result: { isError?: boolean; structuredContent?: unknown; content?: Array<{ type?: string; text?: string }> }
): Omit<SessionLogEntry, 'ts' | 'seq'> & SummarizeExtras {
    let text = '';
    if (Array.isArray(result.content)) {
        text = result.content.map((c) => c.text ?? '').join('\n');
    }
    let structured: Record<string, unknown> | undefined;
    if (result.structuredContent && typeof result.structuredContent === 'object') {
        structured = result.structuredContent as Record<string, unknown>;
    } else {
        try {
            const parsed = JSON.parse(text) as unknown;
            if (parsed && typeof parsed === 'object') structured = parsed as Record<string, unknown>;
        } catch {
            /* plain */
        }
    }

    const isError =
        !!result.isError || /^(denied:|stale_ref:|not_connected:|navigate_discipline)/i.test(text.trim());
    const url =
        (structured?.['url'] as string | undefined) ??
        ((structured?.['diagnostics'] as Record<string, unknown> | undefined)?.['url'] as string | undefined);

    const structure = structured?.['structure'] as Record<string, unknown> | undefined;
    const nodes = (structure?.['nodes'] ?? structured?.['nodes']) as unknown[] | undefined;
    const nodeCount = Array.isArray(nodes) ? nodes.length : undefined;
    const diagnostics = structured?.['diagnostics'] as Record<string, unknown> | undefined;
    const textLength =
        (structured?.['sourceLength'] as number | undefined) ??
        ((structured?.['pageTextPreview'] as Record<string, unknown> | undefined)?.['sourceLength'] as
            | number
            | undefined);

    const screenshot = structured?.['screenshot'] as Record<string, unknown> | undefined;
    const shotB64 = screenshot?.['dataBase64'] as string | undefined;

    const base: Omit<SessionLogEntry, 'ts' | 'seq'> & SummarizeExtras = {
        automationSessionId,
        tool,
        args,
        ok: !isError,
        isError,
        errorExcerpt: isError ? text.slice(0, 500) : undefined,
        url,
        nodeCount,
        structureEmpty:
            nodeCount === 0 ? true : diagnostics?.['structureEmpty'] === true ? true : undefined,
        structureHint:
            (structure?.['emptyHint'] as string | undefined) ??
            (diagnostics?.['hint'] as string | undefined),
        textLength,
        resultExcerpt: text.slice(0, 1200)
    };

    if (shotB64) {
        base._screenshotB64 = shotB64;
        base._screenshotMime = String(screenshot?.['mimeType'] ?? 'image/jpeg');
    } else if (structured?.['dataBase64'] && tool.includes('screenshot')) {
        base._screenshotB64 = String(structured['dataBase64']);
        base._screenshotMime = String(structured['mimeType'] ?? 'image/jpeg');
    }

    return base;
}
