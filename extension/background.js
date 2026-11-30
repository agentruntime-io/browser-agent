// SPDX-License-Identifier: Apache-2.0
/**
 * AgentRuntime Browser Agent — MV3 service worker (WebSocket client to localhost bridge).
 */

import { DEFAULT_WS_PORT, WS_PORT_FALLBACK_ATTEMPTS } from './constants.js';
import * as cdp from './cdp.js';
import * as soft from './soft.js';
import * as policy from './policy.js';

/**
 * One WebSocket per MCP host (Claude, Cursor, another Claude session ...). Each host runs its own server on its own
 * port; we stay connected to all of them. Replies always go back on the socket the request came in on.
 * @type {Map<number, WebSocket>}
 */
const sockets = new Map();
/** port -> time until which we skip it because another extension (profile) already holds that server. */
const busyUntil = new Map();
const BUSY_BACKOFF_MS = 5 * 60 * 1000;
/** The ports a helper may tell us about: the helpers' own fall-forward range. Anything else is ignored. */
const PEER_PORT_MIN = DEFAULT_WS_PORT;
const PEER_PORT_MAX = DEFAULT_WS_PORT + WS_PORT_FALLBACK_ATTEMPTS - 1;

/** Send only on an open socket: sending on a closing one makes Chrome log an error although nothing is wrong. */
function safeSend(sock, text) {
    if (sock.readyState !== WebSocket.OPEN) {
        return false;
    }
    try {
        sock.send(text);
        return true;
    } catch {
        return false;
    }
}
/** Last agent that sent a request (shown in the popup). */
let lastRequest = null;

/** Identity of this extension install = this Chrome profile. Loaded from storage before any connection. */
const identity = { instanceId: '', label: '' };
const identityReady = (async () => {
    const o = await chrome.storage.local.get(['instanceId', 'profileLabel']);
    let id = o.instanceId;
    if (!id) {
        id = crypto.randomUUID();
        await chrome.storage.local.set({ instanceId: id });
    }
    identity.instanceId = id;
    identity.label = (o.profileLabel || '').trim() || `profile-${id.slice(0, 4)}`;
})();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @type {Map<string, (out: unknown) => void>} */
const approvalWaiters = new Map();

/** @type {{ url: string, statusCode: number, method: string, ts: number, type: string }[]} */
const networkRing = [];
const NETWORK_CAP = 80;

try {
    chrome.webRequest.onCompleted.addListener(
        (d) => {
            if (!/^https?:/i.test(d.url || '')) {
                return;
            }
            networkRing.push({
                tabId: d.tabId,
                url: (d.url || '').slice(0, 800),
                statusCode: d.statusCode ?? 0,
                method: d.method || 'GET',
                ts: Date.now(),
                type: d.type || 'unknown'
            });
            while (networkRing.length > NETWORK_CAP) {
                networkRing.shift();
            }
        },
        { urls: ['http://*/*', 'https://*/*'] }
    );
} catch (e) {
    console.warn('[browser-automation] webRequest init failed', e);
}

chrome.runtime.onInstalled.addListener((details) => {
    if (details.reason === 'install') {
        // The extension does nothing without the local helper, so show the setup guide once.
        void chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
    }
    chrome.storage.local.get('wsPort', (o) => {
        if (o.wsPort == null) {
            chrome.storage.local.set({ wsPort: DEFAULT_WS_PORT });
        }
    });
});

function frameIdFromParams(params) {
    if (params.frameId == null || params.frameId === '') {
        return undefined;
    }
    const n = Number(params.frameId);
    return Number.isFinite(n) ? n : undefined;
}

async function ensureInject(tabId, params) {
    const fid = frameIdFromParams(params);
    const target =
        fid !== undefined ? { tabId, frameIds: [fid] } : { tabId, allFrames: false };
    await chrome.scripting.executeScript({
        target,
        files: ['content.js']
    });
}

async function rpcToTab(tabId, method, params) {
    await ensureInject(tabId, params);
    const fid = frameIdFromParams(params);
    // Always target one frame explicitly: without frameId the message is delivered to EVERY frame
    // that has the content script, and a child frame's same-named ref (e2) can answer first.
    const opts = { frameId: fid !== undefined ? fid : 0 };
    const raw = await chrome.tabs.sendMessage(
        tabId,
        { type: 'ba-rpc', method, params },
        opts
    );
    return raw;
}

// ---- iframe support -------------------------------------------------------------------------
// Content scripts run per frame. get_page_structure/get_page_text fan out to every frame; nodes from
// child frames get refs "f<frameId>.e<n>", which dispatchRequest routes back to the right frame.

/** tabId -> Map(frameId -> {x, y}) offset of the frame's viewport inside the top viewport. */
const frameOffsetsByTab = new Map();

const CAPTCHA_FRAME_RE = [
    [/google\.com\/recaptcha|recaptcha\.net/i, 'recaptcha'],
    [/hcaptcha\.com/i, 'hcaptcha'],
    [/challenges\.cloudflare\.com|turnstile/i, 'turnstile'],
    [/arkoselabs\.com|funcaptcha/i, 'arkose'],
    [/geetest\.com/i, 'geetest']
];

function detectCaptcha(urls) {
    for (const u of urls) {
        for (const [re, provider] of CAPTCHA_FRAME_RE) {
            if (re.test(u)) {
                return { provider, frameUrl: String(u).slice(0, 200) };
            }
        }
    }
    return null;
}

/** Inject content.js into every frame; returns child frame ids (excludes top frame 0). */
async function childFrameIds(tabId) {
    try {
        const res = await chrome.scripting.executeScript({
            target: { tabId, allFrames: true },
            files: ['content.js']
        });
        return [...new Set(res.map((r) => r.frameId))].filter((id) => id !== 0);
    } catch {
        return [];
    }
}

async function frameRpc(tabId, frameId, method, params) {
    try {
        const r = await chrome.tabs.sendMessage(tabId, { type: 'ba-rpc', method, params }, { frameId });
        return r?.ok ? r.result : null;
    } catch {
        return null;
    }
}

function sameUrlLoose(a, b) {
    if (a === b) {
        return true;
    }
    try {
        const ua = new URL(a);
        const ub = new URL(b);
        return ua.origin === ub.origin && ua.pathname === ub.pathname;
    } catch {
        return false;
    }
}

