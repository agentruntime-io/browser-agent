// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

// @ts-expect-error plain ESM without types
const p = await import('../../extension/policy.js');

describe('tab policy: normalizeMode', () => {
    it('keeps current modes and maps older stored values', () => {
        expect(p.normalizeMode('follow')).toBe('follow');
        expect(p.normalizeMode('agent')).toBe('freeform');
        expect(p.normalizeMode('front')).toBe('follow');
        expect(p.normalizeMode(undefined, 42)).toBe('pinned');
        expect(p.normalizeMode(undefined, undefined)).toBe('freeform');
    });
});

describe('tab policy: resolveTarget', () => {
    it('freeform: any tab, or none (caller falls back to the front tab)', () => {
        expect(p.resolveTarget({ mode: 'freeform', pinned: [], front: 5, requested: 9 })).toEqual({ tabId: 9 });
        expect(p.resolveTarget({ mode: 'freeform', pinned: [], front: 5 })).toEqual({ tabId: null });
        expect(p.resolveTarget({ mode: 'freeform', pinned: [], front: 5, requested: 9, fromAgentDefault: true })).toEqual({ tabId: 9 });
    });

    it('follow: always the front tab; another named tab is refused; an agent default is ignored', () => {
        expect(p.resolveTarget({ mode: 'follow', pinned: [], front: 5 })).toEqual({ tabId: 5 });
        expect(p.resolveTarget({ mode: 'follow', pinned: [], front: 5, requested: 5 })).toEqual({ tabId: 5 });
        expect(p.resolveTarget({ mode: 'follow', pinned: [], front: 5, requested: 9, fromAgentDefault: true })).toEqual({ tabId: 5 });
        const r = p.resolveTarget({ mode: 'follow', pinned: [], front: 5, requested: 9 });
        expect(r.error.code).toBe('tab_not_allowed');
        expect(r.error.message).toContain('extension popup');
        expect(p.resolveTarget({ mode: 'follow', pinned: [], front: null }).error.code).toBe('tab_not_allowed');
    });

    it('pinned: only pinned tabs; several pins; remembers the last used one', () => {
        expect(p.resolveTarget({ mode: 'pinned', pinned: [], front: 5 }).error.message).toContain('no tab is pinned');
        expect(p.resolveTarget({ mode: 'pinned', pinned: [3, 4], front: 5 })).toEqual({ tabId: 3 });
        expect(p.resolveTarget({ mode: 'pinned', pinned: [3, 4], front: 5, lastUsedPinned: 4 })).toEqual({ tabId: 4 });
        expect(p.resolveTarget({ mode: 'pinned', pinned: [3, 4], front: 5, requested: 4 })).toEqual({ tabId: 4 });
        const out = p.resolveTarget({ mode: 'pinned', pinned: [3, 4], front: 5, requested: 5 });
        expect(out.error.code).toBe('tab_not_allowed');
        expect(out.error.message).toContain('3, 4');
    });

    it('pinned: the agent default counts only when it is inside the pinned set', () => {
        expect(p.resolveTarget({ mode: 'pinned', pinned: [3, 4], front: 5, requested: 4, fromAgentDefault: true })).toEqual({ tabId: 4 });
        expect(p.resolveTarget({ mode: 'pinned', pinned: [3, 4], front: 5, requested: 9, fromAgentDefault: true })).toEqual({ tabId: 3 });
    });
});

describe('tab policy: lists and blocked calls', () => {
    it('allowedSet is null in freeform and the visible set otherwise', () => {
        expect(p.allowedSet('freeform', [1], 2)).toBeNull();
        expect([...p.allowedSet('follow', [1], 2)]).toEqual([2]);
        expect([...p.allowedSet('pinned', [1, 7], 2)]).toEqual([1, 7]);
        expect([...p.allowedSet('follow', [], null)]).toEqual([]);
    });

    it('opening and moving tabs or windows is refused outside freeform; lists are not', () => {
        for (const op of ['tab_open', 'window_open', 'window_resize', 'window_focus']) {
            expect(p.blockedOp('freeform', op)).toBeNull();
            expect(p.blockedOp('follow', op)).toContain('not allowed');
            expect(p.blockedOp('pinned', op)).toContain('not allowed');
        }
        expect(p.blockedOp('pinned', 'get_tabs')).toBeNull();
        expect(p.blockedOp('pinned', 'click_element')).toBeNull();
    });
});
