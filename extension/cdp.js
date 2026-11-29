// SPDX-License-Identifier: Apache-2.0
/**
 * Chrome DevTools Protocol helpers (chrome.debugger) for the AgentRuntime Browser Agent extension.
 *
 * Why: chrome.tabs.captureVisibleTab needs a visible, focused window. CDP can screenshot a background
 * or covered tab, emulate a phone/tablet viewport and dark mode, send real mouse events (double click,
 * right click, drag), stream a screencast for recordings, and use the clipboard.
 *
 * Chrome shows its "started debugging this browser" bar while a tab is attached. We attach per call and
 * detach again, unless something sticky (emulation, recording) needs the session to stay.
 */

const PROTOCOL = '1.3';

/** tabId -> { emulation: boolean, recording: boolean, perms: boolean } */
const sticky = new Map();
/** tabIds we currently hold. */
const attached = new Set();

let listenersReady = false;
function ensureListeners() {
    if (listenersReady || !chrome.debugger) {
        return;
    }
    listenersReady = true;
    chrome.debugger.onDetach.addListener((source) => {
        if (source.tabId != null) {
            attached.delete(source.tabId);
            const st = sticky.get(source.tabId);
            if (st) {
                st.emulation = false;
                st.recording = false;
                st.perms = false;
            }
            recordings.delete(source.tabId);
        }
    });
    chrome.debugger.onEvent.addListener((source, method, params) => {
        if (method === 'Page.screencastFrame' && source.tabId != null) {
            onScreencastFrame(source.tabId, params);
        }
    });
}

/**
 * Chrome does not allow `debugger` as an optional permission, so the permission is declared in the manifest and this
 * extension gates it itself: the debugger is never attached unless the user allowed DevTools features, either until
 * they switch it off ('always') or for a limited time (`devtoolsUntil`). The Chrome debugging bar only shows while a
 * call that needs it has the debugger attached.
 */
export async function enabled() {
    try {
        if (!chrome.debugger) {
            return false;
        }
        const o = await chrome.storage.local.get(['devtoolsMode', 'devtoolsUntil']);
        return o.devtoolsMode === 'always' || (typeof o.devtoolsUntil === 'number' && o.devtoolsUntil > Date.now());
    } catch {
        return false;
    }
}

function stickyOf(tabId) {
    let s = sticky.get(tabId);
    if (!s) {
        s = { emulation: false, recording: false, perms: false };
        sticky.set(tabId, s);
    }
    return s;
}

function cdpError(message, code = 'cdp_error') {
    return Object.assign(new Error(message), { code });
}

/** Set by background.js: resolves true once the user has granted the debugger permission (opens a one-click window). */
let grantRequester = null;
export function setGrantRequester(fn) {
    grantRequester = fn;
}

async function attach(tabId) {
    if (attached.has(tabId)) {
        return;
    }
    if (!(await enabled()) && grantRequester) {
        await grantRequester();
    }
    if (!(await enabled()) || !chrome.debugger) {
        throw cdpError(
            'DevTools features are off. They make Chrome show a "started debugging this browser" bar. ' +
                'Allow them when asked, or turn them on in the extension popup (Enable DevTools features).',
            'cdp_not_enabled'
        );
    }
    ensureListeners();
    try {
        await chrome.debugger.attach({ tabId }, PROTOCOL);
    } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (/already attached/i.test(msg)) {
            attached.add(tabId);
            return;
        }
        if (/cannot (access|attach)|chrome:\/\//i.test(msg)) {
            throw cdpError(`Cannot debug this page (${msg}). chrome:// and Web Store pages are not allowed.`, 'cdp_not_allowed');
        }
        throw cdpError(`debugger attach failed: ${msg}`);
    }
    attached.add(tabId);
}

async function detachIfIdle(tabId) {
    const s = sticky.get(tabId);
    if (s && (s.emulation || s.recording || s.perms)) {
        return;
    }
    if (!attached.has(tabId)) {
        return;
    }
    try {
        await chrome.debugger.detach({ tabId });
    } catch {
        /* already gone */
    }
    attached.delete(tabId);
}

/** Send one CDP command (caller must have attached). */
function send(tabId, method, params = {}) {
    return chrome.debugger.sendCommand({ tabId }, method, params);
}