async function structureWithFrames(tabId, params) {
    const top = wrapRpcResult(await rpcToTab(tabId, 'get_page_structure', params));
    if (params.includeFrames === false || frameIdFromParams(params) !== undefined) {
        return top;
    }
    const ids = await childFrameIds(tabId);
    if (!ids.length) {
        return top;
    }
    const maxNodes = params.maxNodes ?? 500;
    const viewportOnly = params.viewportOnly !== false;
    const frames = [];
    for (const fid of ids) {
        const r = await frameRpc(tabId, fid, 'get_page_structure', {
            ...params,
            viewportOnly: false,
            includeRects: true,
            maxNodes
        });
        if (r) {
            frames.push({ fid, ...r });
        }
    }
    // Locate each frame's <iframe> element (in top or another frame) by URL to learn its offset + parent.
    const iframeEntries = [];
    const collect = (owner, nodes) => {
        for (const n of nodes) {
            if (n.frameSrc) {
                iframeEntries.push({ owner, src: n.frameSrc, rect: n.rect, ref: n.ref, used: false });
            }
        }
    };
    collect(0, top.nodes);
    for (const f of frames) {
        collect(f.fid, f.nodes);
    }
    const link = new Map(); // fid -> entry
    for (const f of frames) {
        const entry =
            iframeEntries.find((e) => !e.used && e.owner !== f.fid && e.src === f.url) ||
            iframeEntries.find((e) => !e.used && e.owner !== f.fid && sameUrlLoose(e.src, f.url)) ||
            iframeEntries.find((e) => !e.used && e.owner !== f.fid && e.src === 'about:srcdoc' && /^about:/.test(f.url));
        if (entry) {
            entry.used = true;
            link.set(f.fid, entry);
        }
    }
    const offsets = new Map([[0, { x: 0, y: 0 }]]);
    const offsetOf = (fid, depth = 0) => {
        if (offsets.has(fid)) {
            return offsets.get(fid);
        }
        const e = link.get(fid);
        if (!e || !e.rect || depth > 8) {
            return null;
        }
        const parent = offsetOf(e.owner, depth + 1);
        if (!parent) {
            return null;
        }
        const o = { x: parent.x + e.rect.x, y: parent.y + e.rect.y };
        offsets.set(fid, o);
        return o;
    };
    frameOffsetsByTab.set(tabId, offsets);

    const usedRefs = (owner) => new Set(iframeEntries.filter((e) => e.used && e.owner === owner).map((e) => e.ref));
    const nodes = top.nodes.filter((n) => !usedRefs(0).has(n.ref)); // expanded iframes are replaced by their contents
    let truncated = !!top.truncated;
    const frameSummaries = [];
    for (const f of frames) {
        const off = offsetOf(f.fid);
        if (!off && viewportOnly) {
            continue; // hidden/off-screen frame (no visible <iframe> found for it)
        }
        const skip = usedRefs(f.fid);
        let added = 0;
        for (const n of f.nodes) {
            if (skip.has(n.ref)) {
                continue;
            }
            if (nodes.length >= maxNodes) {
                truncated = true;
                break;
            }
            const out = { ...n, ref: `f${f.fid}.${n.ref}`, frameId: f.fid, frameUrl: f.url };
            delete out.frameSrc;
            if (n.rect && off) {
                out.rect = { x: n.rect.x + off.x, y: n.rect.y + off.y, w: n.rect.w, h: n.rect.h };
            } else if (n.rect) {
                out.rectSpace = 'frame';
            }
            if (params.includeRects === false) {
                delete out.rect;
            }
            nodes.push(out);
            added += 1;
        }
        if (added) {
            frameSummaries.push({ prefix: `f${f.fid}`, url: f.url, nodeCount: added });
        }
    }
    for (const n of nodes) {
        delete n.frameSrc;
    }
    const captcha = detectCaptcha(frames.map((f) => f.url));
    return {
        ...top,
        nodes,
        truncated,
        emptyHint: nodes.length === 0 ? top.emptyHint : null,
        ...(frameSummaries.length ? { frames: frameSummaries } : {}),
        ...(captcha
            ? { captcha, humanRequired: true, hint: `Captcha detected (${captcha.provider}); it requires a human.` }
            : {})
    };
}

async function pageTextWithFrames(tabId, params) {
    const top = wrapRpcResult(await rpcToTab(tabId, 'get_page_text', params));
    if (params.includeFrames === false || frameIdFromParams(params) !== undefined) {
        return top;
    }
    const max = params.maxChars ?? 50000;
    let text = top.text;
    for (const fid of await childFrameIds(tabId)) {
        if (text.length > max) {
            break;
        }
        const r = await frameRpc(tabId, fid, 'get_page_text', params);
        if (r && r.text && r.text.trim()) {
            text += `\n\n[iframe ${String(r.url).slice(0, 100)}]\n${r.text.trim()}`;
        }
    }
    return { ...top, text: text.slice(0, max), truncated: top.truncated || text.length > max, sourceLength: text.length };
}

async function assertTabExists(tabId, { storedTarget = false } = {}) {
    try {
        await chrome.tabs.get(tabId);
        return tabId;
    } catch {
        if (storedTarget) {
            await chrome.storage.local.remove('connectedTabId');
        }
        const prefix = storedTarget ? 'Extension target tab' : 'Tab';
        throw Object.assign(
            new Error(
                `${prefix} #${tabId} was closed or is no longer available. ` +
                    (storedTarget
                        ? 'Pass tabId from browser_get_tabs / browser_tab_open, or focus an https:// tab in Chrome.'
                        : 'Use browser_get_tabs or browser_tab_open to pick a valid tabId.')
            ),
            { code: 'stale_target_tab', details: { tabId } }
        );
    }
}

async function getActiveAutomatableTabId() {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab?.id) {
        throw Object.assign(new Error('No active tab in the focused window.'), {
            code: 'not_connected'
        });
    }
    const url = tab.url || tab.pendingUrl || '';
    if (!/^https?:\/\//i.test(url)) {
        throw Object.assign(
            new Error(
                `Active tab #${tab.id} is not a normal web page (${url || 'empty'}). ` +
                    'Focus an https:// tab, pass tabId from browser_get_tabs, or use browser_tab_open.'
            ),
            { code: 'not_connected', details: { tabId: tab.id, url } }
        );
    }
    return tab.id;
}

/**
 * Tab policy (see policy.js): freeform | follow | pinned, set only from the popup. Stored as `tabMode` and `pinnedTabs`.
 * Older installs: tabMode 'agent' = freeform, 'front' = follow, a stored `connectedTabId` = one pinned tab.
 */
async function getPolicyState() {
    const o = await chrome.storage.local.get(['tabMode', 'pinnedTabs', 'connectedTabId']);
    const mode = policy.normalizeMode(o.tabMode, o.connectedTabId);
    const pinned = Array.isArray(o.pinnedTabs)
        ? o.pinnedTabs.filter(Number.isFinite)
        : o.connectedTabId != null
          ? [o.connectedTabId]
          : [];
    return { mode, pinned };
}

async function frontTabId() {
    const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return t?.id ?? null;
}

let lastUsedPinned = null;

