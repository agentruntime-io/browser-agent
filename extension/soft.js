// SPDX-License-Identifier: Apache-2.0
/**
 * Features that need NO debugger permission, so Chrome shows no "debugging this browser" bar.
 * Fidelity is lower than the DevTools versions in cdp.js; each function says what it cannot do.
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// chrome.tabs.captureVisibleTab allows about 2 calls per second; space calls out so back-to-back captures never fail.
let lastCaptureAt = 0;
export async function paceCapture() {
    const wait = lastCaptureAt + 600 - Date.now();
    lastCaptureAt = Date.now() + Math.max(wait, 0);
    if (wait > 0) {
        await sleep(wait);
    }
}
const softError = (message, code) => Object.assign(new Error(message), { code });

// ---- viewport via page zoom ------------------------------------------------------------------
// A narrower CSS viewport is made by zooming the page in (innerWidth = window width / zoom). Media queries and
// responsive layouts react as they do on a phone. NOT emulated: touch events, mobile user agent, device pixel ratio.

export const SOFT_PRESET_WIDTHS = { mobile: 375, 'mobile-small': 320, tablet: 768, laptop: 1366, desktop: 0 };

export async function softSetViewport(tabId, o = {}) {
    const width = o.width ?? (o.preset ? SOFT_PRESET_WIDTHS[o.preset] : undefined);
    if (width === undefined) {
        throw softError(`Unknown preset "${o.preset}". Use: ${Object.keys(SOFT_PRESET_WIDTHS).join(', ')}, or give width.`, 'invalid_params');
    }
    if (width === 0) {
        return softResetViewport(tabId);
    }
    await chrome.tabs.setZoomSettings(tabId, { mode: 'automatic', scope: 'per-tab' });
    await chrome.tabs.setZoom(tabId, 1);
    await sleep(250);
    const [{ result: base }] = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => ({ w: window.innerWidth, h: window.innerHeight })
    });
    const wanted = base.w / width;
    const zoom = Math.min(5, Math.max(0.25, wanted));
    await chrome.tabs.setZoom(tabId, zoom);
    await sleep(300);
    const [{ result: now }] = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => ({ w: window.innerWidth, h: window.innerHeight })
    });
    return {
        tabId,
        requestedWidth: width,
        cssWidth: now.w,
        cssHeight: now.h,
        zoom: Number(zoom.toFixed(3)),
        method: 'zoom',
        clamped: zoom !== wanted,
        note:
            'Layout width emulated by page zoom (no DevTools bar). Touch, mobile user agent and pixel ratio are not emulated; ' +
            'height is the window height. If clamped is true make the window narrower (browser_window_resize).'
    };
}

export async function softResetViewport(tabId) {
    await chrome.tabs.setZoom(tabId, 0);
    await chrome.tabs.setZoomSettings(tabId, { mode: 'automatic', scope: 'per-origin' });
    return { tabId, reset: true, method: 'zoom' };
}

// ---- synthetic mouse events ------------------------------------------------------------------
// Dispatched inside the page at viewport coordinates. They are untrusted events (isTrusted=false): ordinary click,
// dblclick, contextmenu and pointer/mouse drag handlers react, but some widgets ignore them. iframes are not reached.

export async function softPointer(tabId, o) {
    const { action, x, y } = o;
    if (![x, y].every(Number.isFinite)) {
        throw softError('x and y (viewport CSS pixels) are required.', 'invalid_params');
    }
    if (action === 'drag' && ![o.toX, o.toY].every(Number.isFinite)) {
        throw softError('drag needs toX and toY.', 'invalid_params');
    }
    const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        args: [action, x, y, o.toX ?? null, o.toY ?? null, Math.min(Math.max(o.steps ?? 12, 2), 60), Math.min(Math.max(o.holdMs ?? 0, 0), 30000), Number(o.deltaX) || 0, Number(o.deltaY) || 0],
        func: async (action, x, y, toX, toY, steps, holdMs, deltaX, deltaY) => {
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const at = (px, py) => document.elementFromPoint(px, py);
            const fire = (el, type, px, py, init = {}) => {
                if (!el) return false;
                const Ctor = type.startsWith('pointer') ? PointerEvent : MouseEvent;
                return el.dispatchEvent(
                    new Ctor(type, {
                        bubbles: true,
                        cancelable: true,
                        composed: true,
                        view: window,
                        clientX: px,
                        clientY: py,
                        screenX: px,
                        screenY: py,
                        pointerId: 1,
                        pointerType: 'mouse',
                        isPrimary: true,
                        ...init
                    })
                );
            };
            const el = at(x, y);
            if (!el) return { ok: false, error: 'No element at that point.' };
            fire(el, 'pointermove', x, y);
            fire(el, 'mousemove', x, y);
            if (action === 'move') {
                fire(el, 'pointerover', x, y);
                fire(el, 'mouseover', x, y);
                fire(el, 'mouseenter', x, y);
                if (holdMs) await wait(holdMs);
                return { ok: true, tag: el.tagName };
            }
            if (action === 'wheel') {
                // Wheel event for page code (games, maps, canvases), then a real scroll if nothing handled it.
                const handled = !el.dispatchEvent(
                    new WheelEvent('wheel', { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, deltaX, deltaY, deltaMode: 0 })
                );
                if (!handled) return { ok: true, tag: el.tagName, handledByPage: true };
                let n = el;
                while (n && n !== document.documentElement) {
                    const cs = getComputedStyle(n);
                    const sy = /(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight;
                    const sx = /(auto|scroll)/.test(cs.overflowX) && n.scrollWidth > n.clientWidth;
                    if (sy || sx) break;
                    n = n.parentElement;
                }
                (n && n !== document.documentElement ? n : document.scrollingElement || document.documentElement).scrollBy(deltaX, deltaY);
                return { ok: true, tag: el.tagName, handledByPage: false };
            }
            if (action === 'click' || action === 'double_click' || action === 'right_click') {
                const right = action === 'right_click';
                const button = right ? 2 : 0;
                const buttons = right ? 2 : 1;
                const n = action === 'double_click' ? 2 : 1;
                if (el.focus) try { el.focus({ preventScroll: true }); } catch { /* not focusable */ }
                for (let i = 1; i <= n; i++) {
                    fire(el, 'pointerdown', x, y, { button, buttons, detail: i });
                    fire(el, 'mousedown', x, y, { button, buttons, detail: i });
                    if (holdMs && i === n) await wait(holdMs);
                    fire(el, 'pointerup', x, y, { button, buttons: 0, detail: i });
                    fire(el, 'mouseup', x, y, { button, buttons: 0, detail: i });
                    if (!right) fire(el, 'click', x, y, { button, detail: i });
                }
                if (action === 'double_click') fire(el, 'dblclick', x, y, { button: 0, detail: 2 });
                if (right) fire(el, 'contextmenu', x, y, { button: 2, buttons: 0 });
                return { ok: true, tag: el.tagName };
            }
            if (action === 'drag') {
                const draggable = el.closest('[draggable="true"]');
                const dt = typeof DataTransfer === 'function' ? new DataTransfer() : null;
                fire(el, 'pointerdown', x, y, { button: 0, buttons: 1, detail: 1 });
                fire(el, 'mousedown', x, y, { button: 0, buttons: 1, detail: 1 });
                if (draggable && dt) {
                    draggable.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
                }
                let last = el;
                for (let i = 1; i <= steps; i++) {
                    const px = x + ((toX - x) * i) / steps;
                    const py = y + ((toY - y) * i) / steps;
                    last = at(px, py) || last;
                    fire(last, 'pointermove', px, py, { buttons: 1 });
                    fire(last, 'mousemove', px, py, { buttons: 1 });
                    if (draggable && dt) {
                        last.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: px, clientY: py }));
                    }
                    await wait(16);
                }
                if (holdMs) await wait(holdMs);
                if (draggable && dt) {
                    last.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: toX, clientY: toY }));
                    draggable.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: toX, clientY: toY }));
                }
                fire(last, 'pointerup', toX, toY, { button: 0, buttons: 0 });
                fire(last, 'mouseup', toX, toY, { button: 0, buttons: 0 });
                return { ok: true, tag: el.tagName, endTag: last.tagName, html5Drag: Boolean(draggable) };
            }
            return { ok: false, error: `Unknown action ${action}` };
        }
    });
    if (!result?.ok) {
        throw softError(result?.error || 'pointer action failed', 'pointer_failed');
    }
    return { ok: true, action, x, y, toX: o.toX ?? null, toY: o.toY ?? null, method: 'synthetic', ...result };
}

