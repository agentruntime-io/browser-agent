// SPDX-License-Identifier: Apache-2.0
import { Jimp } from 'jimp';
import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExtensionBridge } from './bridge.js';
import { PROTO_VERSION } from './protocol.js';
import { cropAndScale, fingerprint, fingerprintDiff, imageToPage } from './shotUtil.js';

async function solid(w: number, h: number, color: number, patch?: { x: number; y: number; w: number; h: number; color: number }): Promise<string> {
    const img = new Jimp({ width: w, height: h, color });
    if (patch) {
        for (let y = patch.y; y < patch.y + patch.h; y++) for (let x = patch.x; x < patch.x + patch.w; x++) img.setPixelColor(patch.color, x, y);
    }
    return Buffer.from(await img.getBuffer('image/png')).toString('base64');
}

describe('mapping a screenshot back to the page', () => {
    it('imageToPage divides by the scale and adds the region origin', () => {
        expect(imageToPage({ imageScale: 2, originX: 0, originY: 0 }, 100, 60)).toEqual({ x: 50, y: 30 });
        expect(imageToPage({ imageScale: 3, originX: 200, originY: 100 }, 30, 60)).toEqual({ x: 210, y: 120 });
    });

    it('cropAndScale crops a CSS region and enlarges it, reporting the new scale and origin', async () => {
        const data = await solid(400, 300, 0xffffffff);
        const out = await cropAndScale(data, 2, { x: 10, y: 20, w: 50, h: 25 }, 3);
        const img = await Jimp.read(Buffer.from(out.dataBase64, 'base64'));
        expect(img.width).toBe(50 * 2 * 3);
        expect(img.height).toBe(25 * 2 * 3);
        expect(out.imageScale).toBe(6);
        expect({ x: out.originX, y: out.originY }).toEqual({ x: 10, y: 20 });
        // a click on image pixel (60, 30) of the crop is page pixel (10 + 60/6, 20 + 30/6)
        expect(imageToPage({ imageScale: out.imageScale, originX: out.originX, originY: out.originY }, 60, 30)).toEqual({ x: 20, y: 25 });
    });

    it('a region larger than the screenshot is clamped instead of failing', async () => {
        const data = await solid(100, 100, 0xffffffff);
        const out = await cropAndScale(data, 1, { x: 80, y: 80, w: 500, h: 500 }, 1);
        const img = await Jimp.read(Buffer.from(out.dataBase64, 'base64'));
        expect(img.width).toBe(20);
        expect(img.height).toBe(20);
    });
});

describe('change detection', () => {
    it('identical images differ by 0; a changed area is detected; a region ignores changes outside it', async () => {
        const a = await solid(200, 200, 0x000000ff);
        const b = await solid(200, 200, 0x000000ff, { x: 0, y: 0, w: 100, h: 100, color: 0xffffffff });
        const fa = await fingerprint(a, 1);
        expect(fingerprintDiff(fa, await fingerprint(a, 1))).toBe(0);
        expect(fingerprintDiff(fa, await fingerprint(b, 1))).toBeGreaterThan(10);
        // changes are in the top-left quarter; watching the bottom-right quarter sees nothing
        const watch = { x: 100, y: 100, w: 100, h: 100 };
        expect(fingerprintDiff(await fingerprint(a, 1, watch), await fingerprint(b, 1, watch))).toBe(0);
    });
});

describe('default profile follows focus', () => {
    let bridge: ExtensionBridge;
    const sockets: WebSocket[] = [];

    async function connect(instanceId: string, label: string): Promise<WebSocket> {
        const ws = new WebSocket(`ws://127.0.0.1:${bridge.boundPort}`);
        await new Promise<void>((resolve, reject) => {
            ws.once('open', () => resolve());
            ws.once('error', reject);
        });
        const opened = new Promise<void>((resolve) => ws.on('message', (d) => JSON.parse(d.toString()).type === 'session.opened' && resolve()));
        ws.send(JSON.stringify({ proto: PROTO_VERSION, type: 'session.open', id: label, payload: { token: '', extensionId: 'x', client: 't', clientVersion: '0', instanceId, label } }));
        await opened;
        sockets.push(ws);
        return ws;
    }

    beforeAll(async () => {
        bridge = new ExtensionBridge({ port: 0, requireSessionToken: false });
        await bridge.start();
    });
    afterAll(async () => {
        for (const s of sockets) s.close();
        await bridge.stop();
    });

    it('earliest connected is the default until a profile reports focus; then the focused one wins', async () => {
        await connect('aaaaaaaa-0001', 'first');
        const second = await connect('bbbbbbbb-0002', 'second');
        expect(bridge.listProfiles().find((p) => p.active)?.label).toBe('first');
        second.send(JSON.stringify({ proto: PROTO_VERSION, type: 'event', id: 'f1', payload: { kind: 'focus', windowId: 7 } }));
        await new Promise((r) => setTimeout(r, 100));
        expect(bridge.listProfiles().find((p) => p.active)?.label).toBe('second');
        // an explicit choice still beats focus
        bridge.selectProfile('first');
        expect(bridge.listProfiles().find((p) => p.active)?.label).toBe('first');
        bridge.selectProfile(null);
    });
});