// A closed tab leaves the pinned set.
chrome.tabs.onRemoved.addListener(async (id) => {
    const o = await chrome.storage.local.get('pinnedTabs');
    if (Array.isArray(o.pinnedTabs) && o.pinnedTabs.includes(id)) {
        await chrome.storage.local.set({ pinnedTabs: o.pinnedTabs.filter((x) => x !== id) });
    }
    if (lastUsedPinned === id) {
        lastUsedPinned = null;
    }
});

async function getTargetTabId(params) {
    const { mode, pinned } = await getPolicyState();
    const front = mode === 'follow' ? await frontTabId() : null;
    const requested = params.tabId != null && params.tabId !== '' ? Number(params.tabId) : null;
    const r = policy.resolveTarget({
        mode,
        pinned,
        front,
        lastUsedPinned,
        requested,
        fromAgentDefault: params.tabFromAgentDefault === true
    });
    if (r.error) {
        throw Object.assign(new Error(r.error.message), { code: r.error.code });
    }
    if (mode === 'pinned' && r.tabId != null) {
        lastUsedPinned = r.tabId;
    }
    if (r.tabId != null) {
        return assertTabExists(r.tabId, { storedTarget: false });
    }
    return getActiveAutomatableTabId();
}

function wrapRpcResult(r) {
    if (r && r.ok) {
        return r.result;
    }
    const em = r?.error;
    const e = new Error(em?.message || 'rpc_error');
    e.code = em?.code || 'internal';
    throw e;
}

/**
 * Normalize bridge op names (handles MCP-style `browser_*` aliases, stray whitespace).
 * @param {unknown} method
 * @returns {string}
 */
function wireOpName(method) {
    if (typeof method !== 'string') {
        return '';
    }
    let s = method.replace(/[\u200B-\u200D\uFEFF]/g, '').trim().toLowerCase();
    if (s.startsWith('browser_')) {
        s = s.slice('browser_'.length);
    }
    return s;
}

/** Viewport centre (top-frame CSS px) of a snapshot ref, accounting for iframe offset. */
async function refCentre(tabId, params, rawRef) {
    let ref = String(rawRef).trim();
    let fid = frameIdFromParams(params);
    const m = /^@?f(\d+)\.(.+)$/.exec(ref);
    if (m) {
        fid = Number(m[1]);
        ref = m[2];
    } else if (ref.startsWith('@')) {
        ref = ref.slice(1);
    }
    const r = await rpcToTab(tabId, 'get_ref_presentation_rect', { ref, frameId: fid });
    if (!r?.ok) {
        return wrapRpcResult(r);
    }
    const off = fid !== undefined ? frameOffsetsByTab.get(tabId)?.get(fid) : { x: 0, y: 0 };
    if (!off) {
        throw Object.assign(new Error('Frame position unknown — take a fresh browser_snapshot, then retry.'), { code: 'stale_ref' });
    }
    return cdp.centreFromRect(r.result, off);
}

/**
 * @param {string} method
 * @param {Record<string, unknown>} params
 * @param {string} requestId  WebSocket request id (needed for ask_confirmation)
 */
/** Page size and pixel ratio, so a screenshot can be mapped back to page (CSS) coordinates for clicks. */
async function viewportInfo(tabId) {
    try {
        const [r] = await chrome.scripting.executeScript({
            target: { tabId },
            func: () => ({
                cssWidth: window.innerWidth,
                cssHeight: window.innerHeight,
                dpr: window.devicePixelRatio,
                scrollX: Math.round(window.scrollX),
                scrollY: Math.round(window.scrollY)
            })
        });
        return r?.result ?? null;
    } catch {
        return null;
    }
}

