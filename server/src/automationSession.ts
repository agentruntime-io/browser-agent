// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { arBrowserSessionsDir } from './arBrowserPaths.js';
import { fillSubmitHintLines } from './richEditorFill.js';
import type { TaskTier } from './sessionPhase.js';

export type SessionPersisted = {
    id: string;
    createdAt: string;
    updatedAt: string;
    needsEvidenceAfterNavigate: boolean;
    lastUrl?: string;
    urlBeforeClick?: string;
    clickPendingCheck: boolean;
    urlBeforeSubmit?: string;
    submitPendingCheck: boolean;
    navigateCountSinceEvidence: number;
    tier?: TaskTier;
    toolCount: number;
};

export type SessionRuntime = SessionPersisted;

const NAVIGATE_TOOLS = new Set(['browser_navigate']);
const EVIDENCE_TOOLS = new Set([
    'browser_get_page_text',
    'browser_debug_snapshot',
    'browser_get_page_structure',
    'browser_find_nodes',
    'browser_screenshot',
    'browser_screenshot_element',
    'browser_screenshot_visible'
]);

export function navigateDisciplineEnabled(): boolean {
    const v = process.env.BROWSER_AGENT_ENFORCE_NAV_DISCIPLINE?.trim().toLowerCase();
    if (v === '0' || v === 'false' || v === 'no') return false;
    return true;
}

function sessionPath(id: string): string {
    return path.join(arBrowserSessionsDir(), `${id}.json`);
}

export function loadSession(id: string): SessionRuntime | null {
    const p = sessionPath(id);
    if (!fs.existsSync(p)) return null;
    try {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as SessionPersisted;
        return {
            ...parsed,
            submitPendingCheck: parsed.submitPendingCheck ?? false,
            toolCount: parsed.toolCount ?? 0
        };
    } catch {
        return null;
    }
}

export function saveSession(session: SessionRuntime): void {
    fs.mkdirSync(arBrowserSessionsDir(), { recursive: true });
    session.updatedAt = new Date().toISOString();
    fs.writeFileSync(sessionPath(session.id), JSON.stringify(session, null, 2), 'utf8');
}

export function createSession(id: string): SessionRuntime {
    const now = new Date().toISOString();
    const s: SessionRuntime = {
        id,
        createdAt: now,
        updatedAt: now,
        needsEvidenceAfterNavigate: false,
        clickPendingCheck: false,
        submitPendingCheck: false,
        navigateCountSinceEvidence: 0,
        toolCount: 0,
        tier: 'light'
    };
    saveSession(s);
    return s;
}

export function checkNavigateAllowed(
    session: SessionRuntime
): { allowed: false; error: string; hint: string } | { allowed: true } {
    if (!navigateDisciplineEnabled()) return { allowed: true };
    if (session.navigateCountSinceEvidence > 0) {
        return {
            allowed: false,
            error: 'navigate_discipline',
            hint: 'Only one browser_navigate until evidence is captured (wait_for + get_page_text or debug_snapshot). Batched navigates race; only the last URL wins.'
        };
    }
    if (session.needsEvidenceAfterNavigate) {
        return {
            allowed: false,
            error: 'navigate_discipline',
            hint: 'Capture evidence for the current page before navigating again.'
        };
    }
    return { allowed: true };
}

