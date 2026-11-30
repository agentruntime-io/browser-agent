// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { tokenRequired } from './bridgeToken.js';

describe('tokenRequired: the pairing token is opt-in', () => {
    it('is off by default, so an install needs no pairing step', () => {
        expect(tokenRequired([], {})).toBe(false);
        expect(tokenRequired(['18791'], {})).toBe(false);
    });

    it('--require-token turns it on', () => {
        expect(tokenRequired(['--require-token'], {})).toBe(true);
        expect(tokenRequired(['18791', '--require-token'], {})).toBe(true);
    });

    it('BROWSER_AGENT_REQUIRE_TOKEN turns it on, in the usual spellings', () => {
        for (const v of ['1', 'true', 'TRUE', ' yes ', 'on']) {
            expect(tokenRequired([], { BROWSER_AGENT_REQUIRE_TOKEN: v }), v).toBe(true);
        }
        for (const v of ['', '0', 'false', 'off', 'no', 'maybe']) {
            expect(tokenRequired([], { BROWSER_AGENT_REQUIRE_TOKEN: v }), v).toBe(false);
        }
    });

    it('the old --insecure-no-token flag changes nothing: it names the default', () => {
        expect(tokenRequired(['--insecure-no-token'], {})).toBe(false);
        // An explicit request for the token wins over the old flag.
        expect(tokenRequired(['--insecure-no-token', '--require-token'], {})).toBe(true);
        expect(tokenRequired(['--insecure-no-token'], { BROWSER_AGENT_REQUIRE_TOKEN: '1' })).toBe(true);
    });
});