async function dispatchRequest(method, params, requestId) {
    const op = wireOpName(method);

    // Tab policy: in follow and pinned mode some calls are refused and lists show only allowed tabs.
    const pol = await getPolicyState();
    const refusal = policy.blockedOp(pol.mode, op);
    if (refusal) {
        throw Object.assign(new Error(refusal), { code: 'tab_not_allowed' });
    }
    const allowed = policy.allowedSet(pol.mode, pol.pinned, pol.mode === 'follow' ? await frontTabId() : null);

    if (op === 'get_tabs') {
        const q = params.activeOnly
            ? { active: true, currentWindow: true }
            : {};
        const tabs = (await chrome.tabs.query(q)).filter((t) => !allowed || allowed.has(t.id));
        return {
            tabs: tabs.map((t) => ({
                tabId: t.id,
                title: t.title,
                url: t.url,
                active: t.active
            }))
        };
    }

    if (op === 'tab_open') {
        const rawUrl = params.url != null ? String(params.url).trim() : '';
        const tab = await chrome.tabs.create({
            url: rawUrl || 'about:blank',
            active: params.active !== false
        });
        return {
            tabId: tab.id,
            url: tab.pendingUrl || tab.url || rawUrl || 'about:blank',
            title: tab.title ?? ''
        };
    }

    if (op === 'window_list') {
        const out = await cdp.windowList();
        if (!allowed) {
            return out;
        }
        const windows = out.windows
            .map((w) => ({ ...w, tabs: w.tabs.filter((t) => allowed.has(t.tabId)) }))
            .filter((w) => w.tabs.length > 0);
        return { windows };
    }
    if (op === 'window_open') {
        return cdp.windowOpen(params);
    }
    if (op === 'window_resize') {
        return cdp.windowResize(Number(params.windowId), params);
    }
    if (op === 'window_focus') {
        return cdp.windowFocus(Number(params.windowId));
    }
    if (op === 'get_downloads') {
        return cdp.downloadsRecent(Number(params.waitMs) || 0);
    }

    if (op === 'get_network_log') {
        const max = Math.min(Number(params.maxEntries) || 50, NETWORK_CAP);
        const entries = networkRing.filter((e) => !allowed || allowed.has(e.tabId));
        return { entries: entries.slice(-max) };
    }

    const tabId = await getTargetTabId(params);
    if (lastRequest) {
        lastRequest.tabId = tabId;
    }

    // Snapshot-style refs: "@e3" -> "e3"; frame refs "f4.e2" -> frameId 4 + ref "e2".
    if (typeof params.ref === 'string') {
        const m = /^@?f(\d+)\.(.+)$/.exec(params.ref.trim());
        if (m) {
            params = { ...params, frameId: Number(m[1]), ref: m[2] };
        } else if (params.ref.startsWith('@')) {
            params = { ...params, ref: params.ref.slice(1) };
        }
    }

    switch (op) {
        case 'navigate': {
            const raw = String(params.url ?? '').trim();
            if (!/^https:\/\//i.test(raw) && !/^http:\/\//i.test(raw)) {
                throw Object.assign(new Error('navigate requires an absolute http(s) URL'), {
                    code: 'invalid_params'
                });
            }
            await chrome.tabs.update(tabId, { url: raw });
            const t = await chrome.tabs.get(tabId);
            return {
                navigated: true,
                tabId: t.id,
                url: t.url ?? raw,
                pendingUrl: t.pendingUrl
            };
        }
        case 'get_current_tab': {
            // The orientation call: where am I, in which profile, and what am I allowed to do.
            const t = await chrome.tabs.get(tabId);
            const win = await chrome.windows.get(t.windowId).catch(() => null);
            return {
                tabId: t.id,
                title: t.title,
                url: t.url,
                windowId: t.windowId,
                active: t.active,
                scriptable: /^https?:/i.test(t.url || ''),
                profile: identity.label,
                tabMode: pol.mode,
                tabRule: policy.modeSummary(pol.mode),
                pinnedTabs: pol.mode === 'pinned' ? pol.pinned : undefined,
                window: win ? { state: win.state, focused: win.focused } : undefined
            };
        }
        case 'get_page_text':
            return pageTextWithFrames(tabId, params);
        case 'get_page_structure':
            return structureWithFrames(tabId, params);
        case 'click_element':
        case 'fill_input':
        case 'press_key':
        case 'scroll':
        case 'select_option':
        case 'hover':
        case 'get_selected_text':
        case 'check_text_contains':
        case 'get_ref_viewport_rect':
        case 'get_ref_presentation_rect':
        case 'get_viewport_chrome_insets':
        case 'set_file_input': {
            const r = await rpcToTab(tabId, op, params);
            return wrapRpcResult(r);
        }
        case 'get_ref_screen_rect': {
            const tab = await chrome.tabs.get(tabId);
            const win = await chrome.windows.get(tab.windowId);
            const presR = await rpcToTab(tabId, 'get_ref_presentation_rect', params);
            if (!presR?.ok) {
                return wrapRpcResult(presR);
            }
            const pres = presR.result;
            // Chrome insets must come from the TOP frame (an iframe's innerHeight is not the window's).
            const insetsR = await rpcToTab(tabId, 'get_viewport_chrome_insets', { ...params, frameId: undefined });
            if (!insetsR?.ok) {
                return wrapRpcResult(insetsR);
            }
            const insets = insetsR.result;
            const fid = frameIdFromParams(params);
            const frameOff = fid !== undefined ? frameOffsetsByTab.get(tabId)?.get(fid) : { x: 0, y: 0 };
            if (!frameOff) {
                throw Object.assign(
                    new Error('Frame position unknown — take a fresh browser_snapshot, then retry.'),
                    { code: 'stale_ref' }
                );
            }
            const screenX = win.left + insets.left + frameOff.x + pres.x;
            const screenY = win.top + insets.top + frameOff.y + pres.y;
            const width = pres.w;
            const height = pres.h;
            return {
                screenX,
                screenY,
                width,
                height,
                centerX: screenX + width / 2,
                centerY: screenY + height / 2,
                viewport: { x: pres.x, y: pres.y, w: pres.w, h: pres.h },
                window: { left: win.left, top: win.top, width: win.width, height: win.height },
                chromeInsets: { left: insets.left, top: insets.top, dpr: insets.dpr },
                mapping: 'chrome.windows+insets'
            };
        }
        case 'wait_for': {
            const urlSub =
                params.urlContains != null && String(params.urlContains).trim()
                    ? String(params.urlContains)
                    : null;
            const textSub =
                params.textContains != null && String(params.textContains).trim()
                    ? String(params.textContains)
                    : null;
            if (!urlSub && !textSub) {
                throw Object.assign(new Error('wait_for needs urlContains and/or textContains'), {
                    code: 'invalid_params'
                });
            }
            const timeoutMs = Math.min(Math.max(Number(params.timeoutMs) || 30000, 500), 120000);
            const pollMs = Math.min(Math.max(Number(params.pollMs) || 400, 100), 3000);
            const t0 = Date.now();
            while (Date.now() - t0 < timeoutMs) {
                if (urlSub) {
                    const t = await chrome.tabs.get(tabId);
                    const u = t.url || '';
                    if (u.includes(urlSub)) {
                        return {
                            ok: true,
                            matched: 'url',
                            waitedMs: Date.now() - t0,
                            url: u
                        };
                    }
                }
                if (textSub) {
                    try {
                        const r = await rpcToTab(tabId, 'check_text_contains', {
                            ...params,
                            substring: textSub
                        });
                        if (r && r.ok && r.result && r.result.found) {
                            return { ok: true, matched: 'text', waitedMs: Date.now() - t0 };
                        }
                    } catch {
                        /* tab may not be injectable yet */
                    }
                }
                await new Promise((r) => setTimeout(r, pollMs));
            }
            return { ok: false, matched: 'timeout', waitedMs: Date.now() - t0 };
        }
        case 'screenshot_element': {
            const ref = String(params.ref ?? '');
            if (!ref) {
                throw Object.assign(new Error('ref required'), { code: 'invalid_params' });
            }
            const scrollR = await rpcToTab(tabId, 'scroll', { ...params, ref, block: 'center' });
            wrapRpcResult(scrollR);
            const t = await chrome.tabs.get(tabId);
            await chrome.tabs.update(tabId, { active: true });
            await chrome.windows.update(t.windowId, { focused: true });
            await new Promise((r) => setTimeout(r, Number(params.settleMs) || 150));
            const rectR = await rpcToTab(tabId, 'get_ref_viewport_rect', { ...params, ref });
            const rect = wrapRpcResult(rectR);
            const fmt = params.format === 'png' ? 'png' : 'jpeg';
            const capOpts =
                fmt === 'png'
                    ? { format: 'png' }
                    : { format: 'jpeg', quality: params.quality ?? 85 };
            await soft.paceCapture();
            const dataUrl = await chrome.tabs.captureVisibleTab(t.windowId, capOpts);
            const mimeType = fmt === 'png' ? 'image/png' : 'image/jpeg';
            const base64 = dataUrl.split(',')[1] || '';
            return {
                mimeType,
                dataBase64: base64,
                cropCssRect: rect
            };
        }
        case 'console_recent': {
            const fid = frameIdFromParams(params);
            const target =
                fid !== undefined ? { tabId, frameIds: [fid] } : { tabId, allFrames: false };
            await chrome.scripting.executeScript({
                target,
                world: 'MAIN',
                func: () => {
                    const max = 100;
                    window.__BAConsoleLog = window.__BAConsoleLog || [];
                    if (!window.__BAConsoleHooked) {
                        window.__BAConsoleHooked = true;
                        ['log', 'warn', 'error', 'info', 'debug'].forEach((level) => {
                            const orig = console[level].bind(console);
                            console[level] = function (...args) {
                                try {
                                    const msg = args
                                        .map((a) => {
                                            try {
                                                return typeof a === 'object'
                                                    ? JSON.stringify(a).slice(0, 500)
                                                    : String(a);
                                            } catch {
                                                return String(a);
                                            }
                                        })
                                        .join(' ')
                                        .slice(0, 2000);
                                    window.__BAConsoleLog.push({
                                        t: Date.now(),
                                        level,
                                        msg
                                    });
                                    while (window.__BAConsoleLog.length > max) {
                                        window.__BAConsoleLog.shift();
                                    }
                                } catch (_) {
                                    /* ignore */
                                }
                                return orig(...args);
                            };
                        });
                    }
                }
            });
            const clear = params.clear === true;
            const lim = Math.min(Number(params.maxEntries) || 50, 100);
            const [inj] = await chrome.scripting.executeScript({
                target,
                world: 'MAIN',
                args: [clear, lim],
                func: (clearFlag, limit) => {
                    const a = window.__BAConsoleLog || [];
                    const slice = a.slice(-limit);
                    if (clearFlag) {
                        window.__BAConsoleLog = [];
                    }
                    return { entries: slice };
                }
            });
            return inj.result;
        }
        case 'evaluate_expression': {
            // Running a script string sent by an agent is the most powerful call here, so it is off unless the user
            // turns it on in the popup (Advanced). The server also needs BROWSER_AGENT_ALLOW_EVAL=1.
            const { allowEval } = await chrome.storage.local.get('allowEval');
            if (allowEval !== true) {
                throw Object.assign(
                    new Error('Script evaluation is switched off in the extension. Turn on "Allow page script evaluation" in the popup (Advanced) to use browser_evaluate.'),
                    { code: 'eval_disabled' }
                );
            }
            const expr = String(params.expression ?? '').trim();
            if (!expr) {
                throw Object.assign(new Error('expression required'), { code: 'invalid_params' });
            }
            const fid = frameIdFromParams(params);
            const target =
                fid !== undefined ? { tabId, frameIds: [fid] } : { tabId, allFrames: false };
            const [inj] = await chrome.scripting.executeScript({
                target,
                world: 'MAIN',
                args: [expr],
                func: (src) => {
                    try {
                        const r = (0, eval)(src);
                        let serialized;
                        if (r === undefined) {
                            serialized = 'undefined';
                        } else if (r === null) {
                            serialized = 'null';
                        } else if (typeof r === 'object') {
                            try {
                                serialized = JSON.stringify(r);
                            } catch {
                                serialized = String(r);
                            }
                        } else {
                            serialized = String(r);
                        }
                        return { ok: true, result: serialized.slice(0, 50000) };
                    } catch (e) {
                        return {
                            ok: false,
                            error: e instanceof Error ? e.message : String(e)
                        };
                    }
                }
            });
            return inj.result;
        }
        case 'screenshot_visible': {
            // mode: 'auto' (default) uses the fast tab capture only when the tab is the active tab of a focused
            // window, otherwise CDP (works hidden/covered). 'visible' forces tab capture (focuses the window).
            // 'cdp' forces CDP. fullPage and clip are CDP-only.
            const t = await chrome.tabs.get(tabId);
            let win = await chrome.windows.get(t.windowId);
            // A minimized window never paints, so nothing can capture it. With restoreWindow:true we un-minimize it
            // without focusing it, capture, and minimize it again (it flashes on screen for about half a second).
            const wasMinimized = win.state === 'minimized';
            if (wasMinimized) {
                if (params.restoreWindow !== true) {
                    throw Object.assign(
                        new Error(
                            'The tab is in a minimized window, which does not paint. Pass restoreWindow:true (briefly restores it and minimizes it again), ' +
                                'or use browser_window_open for a dedicated window.'
                        ),
                        { code: 'tab_not_painting' }
                    );
                }
                await chrome.windows.update(t.windowId, { state: 'normal', focused: false });
                await chrome.tabs.update(tabId, { active: true });
                await sleep(450);
                win = await chrome.windows.get(t.windowId);
            }
            try {
            const mode = params.mode === 'visible' || params.mode === 'cdp' ? params.mode : 'auto';
            const fmt = params.format === 'png' ? 'png' : 'jpeg';
            // DevTools capture only when the call needs it (full page, clip, or mode:'cdp'). Everything else uses the
            // tab capture, which shows no Chrome debugging bar.
            const wantCdp = mode === 'cdp' || params.fullPage === true || params.clip != null;
            if (wantCdp) {
                const shot = await cdp.cdpScreenshot(tabId, {
                    format: fmt,
                    quality: params.quality ?? 80,
                    fullPage: params.fullPage === true,
                    clip: params.clip
                });
                return { ...shot, imageScale: 1, viewport: await viewportInfo(tabId) };
            }
            await chrome.tabs.update(tabId, { active: true });
            await chrome.windows.update(t.windowId, { focused: true });
            const capOpts =
                fmt === 'png'
                    ? { format: 'png' }
                    : { format: 'jpeg', quality: params.quality ?? 80 };
            await soft.paceCapture();
            const dataUrl = await chrome.tabs.captureVisibleTab(t.windowId, capOpts);
            const mimeType = fmt === 'png' ? 'image/png' : 'image/jpeg';
            const base64 = dataUrl.split(',')[1] || '';
            const viewport = await viewportInfo(tabId);
            return { mimeType, dataBase64: base64, method: 'tab', restoredWindow: wasMinimized, imageScale: viewport?.dpr ?? 1, viewport };
            } finally {
                if (wasMinimized) {
                    await chrome.windows.update(t.windowId, { state: 'minimized' }).catch(() => undefined);
                }
            }
        }
        case 'set_viewport':
            return params.engine === 'cdp' ? cdp.setViewport(tabId, params) : soft.softSetViewport(tabId, params);
        case 'set_color_scheme':
            return cdp.setColorScheme(tabId, String(params.scheme ?? ''));
        case 'reset_emulation': {
            const out = await soft.softResetViewport(tabId);
            if (await cdp.enabled()) {
                await cdp.resetEmulation(tabId);
            }
            return out;
        }
        case 'pointer': {
            let { x, y, toX, toY } = params;
            if (typeof params.ref === 'string' && (x == null || y == null)) {
                const c = await refCentre(tabId, params, params.ref);
                x = c.x;
                y = c.y;
            }
            if (typeof params.toRef === 'string' && (toX == null || toY == null)) {
                const c = await refCentre(tabId, { ...params, frameId: undefined }, params.toRef);
                toX = c.x;
                toY = c.y;
            }
            const pp = { ...params, x, y, toX, toY };
            return params.engine === 'cdp' ? cdp.pointer(tabId, pp) : soft.softPointer(tabId, pp);
        }
        case 'clipboard_read':
            return params.engine === 'cdp' ? cdp.clipboardRead(tabId) : soft.softClipboardRead(tabId);
        case 'clipboard_write':
            return params.engine === 'cdp'
                ? cdp.clipboardWrite(tabId, params.text ?? '')
                : soft.softClipboardWrite(tabId, params.text ?? '');
        case 'record_start':
            return params.engine === 'cdp' ? cdp.recordStart(tabId, params) : soft.softRecordStart(tabId, params);
        case 'record_stop':
            return soft.hasSoftRecording(tabId) ? soft.softRecordStop(tabId) : cdp.recordStop(tabId);
        case 'record_fetch': {
            const n = Math.min(Number(params.count) || 10, 25);
            return soft.hasSoftRecording(tabId)
                ? soft.softRecordFetch(tabId, Number(params.from) || 0, n)
                : cdp.recordFetch(tabId, Number(params.from) || 0, n);
        }
        case 'record_discard':
            return soft.hasSoftRecording(tabId) ? soft.softRecordDiscard(tabId) : cdp.recordDiscard(tabId);
        case 'wait': {
            const ms = Math.min(params.ms ?? 500, 30000);
            await new Promise((r) => setTimeout(r, ms));
            return { ok: true, waitedMs: ms };
        }
        case 'go_back': {
            try {
                await chrome.tabs.goBack(tabId);
            } catch (e) {
                throw Object.assign(
                    new Error(e instanceof Error ? e.message : 'tabs.goBack failed'),
                    { code: 'go_back_failed' }
                );
            }
            return { wentBack: true, tabId };
        }
        case 'reload': {
            await chrome.tabs.reload(tabId, {
                bypassCache: params.bypassCache === true
            });
            return { reloaded: true, tabId };
        }
        case 'tab_close': {
            await chrome.tabs.remove(tabId);
            return { closed: true, tabId };
        }
        case 'tab_activate': {
            const t = await chrome.tabs.get(tabId);
            await chrome.tabs.update(tabId, { active: true });
            await chrome.windows.update(t.windowId, { focused: true });
            return { activated: true, tabId };
        }
        case 'ask_confirmation':
            return askConfirmation(params, requestId);
        default:
            throw Object.assign(new Error(`unknown_method:${op || String(method)}`), {
                code: 'unknown_method'
            });
    }
}

