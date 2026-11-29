// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import {
    checkNavigateAllowed,
    createSession,
    enrichToolText,
    recordToolOnSession
} from './automationSession.js';

describe('automationSession', () => {
    const env = process.env;

    beforeEach(() => {
        process.env = { ...env, BROWSER_AGENT_ENFORCE_NAV_DISCIPLINE: '1' };
    });

    afterEach(() => {
        process.env = env;
    });

    it('blocks second navigate without evidence', () => {
        const s = createSession('test_block');
        recordToolOnSession(s, 'browser_navigate', { navigated: true }, '{}');
        expect(checkNavigateAllowed(s).allowed).toBe(false);
        recordToolOnSession(s, 'browser_get_page_text', { url: 'https://a.com', text: 'x' }, '{}');
        expect(checkNavigateAllowed(s).allowed).toBe(true);
    });

    it('adds server-hint on empty find_nodes', () => {
        const s = createSession('test_hint');
        const out = enrichToolText(s, 'browser_find_nodes', JSON.stringify({ count: 0, nodes: [] }));
        expect(out).toContain('[server-hint]');
    });

    it('adds server-hint on wait_for timeout', () => {
        const s = createSession('test_wait');
        const out = enrichToolText(
            s,
            'browser_wait_for',
            JSON.stringify({ ok: false, matched: 'timeout', waitedMs: 5000 })
        );
        expect(out).toContain('wait_for did not match');
    });

    it('adds server-hint when Enter did not change URL', () => {
        const s = createSession('test_enter');
        s.lastUrl = 'https://www.google.com/';
        recordToolOnSession(s, 'browser_press_key', { sent: true, key: 'Enter' }, '{}');
        const out = enrichToolText(
            s,
            'browser_get_current_tab',
            JSON.stringify({ tabId: 1, url: 'https://www.google.com/' })
        );
        expect(out).toContain('Enter did not submit');
    });

    it('adds server-hint for chrome:// not_connected errors', () => {
        const s = createSession('test_chrome');
        const out = enrichToolText(
            s,
            'browser_get_current_tab',
            JSON.stringify({
                error: 'not_connected',
                message: 'Active tab #1 is not a normal web page (chrome://newtab/).'
            })
        );
        expect(out).toContain('focus an https:// tab');
    });

    it('adds server-hint for stale_target_tab errors', () => {
        const s = createSession('test_stale');
        const out = enrichToolText(
            s,
            'browser_get_current_tab',
            JSON.stringify({ error: 'stale_target_tab', message: 'Extension target tab #1 was closed.' })
        );
        expect(out).toContain('Pinned/active target tab is gone');
    });

    it('adds server-hint when click did not change URL', () => {
        const s = createSession('test_click');
        s.lastUrl = 'https://example.com/login';
        recordToolOnSession(s, 'browser_click_element', { clicked: true, ref: 'e2' }, '{}');
        const out = enrichToolText(
            s,
            'browser_get_current_tab',
            JSON.stringify({ tabId: 1, url: 'https://example.com/login' })
        );
        expect(out).toContain('URL unchanged after click');
        expect(out).toContain('desktop_probe_click');
    });

    it('adds server-hint when rich editor submit stays disabled', () => {
        const s = createSession('test_rich');
        const out = enrichToolText(
            s,
            'browser_fill_input',
            JSON.stringify({
                filled: true,
                typingMode: 'char',
                submitStillDisabled: true,
                disabledSubmitButtons: [{ name: 'Post', disabled: true }]
            })
        );
        expect(out).toContain('submit still disabled');
        expect(out).toContain('Post');
    });
});
