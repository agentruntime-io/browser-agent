// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'vitest';
import {
    createPaceState,
    detectVerificationWall,
    pacingEnabled,
    paceRapidHint,
    isActTool,
    mergePacingBridgeParams,
    waitBeforeAct
} from './pacing.js';

const ENV = 'BROWSER_AGENT_PACING';

afterEach(() => {
    delete process.env[ENV];
    delete process.env.BROWSER_AGENT_PACING_MIN_MS;
    delete process.env.BROWSER_AGENT_PACING_MAX_MS;
});

describe('pacingEnabled', () => {
    it('is off by default', () => {
        expect(pacingEnabled()).toBe(false);
    });

    it('is on when BROWSER_AGENT_PACING=1', () => {
        process.env[ENV] = '1';
        expect(pacingEnabled()).toBe(true);
    });
});

describe('detectVerificationWall', () => {
    it('detects robot check copy', () => {
        const hit = detectVerificationWall('Sorry, Robot Check. Enter the characters you see');
        expect(hit).not.toBeNull();
        expect(hit!.matched).toBe('robot check');
    });

    it('returns null for normal product page', () => {
        expect(detectVerificationWall('Best Sellers in Kitchen & Dining')).toBeNull();
    });
});

describe('mergePacingBridgeParams', () => {
    it('adds pacing when enabled', () => {
        process.env[ENV] = '1';
        expect(mergePacingBridgeParams({ ref: 'e1' })).toEqual({ ref: 'e1', pacing: true });
    });

    it('leaves params unchanged when disabled', () => {
        expect(mergePacingBridgeParams({ ref: 'e1' })).toEqual({ ref: 'e1' });
    });
});

describe('waitBeforeAct', () => {
    it('does not wait when disabled', async () => {
        const s = createPaceState();
        expect(await waitBeforeAct(s)).toBe(0);
    });

    it('tracks rapid actions when enabled', async () => {
        process.env[ENV] = '1';
        process.env.BROWSER_AGENT_PACING_MIN_MS = '0';
        process.env.BROWSER_AGENT_PACING_MAX_MS = '0';
        const s = createPaceState();
        await waitBeforeAct(s);
        await waitBeforeAct(s);
        await waitBeforeAct(s);
        expect(paceRapidHint(s)).toMatch(/3\+ act tools/);
    });
});

describe('isActTool', () => {
    it('includes click and not get_page_text', () => {
        expect(isActTool('browser_click_element')).toBe(true);
        expect(isActTool('browser_get_page_text')).toBe(false);
    });
});
