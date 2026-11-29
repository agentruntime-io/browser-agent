// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { ToolRuntime } from './toolRuntime.js';
import { errText, structuredError } from './toolHelpers.js';

/**
 * MCP clients validate any `structuredContent` against the tool's *success* outputSchema, even when
 * isError is true. Error results must therefore never carry structuredContent.
 */
describe('ToolRuntime.finalize error results', () => {
    it('does not attach structuredContent to structured errors', () => {
        const rt = new ToolRuntime();
        const sid = rt.resolveSessionId(undefined);
        const res = rt.finalize(
            sid,
            'browser_click_element',
            {},
            structuredError({ error: 'stale_ref', message: 'Ref e9 not in current snapshot' })
        );
        expect(res.isError).toBe(true);
        expect(res.structuredContent).toBeUndefined();
        expect(JSON.parse(res.content[0]!.text)).toMatchObject({ error: 'stale_ref' });
    });

    it('keeps plain-text errors readable', () => {
        const rt = new ToolRuntime();
        const sid = rt.resolveSessionId(undefined);
        const res = rt.finalize(sid, 'browser_navigate', {}, errText('denied: not approved'));
        expect(res.isError).toBe(true);
        expect(res.structuredContent).toBeUndefined();
        expect(res.content[0]!.text).toContain('denied: not approved');
    });
});
