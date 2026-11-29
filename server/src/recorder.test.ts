// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildConcatList, safeRecordingName, saveRecording } from './recorder.js';

function haveFfmpeg(): boolean {
    try {
        execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

describe('buildConcatList', () => {
    it('uses frame gaps as durations, floors at 0.04s, caps at 4s, repeats the last file', () => {
        const txt = buildConcatList(['/a/1.jpg', '/a/2.jpg', '/a/3.jpg'], [0, 10, 9000], 500);
        const lines = txt.trim().split('\n');
        expect(lines[0]).toBe("file '/a/1.jpg'");
        expect(lines[1]).toBe('duration 0.040');
        expect(lines[3]).toBe('duration 4.000');
        expect(lines[5]).toBe('duration 0.500');
        expect(lines[6]).toBe("file '/a/3.jpg'");
        expect(lines).toHaveLength(7);
    });

    it('normalises Windows paths and escapes quotes', () => {
        const txt = buildConcatList([String.raw`C:\tmp\it's.jpg`], [0]);
        expect(txt.split('\n')[0]).toBe(String.raw`file 'C:/tmp/it'\''s.jpg'`);
    });
});

describe('safeRecordingName', () => {
    it('strips unsafe characters and falls back to a timestamp', () => {
        expect(safeRecordingName('../My clip!!')).toBe('My-clip');
        expect(safeRecordingName('')).toMatch(/^rec-/);
    });
});

describe('saveRecording', () => {
    it('reports no frames without crashing', async () => {
        const out = await saveRecording([], { name: 'empty', outDir: mkdtempSync(join(tmpdir(), 'rec-')) });
        expect(out.frameCount).toBe(0);
        expect(out.encodeError).toContain('No frames');
    });

    it.skipIf(!haveFfmpeg())('encodes an mp4 from jpeg frames', async () => {
        const tmp = mkdtempSync(join(tmpdir(), 'rec-src-'));
        const jpg = join(tmp, 's.jpg');
        execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x200', '-frames:v', '1', jpg]);
        const data = readFileSync(jpg).toString('base64');
        const out = await saveRecording(
            [
                { tMs: 0, data },
                { tMs: 300, data },
                { tMs: 700, data }
            ],
            { name: 'unit', gif: true, outDir: mkdtempSync(join(tmpdir(), 'rec-out-')) }
        );
        expect(out.encodeError).toBeUndefined();
        expect(out.frameCount).toBe(3);
        expect(existsSync(out.mp4!)).toBe(true);
        expect(existsSync(out.gif!)).toBe(true);
    }, 30_000);
});