// ---- clipboard -------------------------------------------------------------------------------
// Runs navigator.clipboard in the page. Works when the page has focus; Chrome may refuse otherwise.

export async function softClipboardRead(tabId) {
    const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: async () => {
            try {
                return { ok: true, text: await navigator.clipboard.readText() };
            } catch (e) {
                return { ok: false, error: String(e?.message ?? e) };
            }
        }
    });
    if (!result?.ok) {
        throw softError(`Clipboard read refused: ${result?.error}. Click inside the page first, or enable DevTools features.`, 'clipboard_denied');
    }
    return { text: result.text, method: 'page' };
}

export async function softClipboardWrite(tabId, text) {
    const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        args: [String(text)],
        func: async (t) => {
            try {
                await navigator.clipboard.writeText(t);
                return { ok: true };
            } catch (e) {
                return { ok: false, error: String(e?.message ?? e) };
            }
        }
    });
    if (!result?.ok) {
        throw softError(`Clipboard write refused: ${result?.error}. Click inside the page first, or enable DevTools features.`, 'clipboard_denied');
    }
    return { written: true, length: String(text).length, method: 'page' };
}

// ---- recording by repeated tab capture -------------------------------------------------------
// chrome.tabs.captureVisibleTab is limited to about 2 calls per second, so this is a ~2 fps slideshow of the visible
// tab. The tab must stay the active tab of its window. For smooth video enable DevTools features (screencast).

