// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { renderSnapshot, snapshotRole } from './snapshotText.js';

describe('snapshotText', () => {
    it('maps tag/inputType to roles', () => {
        expect(snapshotRole({ ref: 'e1', role: 'a', name: '', tag: 'a' })).toBe('link');
        expect(snapshotRole({ ref: 'e1', role: 'input', name: '', tag: 'input', inputType: 'checkbox' })).toBe('checkbox');
        expect(snapshotRole({ ref: 'e1', role: 'input', name: '', tag: 'input', inputType: 'password' })).toBe('textbox');
        expect(snapshotRole({ ref: 'e1', role: 'select', name: '', tag: 'select' })).toBe('combobox');
        expect(snapshotRole({ ref: 'e1', role: 'tab', name: '', tag: 'div' })).toBe('tab');
    });

    it('renders compact lines with frames, flags and captcha warning', () => {
        const out = renderSnapshot(
            {
                url: 'https://x.test/',
                viewport: { width: 1280, height: 720, scrollX: 0, scrollY: 0 },
                captcha: { provider: 'recaptcha' },
                nodes: [
                    { ref: 'e1', role: 'input', tag: 'input', inputType: 'password', name: 'Password' },
                    { ref: 'e2', role: 'button', tag: 'button', name: 'Go', disabled: true },
                    { ref: 'f3.e1', role: 'div', tag: 'div', name: "I'm not a robot", frameUrl: 'https://www.google.com/recaptcha/api2/anchor' }
                ]
            },
            { title: 'Sign in' }
        );
        expect(out).toContain('@e1 textbox "Password" type=password');
        expect(out).toContain('@e2 button "Go" disabled');
        expect(out).toContain('[frame f3 https://www.google.com/recaptcha/api2/anchor]');
        expect(out).toContain('@f3.e1');
        expect(out).toContain('captcha detected (recaptcha)');
    });

    it('is much smaller than the JSON structure', () => {
        const nodes = Array.from({ length: 50 }, (_, i) => ({
            ref: `e${i + 1}`,
            role: 'a',
            tag: 'a',
            name: `Link number ${i}`,
            disabled: false,
            rect: { x: 10, y: 20 * i, w: 100, h: 18 }
        }));
        const json = JSON.stringify({ url: 'https://x.test', nodes });
        const text = renderSnapshot({ url: 'https://x.test', nodes });
        expect(text.length).toBeLessThan(json.length / 3);
    });
});
