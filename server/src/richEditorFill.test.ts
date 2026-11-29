// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { fillSubmitHintLines } from './richEditorFill.js';

describe('fillSubmitHintLines', () => {
    it('returns rich-editor hint when submit still disabled', () => {
        const hints = fillSubmitHintLines({
            filled: true,
            typingMode: 'char',
            submitStillDisabled: true,
            disabledSubmitButtons: [{ name: 'Submit', disabled: true }]
        });
        expect(hints.join(' ')).toMatch(/submit still disabled/i);
        expect(hints.join(' ')).toContain('Submit');
        expect(hints.join(' ')).toMatch(/desktop_type_text/i);
    });

    it('returns verify hint when char fill succeeded without disabled submit', () => {
        const hints = fillSubmitHintLines({
            filled: true,
            typingMode: 'char',
            submitStillDisabled: false
        });
        expect(hints.join(' ')).toMatch(/verify submit enabled/i);
    });

    it('returns fill mismatch hint', () => {
        const hints = fillSubmitHintLines({
            filled: true,
            fillMismatch: true
        });
        expect(hints.join(' ')).toMatch(/Fill mismatch/i);
    });

    it('returns empty for non-fill results', () => {
        expect(fillSubmitHintLines({ filled: false })).toEqual([]);
    });
});