function askConfirmation(params, requestId) {
    const timeoutMs = params.timeoutMs ?? 120000;
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            approvalWaiters.delete(requestId);
            resolve({ decision: 'denied', reason: 'timeout' });
        }, timeoutMs);
        approvalWaiters.set(requestId, (out) => {
            clearTimeout(timer);
            approvalWaiters.delete(requestId);
            resolve(out);
        });
        void chrome.storage.session.set({
            [`confirm:${requestId}`]: {
                title: params.title,
                summary: params.summary,
                risk: params.risk,
                suggestedAction: params.suggestedAction
            }
        });
        void chrome.windows.create({
            url: chrome.runtime.getURL(`approval.html?rid=${encodeURIComponent(requestId)}`),
            type: 'popup',
            width: 520,
            height: 560,
            focused: true
        });
    });
}

chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
    if (msg?.type === 'approval-done') {
        const cb = approvalWaiters.get(msg.rid);
        if (cb) {
            if (msg.decision === 'approved') {
                cb({
                    decision: 'approved',
                    approvalToken: msg.approvalToken,
                    approvedAt: msg.approvedAt
                });
            } else {
                cb({ decision: 'denied', reason: msg.reason || 'user_rejected' });
            }
        }
        sendResponse({ ok: true });
        return;
    }
    if (msg?.type === 'connect') {
        void chrome.storage.session.remove('autoConnectOff');
        void chrome.storage.local.remove('autoConnect');
        connectWs(msg.port, msg.token)
            .then(() => sendResponse({ ok: true }))
            .catch((e) => sendResponse({ ok: false, error: String(e) }));
        return true;
    }
    if (msg?.type === 'disconnect') {
        // A deliberate disconnect turns auto-connect off until the next manual Connect or until Chrome restarts.
        void chrome.storage.session.set({ autoConnectOff: true });
        disconnectWs();
        sendResponse({ ok: true });
        return;
    }
    if (msg?.type === 'set-label') {
        const label = String(msg.label ?? '').trim().slice(0, 60);
        chrome.storage.local
            .set({ profileLabel: label })
            .then(async () => {
                await identityReady;
                identity.label = label || `profile-${identity.instanceId.slice(0, 4)}`;
                // The label is sent when a connection opens, so reconnect to apply it.
                disconnectWs();
                setTimeout(() => void autoConnectTick(), 300);
                sendResponse({ ok: true, label: identity.label });
            })
            .catch((e) => sendResponse({ ok: false, error: String(e) }));
        return true;
    }
    if (msg?.type === 'get-ws-status') {
        void (async () => {
        sendResponse({
            label: identity.label,
            autoConnectOff: (await chrome.storage.session.get('autoConnectOff')).autoConnectOff === true,
            everConnected: (await chrome.storage.local.get('everConnected')).everConnected === true,
            lastScanAt: diag.lastTickAt,
            lastScanError: diag.lastError,
            failingSince: diag.failingSince,
            tabMode: (await getPolicyState()).mode,
            pinned: (await getPolicyState()).pinned,
            instanceId: identity.instanceId,
            connected: sockets.size > 0,
            // A helper is running but refused our token: the popup asks the user to pair (see connState in popup.js).
            // Stale after one back-off round (the refused port is tried again then), so a helper that has since gone is not blamed.
            tokenRejected: sockets.size === 0 && Date.now() - diag.tokenRejectedAt < BUSY_BACKOFF_MS + 60_000,
            ports: [...sockets.keys()].sort((x, y) => x - y),
            lastRequest
        });
        })();
        return true;
    }
    return false;
});

