// SPDX-License-Identifier: Apache-2.0
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { arBrowserRoot } from './arBrowserPaths.js';

export type RecordedFrame = { tMs: number; data: string };

/** ffmpeg concat-demuxer list from frame file paths and their relative timestamps (ms). */
export function buildConcatList(files: string[], tMs: number[], lastHoldMs = 1000): string {
    const lines: string[] = [];
    for (let i = 0; i < files.length; i++) {
        const next = i + 1 < files.length ? tMs[i + 1]! : tMs[i]! + lastHoldMs;
        // Never shorter than one 25 fps frame, and cap long idle gaps so clips stay watchable.
        const dur = Math.min(Math.max((next - tMs[i]!) / 1000, 0.04), 4);
        lines.push(`file '${files[i]!.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`, `duration ${dur.toFixed(3)}`);
    }
    // The concat demuxer ignores the last duration unless the last file is repeated.
    if (files.length > 0) {
        lines.push(`file '${files[files.length - 1]!.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`);
    }
    return lines.join('\n') + '\n';
}

export function safeRecordingName(raw: string | undefined): string {
    const base = (raw ?? '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60);
    return base || `rec-${new Date().toISOString().replace(/[:.]/g, '-')}`;
}

function runFfmpeg(args: string[]): Promise<{ ok: boolean; stderr: string }> {
    return new Promise((resolve) => {
        let stderr = '';
        const p = spawn('ffmpeg', ['-y', '-loglevel', 'error', ...args], { windowsHide: true });
        p.stderr.on('data', (d) => (stderr += String(d)));
        p.on('error', (e) => resolve({ ok: false, stderr: `ffmpeg not runnable: ${e.message}` }));
        p.on('close', (code) => resolve({ ok: code === 0, stderr }));
    });
}

export type RecordingResult = {
    dir: string;
    frameCount: number;
    durationMs: number;
    mp4?: string;
    gif?: string;
    encodeError?: string;
};

/** Write frames to disk and encode an MP4 (and optionally a GIF) with ffmpeg. */
export async function saveRecording(
    frames: RecordedFrame[],
    opts: { name?: string; gif?: boolean; outDir?: string }
): Promise<RecordingResult> {
    const name = safeRecordingName(opts.name);
    const dir = join(opts.outDir ?? join(arBrowserRoot(), 'recordings'), name);
    const framesDir = join(dir, 'frames');
    mkdirSync(framesDir, { recursive: true });
    const files = frames.map((f, i) => {
        const p = join(framesDir, `f${String(i).padStart(5, '0')}.jpg`);
        writeFileSync(p, Buffer.from(f.data, 'base64'));
        return p;
    });
    const durationMs = frames.length ? frames[frames.length - 1]!.tMs - frames[0]!.tMs : 0;
    const result: RecordingResult = { dir, frameCount: frames.length, durationMs };
    if (frames.length === 0) {
        result.encodeError = 'No frames were captured (the page did not repaint). Interact with the page while recording.';
        return result;
    }
    const list = join(dir, 'frames.txt');
    writeFileSync(list, buildConcatList(files, frames.map((f) => f.tMs)));
    const mp4 = join(dir, `${name}.mp4`);
    const enc = await runFfmpeg([
        '-f', 'concat', '-safe', '0', '-i', list,
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
        '-r', '25', '-movflags', '+faststart', mp4
    ]);
    if (enc.ok) {
        result.mp4 = mp4;
    } else {
        result.encodeError = enc.stderr.trim().slice(0, 400) || 'ffmpeg failed';
        return result;
    }
    if (opts.gif) {
        const gif = join(dir, `${name}.gif`);
        const g = await runFfmpeg([
            '-i', mp4,
            '-vf', 'fps=10,scale=900:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse',
            gif
        ]);
        if (g.ok) {
            result.gif = gif;
        } else {
            result.encodeError = `GIF failed: ${g.stderr.trim().slice(0, 300)}`;
        }
    }
    return result;
}
