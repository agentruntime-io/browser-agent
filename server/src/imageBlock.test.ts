// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { withImageBlock } from './toolHelpers.js';

const B64 = 'A'.repeat(4000);

describe('withImageBlock', () => {
    it('adds an MCP image block and strips base64 from the text block (top-level payload)', () => {
        const structured = { mimeType: 'image/jpeg', dataBase64: B64, width: 10 };
        const out = withImageBlock({
            content: [{ type: 'text' as const, text: JSON.stringify(structured) }],
            structuredContent: structured
        });
        expect(out.content[0]!.type).toBe('text');
        expect((out.content[0] as { text: string }).text).not.toContain(B64);
        expect(out.content[1]).toEqual({ type: 'image', data: B64, mimeType: 'image/jpeg' });
        expect(out.structuredContent).toEqual(structured); // still carries dataBase64
    });

    it('handles nested screenshot payloads and defaults the mime type', () => {
        const structured = { screenshot: { dataBase64: B64 }, grid: { step: 100 } };
        const out = withImageBlock({
            content: [{ type: 'text' as const, text: JSON.stringify(structured, null, 2) }],
            structuredContent: structured
        });
        expect(out.content).toHaveLength(2);
        expect(out.content[1]).toEqual({ type: 'image', data: B64, mimeType: 'image/png' });
        expect((out.content[0] as { text: string }).text).toContain('"step": 100');
    });

    it('leaves non-image results and errors untouched', () => {
        const plain = { content: [{ type: 'text' as const, text: '{"ok":true}' }], structuredContent: { ok: true } };
        expect(withImageBlock(plain)).toEqual(plain);
        const err = {
            content: [{ type: 'text' as const, text: 'boom' }],
            structuredContent: { dataBase64: B64 },
            isError: true as const
        };
        expect(withImageBlock(err).content).toHaveLength(1);
    });
});