function disconnectWs() {
    for (const [port, sock] of sockets) {
        try {
            sock.close();
        } catch {
            /* ignore */
        }
        sockets.delete(port);
    }
}

function connectWsRaw(port, token, failTimeMs = 10000) {
    return new Promise((resolve, reject) => {
        const url = `ws://127.0.0.1:${port}`;
        const socket = new WebSocket(url);
        // "Connected" means the helper accepted our session.open (it answers session.opened), not just that the socket opened:
        // a helper that refuses the pairing token opens the socket, then closes it with code 4001.
        let sessionOpened = false;
        const failTimer = setTimeout(() => {
            if (!sessionOpened) {
                try {
                    socket.close();
                } catch {
                    /* ignore */
                }
                reject(new Error('websocket_timeout'));
            }
        }, failTimeMs);
        socket.onopen = () => {
            sockets.set(port, socket);
            diag.failingSince = null;
            void chrome.storage.local.set({ everConnected: true });
            chrome.windows.getLastFocused().then((w) => w.focused && safeSend(socket, JSON.stringify({ proto: 1, type: 'event', id: crypto.randomUUID(), payload: { kind: 'focus', windowId: w.id } }))).catch(() => undefined);
            socket.send(
                JSON.stringify({
                    proto: 1,
                    type: 'session.open',
                    id: crypto.randomUUID(),
                    payload: {
                        token: token || '',
                        extensionId: chrome.runtime.id,
                        client: 'browser_agent_ext',
                        clientVersion: chrome.runtime.getManifest().version,
                        instanceId: identity.instanceId,
                        label: identity.label
                    }
                })
            );
        };
        socket.onerror = () => {
            clearTimeout(failTimer);
            reject(new Error('websocket_error'));
        };
        socket.onclose = (ev) => {
            if (!sessionOpened) {
                clearTimeout(failTimer);
                reject(new Error(ev.code === 4001 ? 'token_rejected' : 'websocket_closed'));
            }
            if (ev.code === 4000) {
                // The server already has an extension (another Chrome profile). Leave it alone for a while instead of
                // reconnecting every few seconds.
                busyUntil.set(port, Date.now() + BUSY_BACKOFF_MS);
            }
            if (ev.code === 4001) {
                // The helper refused the pairing token (none sent, or not the current one). Trying again cannot help until
                // the user pastes the right token and presses Connect (which clears this wait); the popup says so.
                busyUntil.set(port, Date.now() + BUSY_BACKOFF_MS);
                diag.tokenRejectedAt = Date.now();
            }
            if (sockets.get(port) === socket) {
                sockets.delete(port);
                fastRetryUntil = Date.now() + 120_000;
                diag.failingSince = Date.now();
                if (ev.code !== 4000 && ev.code !== 4001) {
                    // Server restarted or went away: try again shortly (alarm is the backup if this worker sleeps).
                    setTimeout(() => void autoConnectTick(), 3000);
                }
            }
        };
        socket.onmessage = (ev) => {
            if (!sessionOpened) {
                try {
                    if (JSON.parse(ev.data).type === 'session.opened') {
                        sessionOpened = true;
                        clearTimeout(failTimer);
                        resolve(port);
                    }
                } catch {
                    /* not JSON: handleServerJson ignores it too */
                }
            }
            void handleServerJson(ev.data, socket, port);
        };
    });
}

