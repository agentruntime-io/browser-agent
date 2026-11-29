// SPDX-License-Identifier: Apache-2.0
import { ProtocolError } from './protocol.js';
import type { AutomationBackend } from './automationBackend.js';
import {
    managedGetPageStructure,
    managedGetPageText,
    managedGetSelectedText
} from './managedDom.js';
import type { Browser, BrowserContext, Frame, Locator, Page } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type ConsoleEntry = { t: number; level: string; msg: string };
type NetworkEntry = { url: string; statusCode: number; method: string; ts: number; type: string };
type DownloadEntry = {
    id: number;
    suggestedFilename: string;
    url: string;
    state: 'completed' | 'failed' | 'in_progress';
    path?: string;
    sizeBytes?: number;
    error?: string;
};

const RING_CONSOLE = 200;
const RING_NETWORK = 300;

export type ManagedOptions = {
    headless?: boolean;
    /** Persistent profile dir (cookies/logins survive restarts). Env: BROWSER_AGENT_USER_DATA_DIR */
    userDataDir?: string;
    /** Use an installed browser instead of bundled Chromium, e.g. "chrome" | "msedge". Env: BROWSER_AGENT_CHANNEL */
    channel?: string;
    viewport?: { width: number; height: number };
    /** Where downloads are saved. Env: BROWSER_AGENT_DOWNLOAD_DIR (default ~/.ar_browser/downloads) */
    downloadDir?: string;
    /** Abort these resource types for speed, e.g. "image,media,font". Env: BROWSER_AGENT_BLOCK_RESOURCES */
    blockResources?: string[];
};

function viewportFromEnv(): { width: number; height: number } {
    const m = /^(\d{3,5})x(\d{3,5})$/.exec(process.env['BROWSER_AGENT_VIEWPORT'] ?? '');
    return m ? { width: Number(m[1]), height: Number(m[2]) } : { width: 1280, height: 720 };
}

export class ManagedBrowserBridge implements AutomationBackend {
    readonly mode = 'managed' as const;
    private browser: Browser | null = null;
    private context: BrowserContext | null = null;
    private tabs = new Map<number, Page>();
    private tabIds = new WeakMap<Page, number>();
    private nextTabId = 1;
    private activeTabId = 0;
    private consoleBuf: ConsoleEntry[] = [];
    private networkBuf: NetworkEntry[] = [];
    private opts: Required<Pick<ManagedOptions, 'headless' | 'viewport' | 'downloadDir'>> & ManagedOptions;
    private started = false;
    private frameRegistry = new Map<string, Frame>();
    private downloads: DownloadEntry[] = [];
    private downloadSeq = 0;
    private pendingDownloads = new Set<Promise<void>>();

    constructor(options?: ManagedOptions) {
        const block = (options?.blockResources ?? (process.env['BROWSER_AGENT_BLOCK_RESOURCES'] ?? '').split(','))
            .map((s) => s.trim())
            .filter(Boolean);
        this.opts = {
            headless: options?.headless ?? true,
            userDataDir: options?.userDataDir ?? process.env['BROWSER_AGENT_USER_DATA_DIR'] ?? undefined,
            channel: options?.channel ?? process.env['BROWSER_AGENT_CHANNEL'] ?? undefined,
            viewport: options?.viewport ?? viewportFromEnv(),
            downloadDir:
                options?.downloadDir ??
                process.env['BROWSER_AGENT_DOWNLOAD_DIR'] ??
                path.join(os.homedir(), '.ar_browser', 'downloads'),
            blockResources: block
        };
    }

    /** Headed windows use the real window size (needed for accurate screen-coordinate mapping). */
    private get realWindow(): boolean {
        return !this.opts.headless;
    }

    private async viewportOf(page: Page): Promise<{ width: number; height: number }> {
        const vp = page.viewportSize();
        if (vp) return vp;
        return page.evaluate(() => ({ width: globalThis.innerWidth, height: globalThis.innerHeight }));
    }

    isReady(): boolean {
        const p = this.tabs.get(this.activeTabId);
        return !!p && !p.isClosed();
    }

