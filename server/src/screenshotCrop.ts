// SPDX-License-Identifier: Apache-2.0
import { Jimp } from 'jimp';

export async function cropCaptureToPng(
    dataBase64: string,
    _sourceMime: string,
    css: { x: number; y: number; w: number; h: number; dpr: number }
): Promise<{ mimeType: string; dataBase64: string }> {
    const buf = Buffer.from(dataBase64, 'base64');
    const image = await Jimp.read(buf);
    const x = Math.max(0, Math.round(css.x * css.dpr));
    const y = Math.max(0, Math.round(css.y * css.dpr));
    const w = Math.max(1, Math.round(css.w * css.dpr));
    const h = Math.max(1, Math.round(css.h * css.dpr));
    const iw = image.width;
    const ih = image.height;
    const cw = Math.min(w, Math.max(0, iw - x));
    const ch = Math.min(h, Math.max(0, ih - y));
    image.crop({ x, y, w: cw, h: ch });
    const pngBuf = await image.getBuffer('image/png');
    return { mimeType: 'image/png', dataBase64: Buffer.from(pngBuf).toString('base64') };
}
