// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { summarizeSessionLog } from './sessionSummary.js';

const tmpFiles: string[] = [];

afterEach(() => {
    for (const f of tmpFiles) {
        try {
            fs.unlinkSync(f);
        } catch {
            /* ignore */
        }
    }
    tmpFiles.length = 0;
});

describe('summarizeSessionLog', () => {
    it('aggregates tools for a session id', () => {
        const logPath = path.join(os.tmpdir(), `ba-test-${Date.now()}.jsonl`);
        tmpFiles.push(logPath);
        const sid = 'as_test123';
        const lines = [
            {
                ts: '2026-05-19T10:00:00.000Z',
                seq: 1,
                automationSessionId: sid,
                tool: 'browser_navigate',
                args: {},
                ok: true,
                url: 'https://example.com'
            },
            {
                ts: '2026-05-19T10:00:05.000Z',
                seq: 2,
                automationSessionId: sid,
                tool: 'browser_get_page_text',
                args: {},
                ok: true
            },
            {
                ts: '2026-05-19T10:00:06.000Z',
                seq: 3,
                automationSessionId: 'other',
                tool: 'browser_wait_for',
                args: {},
                ok: false,
                isError: true
            }
        ];
        fs.writeFileSync(logPath, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');

        const summary = summarizeSessionLog(sid, logPath);
        expect(summary.toolCount).toBe(2);
        expect(summary.errorCount).toBe(0);
        expect(summary.toolsByName['browser_navigate']).toBe(1);
        expect(summary.urls).toEqual(['https://example.com']);
    });
});