/**
 * Ports to look at. Chrome writes one entry on the extension's Errors page for every WebSocket attempt that is refused,
 * so this is built to attempt as little as possible:
 *   - the standard slots the installer and the command line use (Cursor 18791, Claude Desktop 18792, command line 18795),
 *   - ports that worked before, and the port the user typed in the popup,
 *   - a wider range (18791 to 18800) ONLY when the user presses Connect.
 * A port that refuses is not retried right away: the wait doubles each time (10 s, 20 s, 40 s ... up to 5 min), and a
 * longer base wait applies while something is already connected. Repeated refusals of the same port show up as one
 * entry with a count, so a stopped helper costs a handful of lines, not a wall of them.
 */
const STANDARD_PORTS = [18791, 18792, 18795];
const WIDE_SCAN_END = 18800;
const BACKOFF_BASE_MS = 10_000;
const BACKOFF_BASE_WHEN_CONNECTED_MS = 60_000;
const BACKOFF_MAX_MS = 5 * 60_000;
/** port -> { n: failed attempts in a row, next: earliest time to try again } */
const portBackoff = new Map();

function candidatePorts(startPort, known, wide) {
    const set = new Set([...STANDARD_PORTS, ...known]);
    if (Number.isFinite(startPort)) {
        set.add(startPort);
    }
    if (wide) {
        for (let p = DEFAULT_WS_PORT; p <= WIDE_SCAN_END; p++) {
            set.add(p);
        }
    }
    return [...set].filter((p) => p > 0 && p < 65536);
}

/**
 * Connect to every live bridge among the candidate ports, skipping ports we already hold and ports that are waiting out a
 * back-off. Resolves to the sorted list of connected ports; throws if none are connected.
 */
async function connectAll(startPort, token, opts = {}) {
    const { knownPorts = [] } = await chrome.storage.local.get('knownPorts');
    const manual = opts.full === true;
    if (manual) {
        portBackoff.clear();
    }
    const now = Date.now();
    // opts.only: just these ports (helpers another helper told us about), not the usual candidates.
    const todo = (opts.only ?? candidatePorts(startPort, knownPorts, manual)).filter(
        (p) => !sockets.has(p) && (busyUntil.get(p) ?? 0) < now && (portBackoff.get(p)?.next ?? 0) <= now
    );
    const results = await Promise.allSettled(todo.map((p) => connectWsRaw(p, token, 2500)));
    const base = sockets.size > 0 ? BACKOFF_BASE_WHEN_CONNECTED_MS : BACKOFF_BASE_MS;
    todo.forEach((p, i) => {
        if (results[i].status === 'fulfilled') {
            portBackoff.delete(p);
        } else {
            const n = (portBackoff.get(p)?.n ?? 0) + 1;
            portBackoff.set(p, { n, next: Date.now() + Math.min(BACKOFF_MAX_MS, base * 2 ** (n - 1)) });
        }
    });
    if (sockets.size === 0) {
        throw new Error('websocket_error');
    }
    const ports = [...sockets.keys()].sort((x, y) => x - y);
    await chrome.storage.local.set({ wsPort: ports[0], knownPorts: [...new Set([...knownPorts, ...ports])].slice(-8) });
    return ports;
}

let connectingAnnounced = false;

/**
 * A helper tells us, in session.opened and in every ping, where the other helpers on this computer are. Connect to exactly
 * those: no scanning, so no refused attempts for Chrome to log as errors. Only the latest list is used, so a helper that
 * has gone stops being announced within about 25 seconds and is not tried again.
 */
function adoptPeers(list) {
    if (!Array.isArray(list)) {
        return;
    }
    const ports = list.filter((p) => Number.isInteger(p) && p >= PEER_PORT_MIN && p <= PEER_PORT_MAX);
    const now = Date.now();
    const wanted = ports.filter(
        (p) => !sockets.has(p) && (busyUntil.get(p) ?? 0) < now && (portBackoff.get(p)?.next ?? 0) <= now
    );
    if (wanted.length > 0) {
        void connectAnnounced(wanted);
    }
}

async function connectAnnounced(ports) {
    if (connectingAnnounced) {
        return;
    }
    // A deliberate Disconnect stays respected.
    if ((await chrome.storage.session.get('autoConnectOff')).autoConnectOff === true) {
        return;
    }
    connectingAnnounced = true;
    try {
        await identityReady;
        const o = await chrome.storage.local.get(['wsPort', 'sessionToken']);
        await connectAll(Number(o.wsPort) || DEFAULT_WS_PORT, o.sessionToken || '', { only: ports });
    } catch {
        /* a port that did not answer is retried by the usual back-off */
    } finally {
        connectingAnnounced = false;
    }
}