function withTimeout(promise, ms, what) {
    let t;
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            t = setTimeout(() => reject(cdpError(`${what} timed out after ${ms} ms`, 'cdp_timeout')), ms);
        })
    ]).finally(() => clearTimeout(t));
}

/** Attach, run fn(send), detach if idle. Re-attaches once if Chrome dropped the debugger mid-call. */
export async function withCdp(tabId, fn) {
    for (let attempt = 0; ; attempt++) {
        await attach(tabId);
        try {
            return await fn((method, params) => send(tabId, method, params));
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            if (attempt === 0 && /detached|not attached|target closed/i.test(msg)) {
                attached.delete(tabId);
                continue;
            }
            throw e;
        } finally {
            await detachIfIdle(tabId);
        }
    }
}

// ---- screenshots -----------------------------------------------------------------------------

/**
 * Screenshot without needing the window to be visible.
 * @param {number} tabId
 * @param {{format?: 'png'|'jpeg', quality?: number, fullPage?: boolean, clip?: {x:number,y:number,width:number,height:number}}} o
 */
export async function cdpScreenshot(tabId, o = {}) {
    const format = o.format === 'png' ? 'png' : 'jpeg';
    return withCdp(tabId, async (cmd) => {
        const params = { format, fromSurface: true, captureBeyondViewport: o.fullPage === true };
        if (format === 'jpeg') {
            params.quality = o.quality ?? 80;
        }
        if (o.clip) {
            params.clip = { ...o.clip, scale: 1 };
        } else if (!o.fullPage) {
            // Always clip to the visual viewport: without an explicit clip a hidden tab under device-scale emulation
            // can come back tiled (the page repeated dsf x dsf times).
            const m = await cmd('Page.getLayoutMetrics');
            const vp = m.cssVisualViewport || m.visualViewport;
            if (vp?.clientWidth && vp?.clientHeight) {
                params.clip = {
                    x: vp.pageX ?? 0,
                    y: vp.pageY ?? 0,
                    width: vp.clientWidth,
                    height: vp.clientHeight,
                    scale: 1
                };
            }
        } else if (o.fullPage) {
            const m = await cmd('Page.getLayoutMetrics');
            const cs = m.cssContentSize || m.contentSize;
            const h = Math.min(Math.ceil(cs.height), 16000);
            params.clip = { x: 0, y: 0, width: Math.ceil(cs.width), height: h, scale: 1 };
        }
        // A tab that is hidden or in a minimized window may never paint a frame, so the first capture can hang.
        // Ladder: capture (6 s) -> focus emulation + retry (6 s) -> clear error.
        let shot;
        try {
            shot = await withTimeout(cmd('Page.captureScreenshot', params), 6000, 'Page.captureScreenshot');
        } catch (e) {
            if (e?.code !== 'cdp_timeout') {
                throw e;
            }
            try {
                await cmd('Emulation.setFocusEmulationEnabled', { enabled: true });
                // Chrome only allows surface captures now (fromSurface:false is rejected), so retry the same call.
                shot = await withTimeout(cmd('Page.captureScreenshot', params), 6000, 'Page.captureScreenshot (retry)');
            } catch (e2) {
                if (e2?.code === 'cdp_timeout') {
                    throw cdpError(
                        'The tab is not painting (its window is probably minimized or covered). ' +
                            'Use browser_window_resize with state "normal" (or browser_window_focus), or browser_window_open for a clean window, then retry.',
                        'tab_not_painting'
                    );
                }
                throw e2;
            }
        }
        return { mimeType: format === 'png' ? 'image/png' : 'image/jpeg', dataBase64: shot.data, method: 'cdp' };
    });
}

// ---- emulation -------------------------------------------------------------------------------

export const VIEWPORT_PRESETS = {
    mobile: { width: 375, height: 812, deviceScaleFactor: 3, mobile: true },
    'mobile-small': { width: 320, height: 568, deviceScaleFactor: 2, mobile: true },
    tablet: { width: 768, height: 1024, deviceScaleFactor: 2, mobile: true },
    laptop: { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false },
    desktop: { width: 1568, height: 772, deviceScaleFactor: 1, mobile: false }
};

const MOBILE_UA =
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';

/**
 * @param {number} tabId
 * @param {{preset?: string, width?: number, height?: number, deviceScaleFactor?: number, mobile?: boolean, userAgent?: string}} o
 */