    async start(): Promise<void> {
        if (this.started) return;
        let chromium: typeof import('playwright-core').chromium;
        try {
            chromium = (await import('playwright-core')).chromium;
        } catch {
            throw new Error(
                'Managed browser requires playwright-core. Run: npm install playwright-core && npx playwright install chromium'
            );
        }
        const { width: vw, height: vh } = this.opts.viewport;
        const launchOpts = {
            headless: this.opts.headless,
            // Playwright's default headless is the stripped "headless shell" (no extensions, no browser UI).
            // channel "chromium" selects the new headless mode, which runs the full browser.
            channel: this.opts.channel ?? (this.opts.headless ? 'chromium' : undefined),
            args: [...(this.realWindow ? [`--window-size=${vw},${vh + 120}`] : [])],
            acceptDownloads: true as const
        };
        // Headed: real window size (viewport:null) so window.screenX/outerHeight map to true screen coordinates.
        const viewport = this.realWindow ? null : this.opts.viewport;
        try {
            if (this.opts.userDataDir) {
                this.context = await chromium.launchPersistentContext(this.opts.userDataDir, {
                    ...launchOpts,
                    viewport
                });
                this.browser = this.context.browser();
            } else {
                this.browser = await chromium.launch({
                    headless: launchOpts.headless,
                    channel: launchOpts.channel,
                    args: launchOpts.args
                });
                this.context = await this.browser.newContext({ viewport, acceptDownloads: true });
            }
        } catch (e) {
            const msg = String(e);
            if (/executable doesn't exist|playwright install/i.test(msg)) {
                throw new Error(
                    `Chromium not installed for Playwright. Run: npx playwright-core install chromium ` +
                        `(or set BROWSER_AGENT_CHANNEL=chrome to use installed Chrome). Original: ${msg.split('\n')[0]}`
                );
            }
            throw e;
        }
        fs.mkdirSync(this.opts.downloadDir, { recursive: true });
        const blocked = new Set(this.opts.blockResources ?? []);
        if (blocked.size > 0) {
            await this.context.route('**/*', (route) =>
                blocked.has(route.request().resourceType()) ? route.abort() : route.continue()
            );
        }
        this.context.on('page', (p) => this.registerPage(p, false));
        for (const p of this.context.pages()) this.registerPage(p, true);
        if (this.tabs.size === 0) {
            await this.context.newPage();
        }
        this.started = true;
        console.error(
            `[browser-automation] Managed Chromium (${this.opts.headless ? 'headless' : 'headed'}` +
                `${this.opts.channel ? `, channel=${this.opts.channel}` : ''}` +
                `${this.opts.userDataDir ? `, profile=${this.opts.userDataDir}` : ''}) — no Chrome extension required`
        );
    }

    async stop(): Promise<void> {
        await this.context?.close().catch(() => undefined);
        await this.browser?.close().catch(() => undefined);
        this.tabs.clear();
        this.context = null;
        this.browser = null;
        this.activeTabId = 0;
        this.started = false;
    }

    // ---- tab registry -------------------------------------------------------------------------

