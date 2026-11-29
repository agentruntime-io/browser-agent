// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { Jimp } from 'jimp';
import { arBrowserRoot } from './arBrowserPaths.js';

/**
 * Helpers for screenshot-driven work (canvas apps and games, where there are no page elements to click):
 * map a screenshot back to page coordinates, crop and enlarge a region, detect that the screen changed or settled,
 * and keep an audit trail of every click.
 */

export type Region = { x: number; y: number; w: number; h: number };

/** What the last screenshot of a tab looked like, so `onShot` coordinates can be turned back into page pixels. */
export type ShotInfo = { imageScale: number; originX: number; originY: number };
const lastShot = new Map<string, ShotInfo>();

const key = (tabId: number | undefined) => String(tabId ?? 'default');
export function rememberShot(tabId: number | undefined, info: ShotInfo): void {
    lastShot.set(key(tabId), info);
}
export function recallShot(tabId: number | undefined): ShotInfo | undefined {
    return lastShot.get(key(tabId)) ?? lastShot.get('default');
}

/** Image pixels (as seen in the last screenshot) to page CSS pixels. */
export function imageToPage(info: ShotInfo, x: number, y: number): { x: number; y: number } {
    return { x: info.originX + x / info.imageScale, y: info.originY + y / info.imageScale };
}

/** Crop a CSS-pixel region out of a screenshot and enlarge it. Returns the PNG and the scale of the result. */
export async function cropAndScale(
    dataBase64: string,
    imageScale: number,
    region: Region | undefined,
    scale: number
): Promise<{ mimeType: string; dataBase64: string; imageScale: number; originX: number; originY: number }> {
    const image = await Jimp.read(Buffer.from(dataBase64, 'base64'));
    let originX = 0;
    let originY = 0;
    if (region) {
        const x = Math.max(0, Math.round(region.x * imageScale));
        const y = Math.max(0, Math.round(region.y * imageScale));
        const w = Math.max(1, Math.min(Math.round(region.w * imageScale), image.width - x));
        const h = Math.max(1, Math.min(Math.round(region.h * imageScale), image.height - y));
        image.crop({ x, y, w, h });
        originX = region.x;
        originY = region.y;
    }
    let outScale = imageScale;
    if (scale !== 1) {
        image.resize({ w: Math.max(1, Math.round(image.width * scale)), h: Math.max(1, Math.round(image.height * scale)) });
        outScale = imageScale * scale;
    }
    const png = await image.getBuffer('image/png');
    return { mimeType: 'image/png', dataBase64: Buffer.from(png).toString('base64'), imageScale: outScale, originX, originY };
}

/** Tiny grayscale fingerprint of a screenshot (optionally of a CSS-pixel region) for change detection. */
export async function fingerprint(dataBase64: string, imageScale: number, region?: Region): Promise<Uint8Array> {
    const image = await Jimp.read(Buffer.from(dataBase64, 'base64'));
    if (region) {
        const x = Math.max(0, Math.round(region.x * imageScale));
        const y = Math.max(0, Math.round(region.y * imageScale));
        image.crop({
            x,
            y,
            w: Math.max(1, Math.min(Math.round(region.w * imageScale), image.width - x)),
            h: Math.max(1, Math.min(Math.round(region.h * imageScale), image.height - y))
        });
    }
    image.resize({ w: 48, h: 48 }).greyscale();
    const out = new Uint8Array(48 * 48);
    for (let i = 0; i < out.length; i++) out[i] = image.bitmap.data[i * 4]!;
    return out;
}

/** Mean absolute difference between two fingerprints, 0 to 100 (percent of full brightness range). */
export function fingerprintDiff(a: Uint8Array, b: Uint8Array): number {
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
    return (sum / a.length / 255) * 100;
}

// ---- audit trail ---------------------------------------------------------------------------------

export function auditDir(): string {
    const day = new Date().toISOString().slice(0, 10);
    const dir = join(arBrowserRoot(), 'audit', day);
    mkdirSync(dir, { recursive: true });
    return dir;
}

/** Write one before/after pair and a JSON line describing the action. Returns the file paths. */
export function writeAudit(entry: Record<string, unknown>, before?: string, after?: string): { before?: string; after?: string; log: string } {
    const dir = auditDir();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const out: { before?: string; after?: string; log: string } = { log: join(dir, 'audit.jsonl') };
    if (before) {
        out.before = join(dir, `${stamp}-before.jpg`);
        writeFileSync(out.before, Buffer.from(before, 'base64'));
    }
    if (after) {
        out.after = join(dir, `${stamp}-after.jpg`);
        writeFileSync(out.after, Buffer.from(after, 'base64'));
    }
    appendFileSync(out.log, JSON.stringify({ at: new Date().toISOString(), ...entry, before: out.before, after: out.after }) + '\n');
    return out;
}
