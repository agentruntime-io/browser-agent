// SPDX-License-Identifier: Apache-2.0
// Builds the extension icons (black rounded square, white AgentRuntime "A" mark, matching the black-and-white Console
// style) into extension/icons/ from extension/assets/agentruntime-mark-512.png.
//   node scripts/gen-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Jimp } from 'jimp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'extension', 'icons');
fs.mkdirSync(outDir, { recursive: true });

const mark = await Jimp.read(path.join(root, 'extension', 'assets', 'agentruntime-mark-512.png'));
const MW = mark.width;
const MH = mark.height;
const MD = mark.bitmap.data;
/** The mark is the dark, opaque part of the source image. */
function isMark(u, v) {
  const SCALE = 0.9; // mark size relative to the source; leaves padding inside the rounded square
  const x = Math.round(((u - 0.5) / SCALE + 0.5) * MW);
  const y = Math.round(((v - 0.5) / SCALE + 0.5) * MH);
  if (x < 0 || y < 0 || x >= MW || y >= MH) return false;
  const i = (y * MW + x) * 4;
  const luma = (MD[i] + MD[i + 1] + MD[i + 2]) / 3;
  return MD[i + 3] > 128 && luma < 128;
}

function inRoundRect(x, y, r) {
  const cx = Math.min(Math.max(x, r), 1 - r);
  const cy = Math.min(Math.max(y, r), 1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

async function icon(size) {
  const SS = 4; // supersampling for smooth edges
  const img = new Jimp({ width: size, height: size, color: 0x00000000 });
  const data = img.bitmap.data;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let bg = 0;
      let fg = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = (px + (sx + 0.5) / SS) / size;
          const v = (py + (sy + 0.5) / SS) / size;
          if (inRoundRect(u, v, 0.22)) {
            bg++;
            if (isMark(u, v)) fg++;
          }
        }
      }
      const i = (py * size + px) * 4;
      const shade = Math.round(255 * (bg ? fg / bg : 0));
      data[i] = shade;
      data[i + 1] = shade;
      data[i + 2] = shade;
      data[i + 3] = Math.round((255 * bg) / (SS * SS));
    }
  }
  const buf = await img.getBuffer('image/png');
  fs.writeFileSync(path.join(outDir, `icon${size}.png`), buf);
  console.log(`icon${size}.png ${buf.length} bytes`);
}

for (const s of [16, 32, 48, 128]) await icon(s);
