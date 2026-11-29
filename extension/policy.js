// SPDX-License-Identifier: Apache-2.0
/**
 * Tab policy: which tabs an agent may use. Pure functions, no Chrome APIs, so the rules can be unit-tested.
 *
 * Modes (chosen by the user in the popup; no agent tool can change them):
 *   freeform  agents may use any tab: open, switch, close tabs, open windows.
 *   follow    agents may use only the tab the user is on (it moves when the user switches tabs).
 *   pinned    agents may use only the pinned tabs (one or several). The pin is the lock.
 *
 * In follow and pinned mode, opening tabs or windows, moving or focusing windows, and any call that names a tab
 * outside the allowed set are refused, and tab or window lists show only allowed tabs.
 */

export const MODES = ['freeform', 'follow', 'pinned'];

/** Calls refused outright when the mode is not freeform (they create or move things outside the allowed tabs). */
export const BLOCKED_WHEN_RESTRICTED = new Set(['tab_open', 'window_open', 'window_resize', 'window_focus']);

/** Map stored values (including older versions) to a mode. */
export function normalizeMode(stored, legacyPinnedTabId) {
    if (stored === 'freeform' || stored === 'follow' || stored === 'pinned') return stored;
    if (stored === 'agent') return 'freeform';
    if (stored === 'front') return 'follow';
    return legacyPinnedTabId != null ? 'pinned' : 'freeform'; // default: agents may use any tab
}

function blocked(message) {
    return { error: { code: 'tab_not_allowed', message } };
}

/** One line for agents: what this mode lets them do. */
export function modeSummary(mode) {
    if (mode === 'freeform') return 'any tab: you may open, switch and close tabs and open windows';
    if (mode === 'follow') return 'only the tab the user is on (it changes when the user switches tabs); you cannot open or touch other tabs';
    return 'only the tabs the user pinned; you cannot open or touch other tabs';
}

export function describeMode(mode) {
    return mode === 'follow'
        ? 'Follow mode: agents may only use the tab the user is on.'
        : 'Pinned mode: agents may only use the pinned tabs.';
}

const HOW_TO_FIX = ' Ask the user to change the tab mode (or pin this tab) in the extension popup.';

/**
 * Decide the tab for a call.
 * @param {{mode: string, pinned: number[], front: number|null, lastUsedPinned?: number|null,
 *          requested?: number|null, fromAgentDefault?: boolean}} a
 * @returns {{tabId: number|null}|{error: {code: string, message: string}}}
 *   tabId null means "no restriction and nothing chosen": the caller falls back to the front tab (freeform only).
 */
export function resolveTarget(a) {
    const requested = Number.isFinite(a.requested) ? a.requested : null;
    const explicit = requested !== null && a.fromAgentDefault !== true;

    if (a.mode === 'freeform') {
        return { tabId: requested };
    }

    if (a.mode === 'follow') {
        if (a.front == null) return blocked('Follow mode: there is no tab in front to work on.');
        if (explicit && requested !== a.front) {
            return blocked(`${describeMode('follow')} Tab ${requested} is not the tab in front (${a.front}).${HOW_TO_FIX}`);
        }
        return { tabId: a.front };
    }

    // pinned
    const pinned = a.pinned ?? [];
    if (pinned.length === 0) {
        return blocked('Pinned mode: no tab is pinned yet. Ask the user to pin a tab in the extension popup.');
    }
    if (explicit) {
        if (!pinned.includes(requested)) {
            return blocked(`${describeMode('pinned')} Tab ${requested} is not pinned (pinned: ${pinned.join(', ')}).${HOW_TO_FIX}`);
        }
        return { tabId: requested };
    }
    if (requested !== null && pinned.includes(requested)) {
        return { tabId: requested }; // the agent's own default tab, if it is inside the pinned set
    }
    if (a.lastUsedPinned != null && pinned.includes(a.lastUsedPinned)) {
        return { tabId: a.lastUsedPinned };
    }
    return { tabId: pinned[0] };
}

/** Set of tab ids an agent may see and use right now, or null when everything is allowed. */
export function allowedSet(mode, pinned, front) {
    if (mode === 'freeform') return null;
    if (mode === 'follow') return new Set(front == null ? [] : [front]);
    return new Set(pinned ?? []);
}

/** Why a non-tab call is refused in a restricted mode, or null if it may run. */
export function blockedOp(mode, op) {
    if (mode !== 'freeform' && BLOCKED_WHEN_RESTRICTED.has(op)) {
        return `${describeMode(mode)} Opening or moving tabs and windows is not allowed.${HOW_TO_FIX}`;
    }
    return null;
}