    private registerPage(page: Page, makeActive: boolean): number {
        const existing = this.tabIds.get(page);
        if (existing) return existing;
        const id = this.nextTabId++;
        this.tabIds.set(page, id);
        this.tabs.set(id, page);
        if (makeActive || this.activeTabId === 0) this.activeTabId = id;

        page.on('close', () => {
            this.tabs.delete(id);
            if (this.activeTabId === id) {
                const remaining = [...this.tabs.keys()];
                this.activeTabId = remaining.length ? remaining[remaining.length - 1]! : 0;
            }
        });
        // Popups (target=_blank, window.open) become the active tab so the agent follows the click.
        page.on('popup', (popup) => {
            const pid = this.registerPage(popup, true);
            this.activeTabId = pid;
        });
        page.on('console', (m) => this.pushConsole(m.type(), m.text()));
        page.on('pageerror', (e) => this.pushConsole('error', `Uncaught: ${e.message}`));
        page.on('response', (r) => {
            const req = r.request();
            this.networkBuf.push({
                url: r.url().slice(0, 300),
                statusCode: r.status(),
                method: req.method(),
                ts: Date.now(),
                type: req.resourceType()
            });
            if (this.networkBuf.length > RING_NETWORK) this.networkBuf.shift();
        });
        page.on('download', (dl) => {
            const entry: DownloadEntry = {
                id: ++this.downloadSeq,
                suggestedFilename: dl.suggestedFilename(),
                url: dl.url().slice(0, 500),
                state: 'in_progress'
            };
            this.downloads.push(entry);
            if (this.downloads.length > 50) this.downloads.shift();
            const target = path.join(this.opts.downloadDir, `${entry.id}-${entry.suggestedFilename.replace(/[\\/:*?"<>|]/g, '_')}`);
            const job = dl
                .saveAs(target)
                .then(() => {
                    entry.path = target;
                    entry.sizeBytes = fs.statSync(target).size;
                    entry.state = 'completed';
                })
                .catch((e: unknown) => {
                    entry.state = 'failed';
                    entry.error = String(e).split('\n')[0];
                })
                .finally(() => {
                    this.pendingDownloads.delete(job);
                });
            this.pendingDownloads.add(job);
        });
        // Unhandled alert/confirm/prompt dialogs freeze the page forever; accept and log them.
        page.on('dialog', (d) => {
            this.pushConsole('dialog', `${d.type()}: ${d.message()}`);
            d.accept().catch(() => undefined);
        });
        return id;
    }

    private pushConsole(level: string, msg: string): void {
        this.consoleBuf.push({ t: Date.now(), level, msg: msg.slice(0, 500) });
        if (this.consoleBuf.length > RING_CONSOLE) this.consoleBuf.shift();
    }

    private pageFor(params: Record<string, unknown>): { page: Page; tabId: number } {
        const wanted = typeof params['tabId'] === 'number' ? (params['tabId'] as number) : this.activeTabId;
        const page = this.tabs.get(wanted);
        if (!page || page.isClosed()) {
            if (typeof params['tabId'] === 'number') {
                throw new ProtocolError(`No tab with id ${wanted}`, 'stale_target_tab');
            }
            throw new ProtocolError('Managed browser not started', 'not_connected');
        }
        return { page, tabId: wanted };
    }

    /**
     * Make sure the headed window is really on top of the desktop before handing screen coordinates to an
     * OS-level click. Page.bringToFront only changes the active tab; on Windows another app can still cover
     * the window (foreground-lock). A minimize→restore through the browser's own window API reliably
     * re-activates it without moving or resizing it.
     */
    private async raiseOsWindow(page: Page): Promise<void> {
        await page.bringToFront().catch(() => undefined);
        // Note: document.hasFocus() is useless here — Playwright emulates focus, so it is always true.
        const cdp = await page.context().newCDPSession(page).catch(() => undefined);
        if (!cdp) return;
        try {
            const { windowId } = (await cdp.send('Browser.getWindowForTarget')) as { windowId: number };
            await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
            await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
            await page.bringToFront().catch(() => undefined);
            await page.waitForTimeout(250);
        } catch {
            /* best effort */
        } finally {
            await cdp.detach().catch(() => undefined);
        }
    }

    private async settle(page: Page): Promise<void> {
        await page.waitForTimeout(100).catch(() => undefined);
        await page.waitForLoadState('domcontentloaded', { timeout: 3000 }).catch(() => undefined);
    }

    private ref(page: Page, params: Record<string, unknown>): { ref: string; loc: Locator } {
        const ref = String(params['ref'] ?? '').replace(/^@/, '');
        if (!ref) throw new ProtocolError('ref required', 'invalid_params');
        const sel = `[data-ar-ref="${ref.replace(/"/g, '')}"]`;
        // Frame refs look like "f2.e5" — resolved against the frame recorded at the last snapshot.
        const fm = /^(f\d+)\./.exec(ref);
        if (fm) {
            const frame = this.frameRegistry.get(fm[1]!);
            if (!frame || frame.isDetached()) {
                throw new ProtocolError(
                    `Frame for ref ${ref} is gone — take a new browser_snapshot`,
                    'stale_ref'
                );
            }
            return { ref, loc: frame.locator(sel) };
        }
        return { ref, loc: page.locator(sel) };
    }