async function connectWs(port, token) {
    await identityReady;
    busyUntil.clear(); // a manual Connect retries everything
    return connectAll(port, token, { full: true });
}

async function handleServerJson(raw, socket, port) {
    const msg = JSON.parse(raw);
    if (msg.type === 'session.opened') {
        diag.tokenRejectedAt = 0;
        const bp = msg.payload?.bridgePort;
        if (typeof bp === 'number' && bp > 0) {
            void chrome.storage.local.set({ serverBridgePort: bp });
        }
        console.info('[browser-automation] session opened', msg.payload?.sessionId, 'port', bp);
        adoptPeers(msg.payload?.peers);
        return;
    }
    if (msg.type === 'ping' && msg.id) {
        safeSend(socket, JSON.stringify({ proto: 1, type: 'pong', id: msg.id, payload: {} }));
        adoptPeers(msg.payload?.peers);
        return;
    }
    if (msg.type === 'request' && msg.id && msg.payload) {
        const requestId = msg.id;
        const { method, params } = msg.payload;
        lastRequest = { port, method: String(method), at: Date.now() };
        try {
            const result = await dispatchRequest(method, params ?? {}, requestId);
            safeSend(
                socket,
                JSON.stringify({
                    proto: 1,
                    type: 'response',
                    id: requestId,
                    payload: { ok: true, result }
                })
            );
        } catch (e) {
            const code = e.code || 'internal';
            safeSend(
                socket,
                JSON.stringify({
                    proto: 1,
                    type: 'response',
                    id: requestId,
                    payload: {
                        ok: false,
                        error: {
                            code,
                            message: e instanceof Error ? e.message : String(e)
                        }
                    }
                })
            );
        }
        return;
    }
}

// ---- just-in-time DevTools grant --------------------------------------------------------------
// When a call needs the debugger (dark-mode emulation, full-page or clipped screenshots, engine:'cdp') and the optional
// permission is not granted yet, open a small window with one Allow button: the click is the user gesture Chrome needs.
// Chrome remembers the grant, so this happens once. The debugger is attached only for the call (see cdp.js withCdp).

let grantWaiters = [];
let grantWindowId = null;
let grantTimer = null;

function finishGrant(ok) {
    const waiters = grantWaiters;
    grantWaiters = [];
    clearTimeout(grantTimer);
    for (const r of waiters) {
        r(ok);
    }
    if (grantWindowId != null) {
        const id = grantWindowId;
        grantWindowId = null;
        chrome.windows.remove(id).catch(() => undefined);
    }
}

async function requestDevtoolsGrant() {
    if (await cdp.enabled()) {
        return true;
    }
    const { autoDevtools } = await chrome.storage.local.get('autoDevtools');
    if (autoDevtools === false) {
        return false;
    }
    return new Promise((resolve) => {
        grantWaiters.push(resolve);
        if (grantWaiters.length === 1) {
            chrome.windows
                .create({
                    url: chrome.runtime.getURL('devtools-grant.html'),
                    type: 'popup',
                    width: 600,
                    height: 420,
                    focused: true
                })
                .then((w) => {
                    grantWindowId = w.id ?? null;
                })
                .catch(() => finishGrant(false));
            grantTimer = setTimeout(() => finishGrant(false), 50000);
        }
    });
}
cdp.setGrantRequester(requestDevtoolsGrant);

chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'devtools-grant-result') {
        finishGrant(msg.granted === true);
    }
    return false;
});
chrome.windows.onRemoved.addListener((id) => {
    if (id === grantWindowId) {
        grantWindowId = null;
        finishGrant(false);
    }
});

// ---- focus: tell every server when a window of this profile gets focus ----------------------------
// A server uses it to send commands that name no profile to the profile the user used last.
function announceFocus(windowId) {
    if (windowId === chrome.windows.WINDOW_ID_NONE) {
        return;
    }
    const frame = JSON.stringify({ proto: 1, type: 'event', id: crypto.randomUUID(), payload: { kind: 'focus', windowId } });
    for (const sock of sockets.values()) {
        safeSend(sock, frame);
    }
}
chrome.windows.onFocusChanged.addListener(announceFocus);

// ---- auto connect -----------------------------------------------------------------------------
// Find the local bridge without the popup: try the last-used port (then the default), scanning upward
// through WS_PORT_FALLBACK_ATTEMPTS ports. Runs when Chrome starts, when this worker wakes, after a drop,
// and every 30 s while disconnected. Turned off by a manual Disconnect.

let autoConnecting = false;
/** Shown in the popup so a missing connection can be explained. */
const diag = { lastTickAt: 0, lastError: null, failingSince: null, tokenRejectedAt: 0 };
let fastRetryUntil = Date.now() + 120_000;
let lastScanAt = 0;
/** While at least one server is connected, only look for more every 5 minutes (each refused port is logged by Chrome). */
const RESCAN_WHEN_CONNECTED_MS = 60 * 1000;

async function autoConnectTick() {
    await identityReady;
    if (autoConnecting) {
        return;
    }
    if (sockets.size > 0 && Date.now() - lastScanAt < RESCAN_WHEN_CONNECTED_MS) {
        return;
    }
    const o = await chrome.storage.local.get(['wsPort', 'sessionToken']);
    if ((await chrome.storage.session.get('autoConnectOff')).autoConnectOff === true) {
        return;
    }
    autoConnecting = true;
    lastScanAt = Date.now();
    diag.lastTickAt = Date.now();
    try {
        const before = sockets.size;
        await connectAll(Number(o.wsPort) || DEFAULT_WS_PORT, o.sessionToken || '');
        if (sockets.size !== before) {
            console.info('[browser-automation] connected to ports', [...sockets.keys()]);
        }
        diag.lastError = null;
        if (sockets.size > 0) {
            diag.failingSince = null;
        } else if (diag.failingSince == null) {
            diag.failingSince = Date.now();
        }
    } catch (e) {
        /* no server yet: the alarm tries again */
        diag.lastError = String(e?.message ?? e);
        if (diag.failingSince == null) {
            diag.failingSince = Date.now();
        }
    } finally {
        autoConnecting = false;
        // While nothing is connected, look again every 10 s for the first two minutes (the 30 s alarm is the backup).
        if (sockets.size === 0 && Date.now() < fastRetryUntil) {
            setTimeout(() => void autoConnectTick(), 10_000);
        }
    }
}

try {
    chrome.alarms.create('ba-reconnect', { periodInMinutes: 0.5 });
    chrome.alarms.onAlarm.addListener((a) => {
        if (a.name === 'ba-reconnect') {
            void autoConnectTick();
        }
    });
} catch (e) {
    console.warn('[browser-automation] alarms unavailable', e);
}
chrome.runtime.onStartup.addListener(() => void autoConnectTick());
void autoConnectTick();