/** tabId -> { frames, windowId, timer, maxFrames, quality } */
const recs = new Map();

export function hasSoftRecording(tabId) {
    return recs.has(tabId);
}

export async function softRecordStart(tabId, o = {}) {
    if (recs.has(tabId)) {
        throw softError('A recording is already running on this tab. Call browser_record_stop first.', 'already_recording');
    }
    const tab = await chrome.tabs.get(tabId);
    await chrome.tabs.update(tabId, { active: true });
    const rec = { frames: [], windowId: tab.windowId, stopped: false, maxFrames: o.maxFrames ?? 900, quality: o.quality ?? 70 };
    recs.set(tabId, rec);
    const tick = async () => {
        if (rec.stopped) return;
        try {
            await paceCapture();
            const url = await chrome.tabs.captureVisibleTab(rec.windowId, { format: 'jpeg', quality: rec.quality });
            rec.frames.push({ t: Date.now(), data: url.split(',')[1] || '' });
        } catch {
            /* window hidden for a moment: skip this tick */
        }
        if (!rec.stopped && rec.frames.length < rec.maxFrames) {
            rec.timer = setTimeout(tick, 520);
        }
    };
    void tick();
    return { tabId, recording: true, method: 'tab-capture', fps: 2 };
}

export function softRecordStop(tabId) {
    const rec = recs.get(tabId);
    if (!rec) {
        throw softError('No recording is running on this tab.', 'not_recording');
    }
    rec.stopped = true;
    clearTimeout(rec.timer);
    const t0 = rec.frames[0]?.t ?? 0;
    const t1 = rec.frames.at(-1)?.t ?? 0;
    return { tabId, frameCount: rec.frames.length, durationMs: Math.round(t1 - t0), method: 'tab-capture' };
}

export function softRecordFetch(tabId, from, count) {
    const rec = recs.get(tabId);
    if (!rec) {
        throw softError('No recording buffered for this tab.', 'not_recording');
    }
    const t0 = rec.frames[0]?.t ?? 0;
    return {
        frames: rec.frames.slice(from, from + count).map((f) => ({ tMs: Math.round(f.t - t0), data: f.data })),
        total: rec.frames.length
    };
}

export function softRecordDiscard(tabId) {
    const rec = recs.get(tabId);
    if (rec) {
        rec.stopped = true;
        clearTimeout(rec.timer);
    }
    recs.delete(tabId);
    return { discarded: true };
}