export async function setViewport(tabId, o = {}) {
    const base = o.preset ? VIEWPORT_PRESETS[o.preset] : undefined;
    if (o.preset && !base) {
        throw cdpError(`Unknown preset "${o.preset}". Use: ${Object.keys(VIEWPORT_PRESETS).join(', ')}.`, 'invalid_params');
    }
    const width = o.width ?? base?.width;
    const height = o.height ?? base?.height;
    if (!width || !height) {
        throw cdpError('Give a preset, or width and height.', 'invalid_params');
    }
    const mobile = o.mobile ?? base?.mobile ?? false;
    const dsf = o.deviceScaleFactor ?? base?.deviceScaleFactor ?? 1;
    await attach(tabId);
    stickyOf(tabId).emulation = true;
    await send(tabId, 'Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: dsf,
        mobile,
        screenWidth: width,
        screenHeight: height
    });
    await send(tabId, 'Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 5 : 0 });
    if (mobile || o.userAgent) {
        await send(tabId, 'Emulation.setUserAgentOverride', { userAgent: o.userAgent ?? MOBILE_UA });
    }
    return { tabId, width, height, deviceScaleFactor: dsf, mobile, preset: o.preset ?? null };
}

export async function setColorScheme(tabId, scheme) {
    if (!['light', 'dark', 'none'].includes(scheme)) {
        throw cdpError('scheme must be light, dark or none.', 'invalid_params');
    }
    await attach(tabId);
    stickyOf(tabId).emulation = scheme !== 'none' || stickyOf(tabId).emulation;
    await send(tabId, 'Emulation.setEmulatedMedia', {
        features: scheme === 'none' ? [] : [{ name: 'prefers-color-scheme', value: scheme }]
    });
    return { tabId, colorScheme: scheme };
}

/** Clear viewport, touch, user agent and color-scheme overrides and release the debugger. */
export async function resetEmulation(tabId) {
    if (!attached.has(tabId)) {
        return { tabId, reset: true, wasActive: false };
    }
    try {
        await send(tabId, 'Emulation.clearDeviceMetricsOverride');
        await send(tabId, 'Emulation.setTouchEmulationEnabled', { enabled: false });
        await send(tabId, 'Emulation.setUserAgentOverride', { userAgent: '' });
        await send(tabId, 'Emulation.setEmulatedMedia', { features: [] });
    } finally {
        stickyOf(tabId).emulation = false;
        await detachIfIdle(tabId);
    }
    return { tabId, reset: true, wasActive: true };
}

// ---- pointer ---------------------------------------------------------------------------------

const BUTTONS = { left: 1, right: 2, middle: 4 };

