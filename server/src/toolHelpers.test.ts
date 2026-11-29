// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { ProtocolError } from './protocol.js';
import { formatProtocolError } from './toolHelpers.js';

describe('formatProtocolError', () => {
    it('maps stale_target_tab with agent hint', () => {
        const text = formatProtocolError(
            new ProtocolError(
                'Extension target tab #36032352 was closed or is no longer available.',
                'stale_target_tab'
            )
        );
        const j = JSON.parse(text) as { error: string; hint?: string };
        expect(j.error).toBe('stale_target_tab');
        expect(j.hint).toContain('browser_get_tabs');
    });

    it('maps Chrome no-tab internal error to stale_target_tab', () => {
        const text = formatProtocolError(
            new ProtocolError('No tab with id: 36032352.', 'internal')
        );
        const j = JSON.parse(text) as { error: string; hint?: string };
        expect(j.error).toBe('stale_target_tab');
        expect(j.hint).toBeTruthy();
    });

    it('maps not_connected with hint', () => {
        const text = formatProtocolError(
            new ProtocolError('No target tab set.', 'not_connected')
        );
        const j = JSON.parse(text) as { error: string; hint?: string };
        expect(j.error).toBe('not_connected');
        expect(j.hint).toContain('https://');
    });
});