    private async requireRef(page: Page, params: Record<string, unknown>) {
        const { ref, loc } = this.ref(page, params);
        if ((await loc.count()) === 0) {
            throw new ProtocolError(
                `Ref ${ref} not in current snapshot (page changed or never snapshotted)`,
                'stale_ref'
            );
        }
        return { ref, loc: loc.first() };
    }

    // ---- request dispatch -----------------------------------------------------------------------

    async sendRequest(
        method: string,
        params: Record<string, unknown>,
        _meta?: { mcpTool?: string; deadlineMs?: number },
        deadlineMs = 60_000
    ): Promise<unknown> {
        const deadline = Math.min(Math.max(deadlineMs, 1000), 120_000);

        // Tab-management methods that don't need an existing page.
        if (method === 'tab_open') {
            if (!this.context) throw new ProtocolError('Managed browser not started', 'not_connected');
            const prev = this.activeTabId;
            const page = await this.context.newPage();
            const id = this.registerPage(page, false);
            const url = typeof params['url'] === 'string' ? (params['url'] as string) : '';
            if (url) {
                if (!/^https?:\/\//i.test(url)) {
                    throw new ProtocolError('tab_open requires an http(s) URL', 'invalid_params');
                }
                await page.goto(url, { timeout: deadline, waitUntil: 'domcontentloaded' });
            }
            // Matches extension semantics: opening a tab does not change the target tab unless active:true.
            this.activeTabId = params['active'] === true ? id : (this.tabs.has(prev) ? prev : id);
            return { tabId: id, url: page.url(), title: await page.title() };
        }
        if (method === 'get_tabs') {
            const tabs = [];
            for (const [id, p] of this.tabs) {
                if (p.isClosed()) continue;
                tabs.push({ tabId: id, title: await p.title().catch(() => ''), url: p.url(), active: id === this.activeTabId });
            }
            return { tabs };
        }
        if (method === 'console_recent') {
            const max = typeof params['maxEntries'] === 'number' ? (params['maxEntries'] as number) : 50;
            const entries = this.consoleBuf.slice(-max);
            if (params['clear'] === true) this.consoleBuf = [];
            return { entries };
        }
        if (method === 'get_network_log') {
            const max = typeof params['maxEntries'] === 'number' ? (params['maxEntries'] as number) : 50;
            return { entries: this.networkBuf.slice(-max) };
        }

        if (method === 'get_downloads') {
            const waitMs = Math.min(typeof params['waitMs'] === 'number' ? (params['waitMs'] as number) : 0, 30_000);
            if (waitMs > 0 && this.pendingDownloads.size > 0) {
                await Promise.race([
                    Promise.allSettled([...this.pendingDownloads]),
                    new Promise((r) => setTimeout(r, waitMs))
                ]);
            }
            return { downloads: this.downloads.slice(-20), downloadDir: this.opts.downloadDir };
        }

        const { page, tabId } = this.pageFor(params);

        switch (method) {
            case 'get_ref_screen_rect': {
                if (!this.realWindow) {
                    throw new ProtocolError(
                        'get_element_screen_rect needs a visible window. Start the managed driver headed ' +
                            '(BROWSER_AGENT_HEADED=1) or use the extension driver.',
                        'unsupported'
                    );
                }
                const { ref, loc } = await this.requireRef(page, params);
                await loc.scrollIntoViewIfNeeded({ timeout: deadline });
                await this.raiseOsWindow(page);
                await page.waitForTimeout(120); // let smooth-scroll finish
                // Playwright boundingBox is relative to the main-frame viewport, including nested iframe offsets.
                const box = await loc.boundingBox();
                if (!box) throw new ProtocolError('Element has no bounding box', 'invalid_params');
                const w = await page.evaluate(() => ({
                    sx: globalThis.screenX,
                    sy: globalThis.screenY,
                    ow: globalThis.outerWidth,
                    oh: globalThis.outerHeight,
                    iw: globalThis.innerWidth,
                    ih: globalThis.innerHeight,
                    dpr: globalThis.devicePixelRatio || 1
                }));
                // Same model as the extension driver: toolbar height on top, symmetric side borders.
                const insetTop = Math.max(0, w.oh - w.ih);
                const insetLeft = Math.max(0, (w.ow - w.iw) / 2);
                const screenX = w.sx + insetLeft + box.x;
                const screenY = w.sy + insetTop + box.y;
                return {
                    screenX,
                    screenY,
                    width: box.width,
                    height: box.height,
                    centerX: screenX + box.width / 2,
                    centerY: screenY + box.height / 2,
                    viewport: { x: box.x, y: box.y, w: box.width, h: box.height },
                    window: { left: w.sx, top: w.sy, width: w.ow, height: w.oh },
                    chromeInsets: { left: insetLeft, top: insetTop, dpr: w.dpr },
                    mapping: 'managed-headed',
                    ref
                };
            }
            case 'get_current_tab':
                return {
                    tabId,
                    title: await page.title().catch(() => ''),
                    url: page.url(),
                    active: tabId === this.activeTabId,
                    connected: true,
                    managed: true
                };
            case 'tab_close':
                await page.close();
                return { closed: true, tabId };
            case 'tab_activate':
                this.activeTabId = tabId;
                await page.bringToFront();
                return { activated: true, tabId };
            case 'navigate': {
                const url = String(params['url'] ?? '');
                if (!/^https?:\/\//i.test(url)) {
                    throw new ProtocolError('Managed navigate requires http(s) URL', 'invalid_params');
                }
                const wu = params['waitUntil'];
                const waitUntil = wu === 'commit' || wu === 'load' ? wu : 'domcontentloaded';
                try {
                    try {
                        await page.goto(url, { timeout: deadline, waitUntil });
                    } catch (first) {
                        // "Interrupted by another navigation": a redirect/re-navigation superseded ours (also happens
                        // right after a failed load left chrome-error://). Let the winner settle, then verify.
                        if (!/interrupted by another navigation/i.test(String(first))) throw first;
                        await page.waitForTimeout(400);
                        await page.goto(url, { timeout: deadline, waitUntil });
                    }
                } catch (e) {
                    const msg = String(e).split('\n')[0] ?? String(e);
                    // Downloads / aborted-by-redirect navigations still leave a usable page.
                    if (!/ERR_ABORTED/.test(msg)) {
                        // Let Chromium's error page commit so the *next* navigate isn't interrupted by it.
                        await page.waitForTimeout(300).catch(() => undefined);
                        throw new ProtocolError(
                            /ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|ERR_CERT|Timeout/i.test(msg)
                                ? `Navigation failed: ${msg}`
                                : msg,
                            /Timeout/i.test(msg) ? 'timeout' : 'navigation_failed'
                        );
                    }
                }
                return { navigated: true, tabId, url: page.url() };
            }
            case 'get_page_text': {
                const maxChars = typeof params['maxChars'] === 'number' ? (params['maxChars'] as number) : 50_000;
                return managedGetPageText(page, maxChars, params['includeFrames'] !== false);
            }
            case 'get_page_structure': {
                const maxNodes = typeof params['maxNodes'] === 'number' ? (params['maxNodes'] as number) : 500;
                return managedGetPageStructure(
                    page,
                    maxNodes,
                    params['viewportOnly'] !== false,
                    params['includeRects'] !== false,
                    params['includeFrames'] !== false,
                    this.frameRegistry
                );
            }
            case 'get_selected_text':
                return managedGetSelectedText(page);
            case 'click_element': {
                const { ref, loc } = await this.requireRef(page, params);
                const button = (['left', 'middle', 'right'] as const).find((b) => b === params['button']) ?? 'left';
                await loc.scrollIntoViewIfNeeded({ timeout: deadline });
                await loc.click({ timeout: deadline, button });
                await this.settle(page);
                return { clicked: true, ref, managed: true };
            }
            case 'hover': {
                const { ref, loc } = await this.requireRef(page, params);
                await loc.hover({ timeout: deadline });
                return { hovered: true, ref };
            }
            case 'fill_input': {
                const { ref, loc } = await this.requireRef(page, params);
                const value = String(params['value'] ?? '');
                if (params['clearFirst'] === false) {
                    await loc.pressSequentially(value, { timeout: deadline });
                } else {
                    await loc.fill(value, { timeout: deadline });
                }
                return { filled: true, ref, valueLength: value.length, managed: true };
            }
            case 'select_option': {
                const { ref, loc } = await this.requireRef(page, params);
                const by = String(params['by'] ?? 'value');
                const v = params['value'];
                const sel =
                    by === 'label' ? { label: String(v) } : by === 'index' ? { index: Number(v) } : { value: String(v) };
                const chosen = await loc.selectOption(sel, { timeout: deadline });
                return { selected: chosen.length > 0, ref, value: chosen[0] };
            }
            case 'set_file_input': {
                const { ref, loc } = await this.requireRef(page, params);
                const buffer = Buffer.from(String(params['dataBase64'] ?? ''), 'base64');
                const name = String(params['fileName'] ?? 'upload.bin');
                await loc.setInputFiles(
                    { name, mimeType: String(params['mimeType'] ?? 'application/octet-stream'), buffer },
                    { timeout: deadline }
                );
                return { set: true, ref, name, size: buffer.length };
            }
            case 'press_key': {
                const key = String(params['key'] ?? 'Enter');
                if (typeof params['ref'] === 'string' && params['ref']) {
                    const { loc } = await this.requireRef(page, params);
                    await loc.focus({ timeout: deadline });
                }
                const mods = [
                    params['ctrlKey'] ? 'Control' : '',
                    params['altKey'] ? 'Alt' : '',
                    params['shiftKey'] ? 'Shift' : '',
                    params['metaKey'] ? 'Meta' : ''
                ].filter(Boolean);
                await page.keyboard.press([...mods, key].join('+'));
                await this.settle(page);
                return { sent: true, key, ref: typeof params['ref'] === 'string' ? params['ref'] : null };
            }
            case 'scroll': {
                if (typeof params['ref'] === 'string' && params['ref']) {
                    const { ref, loc } = await this.requireRef(page, params);
                    await loc.scrollIntoViewIfNeeded({ timeout: deadline });
                    return { scrolled: true, mode: 'scroll_into_view', ref };
                }
                const dir = typeof params['direction'] === 'string' ? (params['direction'] as string) : undefined;
                const amount = typeof params['amount'] === 'number' ? (params['amount'] as number) : 0.8;
                const vp = await this.viewportOf(page);
                let dx = typeof params['deltaX'] === 'number' ? (params['deltaX'] as number) : 0;
                let dy = typeof params['deltaY'] === 'number' ? (params['deltaY'] as number) : 0;
                if (dir === 'down') dy = vp.height * amount;
                else if (dir === 'up') dy = -vp.height * amount;
                else if (dir === 'right') dx = vp.width * amount;
                else if (dir === 'left') dx = -vp.width * amount;
                await page.evaluate(([x, y]) => globalThis.scrollBy(x as number, y as number), [dx, dy]);
                return { scrolled: true, mode: dir ? 'direction' : 'delta', direction: dir };
            }
            case 'reload':
                await page.reload({ timeout: deadline, waitUntil: 'domcontentloaded' });
                return { reloaded: true, tabId, url: page.url() };
            case 'go_back': {
                const res = await page.goBack({ timeout: deadline, waitUntil: 'domcontentloaded' });
                if (!res) throw new ProtocolError('No history entry to go back to', 'invalid_params');
                return { wentBack: true, tabId, url: page.url() };
            }
            case 'wait': {
                const ms = Math.min(typeof params['ms'] === 'number' ? (params['ms'] as number) : 500, 30_000);
                if (params['until'] === 'navigation_idle') {
                    await page.waitForLoadState('networkidle', { timeout: Math.max(ms, 5000) }).catch(() => undefined);
                } else {
                    await page.waitForTimeout(ms);
                }
                return { ok: true, waitedMs: ms };
            }
            case 'wait_for': {
                const urlSub = typeof params['urlContains'] === 'string' && params['urlContains'].trim() ? params['urlContains'] : null;
                const textSub = typeof params['textContains'] === 'string' && params['textContains'].trim() ? params['textContains'] : null;
                if (!urlSub && !textSub) {
                    throw new ProtocolError('wait_for needs urlContains and/or textContains', 'invalid_params');
                }
                const timeoutMs = Math.min(Math.max(Number(params['timeoutMs']) || 30_000, 500), 120_000);
                const pollMs = Math.min(Math.max(Number(params['pollMs']) || 400, 100), 3000);
                const t0 = Date.now();
                // Without an explicit tabId, follow the active tab so a popup opened by the last click is observed.
                const pinned = typeof params['tabId'] === 'number';
                const current = (): Page => {
                    if (pinned) return page;
                    const a = this.tabs.get(this.activeTabId);
                    return a && !a.isClosed() ? a : page;
                };
                while (Date.now() - t0 < timeoutMs) {
                    const p = current();
                    if (urlSub && p.url().includes(urlSub)) {
                        return { ok: true, matched: 'url', waitedMs: Date.now() - t0, url: p.url() };
                    }
                    if (textSub) {
                        const found = await p
                            .evaluate((t) => (document.body?.innerText ?? '').includes(t), textSub)
                            .catch(() => false); // mid-navigation
                        if (found) return { ok: true, matched: 'text', waitedMs: Date.now() - t0, url: p.url() };
                    }
                    await p.waitForTimeout(pollMs).catch(() => undefined);
                }
                return { ok: false, matched: 'timeout', waitedMs: Date.now() - t0, url: current().url() };
            }
            case 'screenshot_visible': {
                const jpeg = params['format'] !== 'png';
                const quality = typeof params['quality'] === 'number' ? (params['quality'] as number) : 80;
                const buf = await page.screenshot({
                    type: jpeg ? 'jpeg' : 'png',
                    ...(jpeg ? { quality } : {}),
                    fullPage: false,
                    timeout: deadline
                });
                return {
                    mimeType: jpeg ? 'image/jpeg' : 'image/png',
                    dataBase64: buf.toString('base64'),
                    width: (await this.viewportOf(page)).width,
                    height: (await this.viewportOf(page)).height
                };
            }
            case 'screenshot_element': {
                const { loc } = await this.requireRef(page, params);
                await loc.scrollIntoViewIfNeeded({ timeout: deadline });
                const settleMs = typeof params['settleMs'] === 'number' ? (params['settleMs'] as number) : 150;
                await page.waitForTimeout(settleMs);
                const box = await loc.boundingBox();
                if (!box) throw new ProtocolError('Element has no bounding box', 'invalid_params');
                const vp = await this.viewportOf(page);
                const x = Math.max(0, box.x);
                const y = Math.max(0, box.y);
                const w = Math.min(box.width, vp.width - x);
                const h = Math.min(box.height, vp.height - y);
                const buf = await page.screenshot({ type: 'png', fullPage: false, timeout: deadline });
                return {
                    mimeType: 'image/png',
                    dataBase64: buf.toString('base64'),
                    cropCssRect: { x, y, w, h, dpr: 1 }
                };
            }
            case 'evaluate_expression': {
                const expression = String(params['expression'] ?? '');
                try {
                    const value = await page.evaluate((src) => {
                        // Indirect eval => global scope, like the extension's MAIN-world eval.
                        const r = (0, eval)(src);
                        return r === undefined ? 'undefined' : typeof r === 'string' ? r : JSON.stringify(r);
                    }, expression);
                    return { ok: true, result: String(value).slice(0, 20_000) };
                } catch (e) {
                    return { ok: false, error: String(e).split('\n')[0] };
                }
            }
            default:
                throw new ProtocolError(
                    `Method "${method}" is not available with the managed (headless/headed Playwright) driver. ` +
                        `Use the extension driver for this tool.`,
                    'unsupported'
                );
        }
    }
}