function parseJson(text: string): Record<string, unknown> | null {
    try {
        const j = JSON.parse(text) as unknown;
        return j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

function httpUrl(v: unknown): string | undefined {
    return typeof v === 'string' && /^https?:\/\//.test(v) ? v : undefined;
}

function clearActionPending(session: SessionRuntime): void {
    session.clickPendingCheck = false;
    session.urlBeforeClick = undefined;
    session.submitPendingCheck = false;
    session.urlBeforeSubmit = undefined;
}

export function recordToolOnSession(
    session: SessionRuntime,
    tool: string,
    structured: Record<string, unknown> | undefined,
    _rawText: string
): void {
    session.toolCount = (session.toolCount ?? 0) + 1;

    if (structured) {
        const url = httpUrl(structured['url']);
        if (url) session.lastUrl = url;
    }

    if (tool === 'browser_click_element' && structured?.['clicked'] === true) {
        session.urlBeforeClick = session.lastUrl;
        session.clickPendingCheck = true;
    }

    if (tool === 'browser_press_key' && structured?.['sent'] === true) {
        const key = String(structured['key'] ?? '');
        if (/^enter$/i.test(key)) {
            session.urlBeforeSubmit = session.lastUrl;
            session.submitPendingCheck = true;
        }
    }

    if (tool === 'browser_wait_for' && structured?.['ok'] === true) {
        const url = httpUrl(structured['url']);
        if (url) {
            session.clickPendingCheck = false;
            session.urlBeforeClick = undefined;
            if (
                session.submitPendingCheck &&
                session.urlBeforeSubmit &&
                url !== session.urlBeforeSubmit
            ) {
                session.submitPendingCheck = false;
                session.urlBeforeSubmit = undefined;
            }
        }
    }

    if (NAVIGATE_TOOLS.has(tool)) {
        let navigated = true;
        if (structured?.['navigated'] === false || structured?.['error']) navigated = false;
        if (navigated) {
            clearActionPending(session);
            if (navigateDisciplineEnabled()) {
                session.needsEvidenceAfterNavigate = true;
                session.navigateCountSinceEvidence += 1;
            }
        }
    }

    if (!navigateDisciplineEnabled()) {
        saveSession(session);
        return;
    }

    if (EVIDENCE_TOOLS.has(tool)) {
        session.needsEvidenceAfterNavigate = false;
        session.navigateCountSinceEvidence = 0;
    }

    saveSession(session);
}

function appendHints(text: string, hints: string[]): string {
    if (hints.length === 0) return text;
    return `${text}\n\n[server-hint] ${hints.join(' ')}`;
}

export function enrichToolText(session: SessionRuntime, tool: string, text: string): string {
    const hints: string[] = [];
    const j = parseJson(text);

    if (j?.['error'] === 'not_connected' && /chrome:\/\//i.test(String(j['message'] ?? ''))) {
        hints.push(
            'Active tab is not scriptable — focus an https:// tab in Chrome or browser_tab_open with a URL.'
        );
    }
    if (j?.['error'] === 'stale_target_tab') {
        hints.push(
            'Pinned/active target tab is gone — browser_get_current_tab after focusing https tab, or browser_tab_open; pass tabId if needed.'
        );
    }

    if (j) {
        if (tool === 'browser_wait_for' && j['ok'] === false) {
            hints.push(
                'wait_for did not match in time — URL/text unchanged; try submit click, browser_get_current_tab, or retry with timeoutMs 3000–5000 (LIGHT tasks).'
            );
        }

        if (tool === 'browser_find_nodes' && typeof j['count'] === 'number' && j['count'] > 3) {
            hints.push('Many find_nodes matches — narrow nameContains; prefer submit/search over logo links.');
        }

        if (tool === 'browser_fill_input' && j['filled'] === true) {
            hints.push(...fillSubmitHintLines(j));
            if (hints.length === 0) {
                hints.push(
                    'After fill — verify with browser_get_current_tab or browser_wait_for (3–5s) before assuming submit worked; or use browser_fill_and_submit.'
                );
            }
        }

        if (j?.['humanRequired'] === true) {
            hints.push(
                'CAPTCHA or bot check detected — stop automation; user solves manually, then browser_get_page_text to continue.'
            );
        }
        if (typeof j?.['paceWarning'] === 'string' && j['paceWarning']) {
            hints.push(String(j['paceWarning']));
        }

        if (tool === 'browser_find_nodes' && j['count'] === 0) {
            hints.push(
                'find_nodes returned 0 — use tag:a + nameContains, or structure/debug_snapshot refs.'
            );
        }
        const nodes = j['nodes'] as unknown[] | undefined;
        if (tool === 'browser_get_page_structure' && Array.isArray(nodes) && nodes.length === 0) {
            hints.push('structure nodes:[] — call browser_debug_snapshot before more clicks.');
        }
        const structure = j['structure'] as Record<string, unknown> | undefined;
        const nested = structure?.['nodes'] as unknown[] | undefined;
        if (tool === 'browser_debug_snapshot' && Array.isArray(nested) && nested.length === 0) {
            hints.push('debug_snapshot structure empty — try browser_scroll or direct browser_navigate.');
        }
        const url = httpUrl(j['url']);
        if (
            session.clickPendingCheck &&
            session.urlBeforeClick &&
            url === session.urlBeforeClick &&
            (tool === 'browser_get_page_text' || tool === 'browser_get_current_tab')
        ) {
            hints.push(
                'URL unchanged after click — if Google Sign-In iframe: browser_get_element_screen_rect → desktop_probe_click (verify) → desktop_click; or operator clicks once then browser_get_tabs for accounts.google.com. Else re-find ref or browser_navigate.'
            );
            session.clickPendingCheck = false;
            session.urlBeforeClick = undefined;
            saveSession(session);
        }
        if (
            session.submitPendingCheck &&
            session.urlBeforeSubmit &&
            url === session.urlBeforeSubmit &&
            (tool === 'browser_get_page_text' || tool === 'browser_get_current_tab')
        ) {
            hints.push(
                'Enter did not submit — browser_find_nodes for submit/search button (nameContains: search|submit), then browser_click_element.'
            );
            session.submitPendingCheck = false;
            session.urlBeforeSubmit = undefined;
            saveSession(session);
        }
    }

    if (tool === 'browser_go_back' && /go_back_failed/i.test(text)) {
        hints.push('go_back failed — browser_navigate to the full hub/SERP URL instead.');
    }

    return appendHints(text, hints);
}

export function resetNavigateTurnCounter(session: SessionRuntime): void {
    session.navigateCountSinceEvidence = 0;
    saveSession(session);
}