async function mouse(cmd, type, x, y, button = 'none', clickCount = 0, buttons = 0) {
    await cmd('Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount, pointerType: 'mouse' });
}

/**
 * Real mouse input at viewport (CSS px) coordinates.
 * @param {number} tabId
 * @param {{action: 'move'|'click'|'double_click'|'right_click'|'drag', x:number, y:number, toX?:number, toY?:number,
 *   holdMs?: number, steps?: number}} o
 */
export async function pointer(tabId, o) {
    const { action, x, y } = o;
    if (![x, y].every(Number.isFinite)) {
        throw cdpError('x and y (viewport CSS pixels) are required.', 'invalid_params');
    }
    return withCdp(tabId, async (cmd) => {
        const hold = Math.min(Math.max(o.holdMs ?? 0, 0), 30000);
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        await mouse(cmd, 'mouseMoved', x, y);
        if (action === 'move') {
            if (hold) {
                await sleep(hold);
            }
        } else if (action === 'wheel') {
            await cmd('Input.dispatchMouseEvent', {
                type: 'mouseWheel', x, y, deltaX: Number(o.deltaX) || 0, deltaY: Number(o.deltaY) || 0, pointerType: 'mouse'
            });
        } else if (action === 'click' || action === 'double_click' || action === 'right_click') {
            const button = action === 'right_click' ? 'right' : 'left';
            const n = action === 'double_click' ? 2 : 1;
            for (let i = 1; i <= n; i++) {
                await mouse(cmd, 'mousePressed', x, y, button, i, BUTTONS[button]);
                if (hold && i === n) {
                    await sleep(hold);
                }
                await mouse(cmd, 'mouseReleased', x, y, button, i, 0);
            }
        } else if (action === 'drag') {
            const { toX, toY } = o;
            if (![toX, toY].every(Number.isFinite)) {
                throw cdpError('drag needs toX and toY.', 'invalid_params');
            }
            const steps = Math.min(Math.max(o.steps ?? 12, 2), 60);
            await mouse(cmd, 'mousePressed', x, y, 'left', 1, 1);
            for (let i = 1; i <= steps; i++) {
                const px = x + ((toX - x) * i) / steps;
                const py = y + ((toY - y) * i) / steps;
                await mouse(cmd, 'mouseMoved', px, py, 'left', 0, 1);
                await sleep(16);
            }
            if (hold) {
                await sleep(hold);
            }
            await mouse(cmd, 'mouseReleased', toX, toY, 'left', 1, 0);
        } else {
            throw cdpError(`Unknown pointer action "${action}".`, 'invalid_params');
        }
        return { ok: true, action, x, y, toX: o.toX ?? null, toY: o.toY ?? null };
    });
}

// ---- clipboard -------------------------------------------------------------------------------

async function grantClipboard(tabId) {
    await attach(tabId);
    try {
        await send(tabId, 'Browser.grantPermissions', {
            permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite']
        });
    } catch {
        /* older Chrome: permission may already be implied for user-gesture evaluate */
    }
}

export async function clipboardRead(tabId) {
    await grantClipboard(tabId);
    try {
        const r = await send(tabId, 'Runtime.evaluate', {
            expression: 'navigator.clipboard.readText()',
            awaitPromise: true,
            userGesture: true,
            returnByValue: true
        });
        if (r.exceptionDetails) {
            throw cdpError(r.exceptionDetails.exception?.description || 'clipboard read failed', 'clipboard_denied');
        }
        return { text: String(r.result?.value ?? '') };
    } finally {
        await detachIfIdle(tabId);
    }
}

export async function clipboardWrite(tabId, text) {
    await grantClipboard(tabId);
    try {
        const r = await send(tabId, 'Runtime.evaluate', {
            expression: `navigator.clipboard.writeText(${JSON.stringify(String(text))})`,
            awaitPromise: true,
            userGesture: true,
            returnByValue: true
        });
        if (r.exceptionDetails) {
            throw cdpError(r.exceptionDetails.exception?.description || 'clipboard write failed', 'clipboard_denied');
        }
        return { written: true, length: String(text).length };
    } finally {
        await detachIfIdle(tabId);
    }
}

// ---- recording (screencast) ------------------------------------------------------------------

/** tabId -> { frames: {t:number, data:string}[], startedAt:number, maxFrames:number } */
const recordings = new Map();

function onScreencastFrame(tabId, p) {
    const rec = recordings.get(tabId);
    // Always ack, or Chrome stops sending frames.
    chrome.debugger.sendCommand({ tabId }, 'Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
    if (!rec) {
        return;
    }
    if (rec.frames.length >= rec.maxFrames) {
        return;
    }
    rec.frames.push({ t: (p.metadata?.timestamp ?? Date.now() / 1000) * 1000, data: p.data });
}

export async function recordStart(tabId, o = {}) {
    if (recordings.has(tabId)) {
        throw cdpError('A recording is already running on this tab. Call browser_record_stop first.', 'already_recording');
    }
    await attach(tabId);
    stickyOf(tabId).recording = true;
    recordings.set(tabId, { frames: [], startedAt: Date.now(), maxFrames: o.maxFrames ?? 900 });
    await send(tabId, 'Page.startScreencast', {
        format: 'jpeg',
        quality: o.quality ?? 70,
        maxWidth: o.maxWidth ?? 1280,
        maxHeight: o.maxHeight ?? 1280,
        everyNthFrame: o.everyNthFrame ?? 1
    });
    return { tabId, recording: true };
}

export async function recordStop(tabId) {
    const rec = recordings.get(tabId);
    if (!rec) {
        throw cdpError('No recording is running on this tab.', 'not_recording');
    }
    try {
        await send(tabId, 'Page.stopScreencast');
    } catch {
        /* tab may have navigated away */
    }
    stickyOf(tabId).recording = false;
    await detachIfIdle(tabId);
    // Keep frames for record_fetch; the server drains them in chunks.
    const t0 = rec.frames[0]?.t ?? 0;
    const t1 = rec.frames.at(-1)?.t ?? 0;
    return { tabId, frameCount: rec.frames.length, durationMs: Math.round(t1 - t0) };
}

/** Return frames [from, from+count) with timestamps relative to the first frame. */
export function recordFetch(tabId, from, count) {
    const rec = recordings.get(tabId);
    if (!rec) {
        throw cdpError('No recording buffered for this tab.', 'not_recording');
    }
    const t0 = rec.frames[0]?.t ?? 0;
    const slice = rec.frames.slice(from, from + count).map((f) => ({ tMs: Math.round(f.t - t0), data: f.data }));
    return { frames: slice, total: rec.frames.length };
}

export function recordDiscard(tabId) {
    recordings.delete(tabId);
    return { discarded: true };
}

// ---- windows ---------------------------------------------------------------------------------

export async function windowList() {
    const wins = await chrome.windows.getAll({ populate: true });
    return {
        windows: wins.map((w) => ({
            windowId: w.id,
            focused: w.focused,
            state: w.state,
            type: w.type,
            left: w.left,
            top: w.top,
            width: w.width,
            height: w.height,
            tabs: (w.tabs ?? []).map((t) => ({ tabId: t.id, active: t.active, url: (t.url || '').slice(0, 200), title: (t.title || '').slice(0, 100) }))
        }))
    };
}

export async function windowOpen(o = {}) {
    const w = await chrome.windows.create({
        url: o.url || 'about:blank',
        type: o.popup ? 'popup' : 'normal',
        focused: o.focused !== false,
        width: o.width,
        height: o.height,
        left: o.left,
        top: o.top,
        incognito: false
    });
    const tab = w.tabs?.[0];
    return { windowId: w.id, tabId: tab?.id ?? null, width: w.width, height: w.height };
}

export async function windowResize(windowId, o = {}) {
    const upd = {};
    for (const k of ['width', 'height', 'left', 'top']) {
        if (o[k] != null) {
            upd[k] = o[k];
        }
    }
    if (o.state) {
        upd.state = o.state;
    }
    if (o.focused != null) {
        upd.focused = o.focused;
    }
    if (upd.width != null || upd.height != null || upd.left != null || upd.top != null) {
        upd.state = upd.state ?? 'normal';
    }
    const w = await chrome.windows.update(windowId, upd);
    return { windowId: w.id, state: w.state, left: w.left, top: w.top, width: w.width, height: w.height, focused: w.focused };
}

export async function windowFocus(windowId) {
    const w = await chrome.windows.update(windowId, { focused: true, drawAttention: true });
    return { windowId: w.id, focused: w.focused };
}

// ---- downloads -------------------------------------------------------------------------------

/** Recent downloads from chrome.downloads, optionally waiting for in-progress ones. */
export async function downloadsRecent(waitMs = 0, limit = 15) {
    const deadline = Date.now() + Math.min(Math.max(waitMs, 0), 30000);
    let items = [];
    for (;;) {
        items = await chrome.downloads.search({ orderBy: ['-startTime'], limit });
        if (!items.some((d) => d.state === 'in_progress') || Date.now() >= deadline) {
            break;
        }
        await new Promise((r) => setTimeout(r, 300));
    }
    const dir = items.find((d) => d.filename)?.filename?.replace(/[\\/][^\\/]*$/, '') ?? '';
    return {
        downloads: items.map((d) => ({
            id: d.id,
            suggestedFilename: (d.filename || '').split(/[\\/]/).pop() || '',
            url: (d.finalUrl || d.url || '').slice(0, 500),
            state: d.state === 'complete' ? 'completed' : d.state === 'interrupted' ? 'failed' : 'in_progress',
            path: d.filename || undefined,
            sizeBytes: d.fileSize > 0 ? d.fileSize : d.totalBytes > 0 ? d.totalBytes : undefined,
            error: d.error || undefined
        })),
        downloadDir: dir
    };
}

// ---- pure helpers (unit-tested in the server package via a copy-free dynamic import) ----------

/** Viewport (top-frame CSS px) centre of a ref's rect given the frame offset. */
export function centreFromRect(rect, frameOff = { x: 0, y: 0 }) {
    return { x: frameOff.x + rect.x + rect.w / 2, y: frameOff.y + rect.y + rect.h / 2 };
}
