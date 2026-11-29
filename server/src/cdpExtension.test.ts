// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

// The extension module is plain ESM; its chrome.* use is lazy, so the pure helpers import fine in Node.
// @ts-expect-error no types for the extension JS
const cdp = await import('../../extension/cdp.js');

describe('extension cdp helpers', () => {
    it('has phone and tablet presets with the sizes the audit uses', () => {
        expect(cdp.VIEWPORT_PRESETS.mobile).toMatchObject({ width: 375, height: 812, mobile: true });
        expect(cdp.VIEWPORT_PRESETS.tablet).toMatchObject({ width: 768, height: 1024 });
        expect(cdp.VIEWPORT_PRESETS.desktop.mobile).toBe(false);
    });

    it('centreFromRect adds the iframe offset', () => {
        expect(cdp.centreFromRect({ x: 10, y: 20, w: 100, h: 40 })).toEqual({ x: 60, y: 40 });
        expect(cdp.centreFromRect({ x: 10, y: 20, w: 100, h: 40 }, { x: 5, y: 7 })).toEqual({ x: 65, y: 47 });
    });

    it('rejects an unknown viewport preset before touching Chrome', async () => {
        await expect(cdp.setViewport(1, { preset: 'watch' })).rejects.toMatchObject({ code: 'invalid_params' });
        await expect(cdp.setViewport(1, {})).rejects.toMatchObject({ code: 'invalid_params' });
    });

    it('rejects a bad colour scheme and a pointer without coordinates', async () => {
        await expect(cdp.setColorScheme(1, 'sepia')).rejects.toMatchObject({ code: 'invalid_params' });
        await expect(cdp.pointer(1, { action: 'click' })).rejects.toMatchObject({ code: 'invalid_params' });
    });
});
