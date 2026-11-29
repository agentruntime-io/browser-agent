// SPDX-License-Identifier: Apache-2.0
import type { Frame, Page } from 'playwright-core';

export type ManagedNode = {
    ref: string;
    role: string;
    name: string;
    tag: string;
    inputType?: string;
    hint?: string;
    disabled: boolean;
    rect?: { x: number; y: number; w: number; h: number };
    frameUrl?: string;
};

export type ManagedStructureResult = {
    url: string;
    viewport: { width: number; height: number; scrollX: number; scrollY: number };
    truncated: boolean;
    viewportOnly: boolean;
    stats: Record<string, number>;
    emptyHint: string | null;
    hint?: string;
    captcha?: { provider: string; frameUrl?: string } | null;
    frames?: Array<{ prefix: string; url: string; nodeCount: number }>;
    nodes: ManagedNode[];
};

const CAPTCHA_FRAME_RE: Array<[RegExp, string]> = [
    [/google\.com\/recaptcha|recaptcha\.net/i, 'recaptcha'],
    [/hcaptcha\.com/i, 'hcaptcha'],
    [/challenges\.cloudflare\.com|turnstile/i, 'turnstile'],
    [/arkoselabs\.com|funcaptcha/i, 'arkose'],
    [/geetest\.com/i, 'geetest']
];

export function detectCaptchaFromUrls(urls: string[]): { provider: string; frameUrl?: string } | null {
    for (const u of urls) {
        for (const [re, provider] of CAPTCHA_FRAME_RE) {
            if (re.test(u)) return { provider, frameUrl: u.slice(0, 200) };
        }
    }
    return null;
}

function isNavigationRace(e: unknown): boolean {
    return /execution context was destroyed|navigation|target closed|frame was detached/i.test(String(e));
}

/** Retry once if a navigation tore down the execution context mid-evaluate (click -> redirect). */
async function evalWithRetry<T>(page: Page, fn: () => Promise<T>): Promise<T> {
    try {
        return await fn();
    } catch (e) {
        if (!isNavigationRace(e)) throw e;
        await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => undefined);
        return fn();
    }
}

type ScanOpts = { prefix: string; maxNodes: number; viewportOnly: boolean; includeRects: boolean };
type ScanResult = {
    url: string;
    viewport: { width: number; height: number; scrollX: number; scrollY: number };
    candidates: number;
    inViewport: number;
    nodes: ManagedNode[];
    readyState: string;
};

/**
 * Runs inside a single frame. Pierces open shadow roots. Sets data-ar-ref="<prefix>e<N>" on emitted elements
 * (Playwright CSS locators pierce open shadow DOM, so the same selector works for click/fill later).
 */
function scanFrame(opts: ScanOpts): ScanResult {
    const { prefix, maxNodes, viewportOnly, includeRects } = opts;
    const refAttr = 'data-ar-ref';
    const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

    function deepAll(root: Document | ShadowRoot | Element, out: Element[]): Element[] {
        for (const el of Array.from(root.querySelectorAll('*'))) {
            out.push(el);
            const sr = (el as Element).shadowRoot;
            if (sr) deepAll(sr, out);
        }
        return out;
    }
    const all = deepAll(document, []);
    for (const el of all) el.removeAttribute(refAttr);

    function visible(el: Element): boolean {
        const s = globalThis.getComputedStyle(el);
        if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
    }

    const INTERACTIVE_ROLES = new Set([
        'button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'tab',
        'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'slider'
    ]);

    function isInteractive(el: Element): boolean {
        const tag = el.tagName.toLowerCase();
        if (tag === 'input' && (el as HTMLInputElement).type === 'hidden') return false;
        if (['button', 'a', 'input', 'select', 'textarea', 'summary'].includes(tag)) {
            return tag !== 'a' || el.hasAttribute('href') || el.hasAttribute('onclick') || !!el.getAttribute('role');
        }
        const role = el.getAttribute('role');
        if (role && INTERACTIVE_ROLES.has(role)) return true;
        const ce = el.getAttribute('contenteditable');
        if (ce !== null && ce !== 'false') return true;
        return el.hasAttribute('onclick') || el.getAttribute('tabindex') === '0';
    }

    function labelledBy(el: Element): string {
        const ids = el.getAttribute('aria-labelledby');
        if (!ids) return '';
        const root = el.getRootNode() as Document | ShadowRoot;
        return clean(
            ids
                .split(/\s+/)
                .map((id) => root.getElementById?.(id)?.textContent ?? '')
                .join(' ')
        );
    }

    function label(el: Element): string {
        const aria = clean(el.getAttribute('aria-label')) || labelledBy(el);
        if (aria) return aria;
        const tag = el.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select') {
            const f = el as HTMLInputElement;
            const lbl = f.labels && f.labels.length ? clean(f.labels[0]?.textContent) : '';
            if (lbl) return lbl;
            const type = (f.type || '').toLowerCase();
            if (tag === 'input' && ['submit', 'button', 'reset'].includes(type) && f.value) return clean(f.value);
            return clean(f.getAttribute('placeholder')) || clean(f.getAttribute('title')) || clean(f.getAttribute('name')) || f.id || '';
        }
        const text = clean(el.textContent);
        if (text) return text;
        const img = el.querySelector('img[alt]');
        return clean(img?.getAttribute('alt')) || clean(el.getAttribute('title')) || '';
    }

    const vw = globalThis.innerWidth;
    const vh = globalThis.innerHeight;
    type Cand = { el: Element; rect: { x: number; y: number; w: number; h: number }; inView: boolean };
    const cands: Cand[] = [];
    for (const el of all) {
        if (!isInteractive(el) || !visible(el)) continue;
        const r = el.getBoundingClientRect();
        const rect = { x: r.x, y: r.y, w: r.width, h: r.height };
        const inView = rect.x + rect.w > 0 && rect.y + rect.h > 0 && rect.x < vw && rect.y < vh;
        cands.push({ el, rect, inView });
    }
    const inViewport = cands.filter((c) => c.inView).length;
    const chosen = viewportOnly ? cands.filter((c) => c.inView) : cands;

    const nodes: ManagedNode[] = [];
    let n = 0;
    for (const c of chosen) {
        n += 1;
        const ref = `${prefix}e${n}`;
        c.el.setAttribute(refAttr, ref);
        const tag = c.el.tagName.toLowerCase();
        const role = c.el.getAttribute('role') || tag;
        const disabled =
            c.el instanceof HTMLButtonElement || c.el instanceof HTMLInputElement ||
            c.el instanceof HTMLTextAreaElement || c.el instanceof HTMLSelectElement
                ? (c.el as HTMLButtonElement).disabled
                : c.el.getAttribute('aria-disabled') === 'true';
        const node: ManagedNode = { ref, role, name: label(c.el).slice(0, 300), tag, disabled };
        if (c.el instanceof HTMLInputElement) node.inputType = c.el.type || 'text';
        if (!c.inView) node.hint = 'off-viewport (scrolled into view automatically on click)';
        if (includeRects) node.rect = c.rect;
        nodes.push(node);
        if (nodes.length >= maxNodes) break;
    }
    return {
        url: location.href,
        viewport: { width: vw, height: vh, scrollX: globalThis.scrollX, scrollY: globalThis.scrollY },
        candidates: cands.length,
        inViewport,
        nodes,
        readyState: document.readyState
    };
}

export type FrameRegistry = Map<string, Frame>;

/** Visible, non-trivial child frames with their box in main-frame viewport coordinates. */
async function visibleChildFrames(
    page: Page,
    viewportOnly: boolean
): Promise<Array<{ frame: Frame; box: { x: number; y: number; width: number; height: number } }>> {
    const out: Array<{ frame: Frame; box: { x: number; y: number; width: number; height: number } }> = [];
    const vp = page.viewportSize();
    for (const frame of page.frames()) {
        if (frame === page.mainFrame() || frame.isDetached()) continue;
        try {
            const el = await frame.frameElement();
            const box = await el.boundingBox();
            await el.dispose();
            if (!box || box.width < 10 || box.height < 10) continue;
            if (viewportOnly && vp && (box.y + box.height <= 0 || box.y >= vp.height || box.x + box.width <= 0 || box.x >= vp.width)) {
                continue;
            }
            out.push({ frame, box });
        } catch {
            /* detached or cross-process timing; skip */
        }
    }
    return out;
}

export async function managedGetPageStructure(
    page: Page,
    maxNodes: number,
    viewportOnly: boolean,
    includeRects: boolean,
    includeFrames: boolean,
    registry: FrameRegistry
): Promise<ManagedStructureResult> {
    registry.clear();
    const main = await evalWithRetry(page, () =>
        page.mainFrame().evaluate(scanFrame, { prefix: '', maxNodes, viewportOnly, includeRects })
    );
    const nodes: ManagedNode[] = [...main.nodes];
    const stats = { scanned: main.candidates, inViewport: main.inViewport, skippedOffViewport: 0, emitted: main.nodes.length, frames: 0 };
    const frames: NonNullable<ManagedStructureResult['frames']> = [];
    const frameUrls: string[] = [];
    let truncated = nodes.length >= maxNodes && main.candidates > maxNodes;

    if (includeFrames) {
        const kids = await visibleChildFrames(page, viewportOnly);
        // Captcha/anti-bot widgets are detected from *all* frames, even ones with no interactive content.
        for (const f of page.frames()) if (f !== page.mainFrame()) frameUrls.push(f.url());
        let idx = 0;
        for (const { frame, box } of kids) {
            idx += 1;
            if (nodes.length >= maxNodes) {
                truncated = true;
                break;
            }
            const prefix = `f${idx}.`;
            try {
                const r = await frame.evaluate(scanFrame, {
                    prefix,
                    maxNodes: maxNodes - nodes.length,
                    viewportOnly: false, // the frame's own viewport is the iframe box; take everything inside it
                    includeRects
                });
                if (r.nodes.length === 0) continue;
                registry.set(`f${idx}`, frame);
                const ox = box.x;
                const oy = box.y;
                for (const nd of r.nodes) {
                    nd.frameUrl = r.url;
                    if (nd.rect) nd.rect = { x: nd.rect.x + ox, y: nd.rect.y + oy, w: nd.rect.w, h: nd.rect.h };
                    nodes.push(nd);
                }
                stats.scanned += r.candidates;
                stats.emitted += r.nodes.length;
                stats.frames += 1;
                frames.push({ prefix: `f${idx}`, url: r.url, nodeCount: r.nodes.length });
            } catch {
                /* frame navigated/detached mid-scan; ignore */
            }
        }
    }

    stats.skippedOffViewport = viewportOnly ? Math.max(0, main.candidates - main.inViewport) : 0;
    const captcha = detectCaptchaFromUrls(frameUrls);

    let emptyHint: string | null = null;
    let hint: string | undefined;
    if (nodes.length === 0) {
        if (viewportOnly && main.candidates > 0) {
            hint = `No controls inside the ${main.viewport.width}x${main.viewport.height} viewport; ${main.candidates} exist off-screen. Retry with viewportOnly:false or scroll.`;
        } else {
            emptyHint =
                main.readyState !== 'complete'
                    ? 'Page still loading — wait and re-snapshot.'
                    : 'No visible interactive elements (canvas-only UI, closed shadow DOM, or a blocked page). Try browser_screenshot_visible.';
        }
    }
    if (captcha) {
        hint = `${hint ? hint + ' ' : ''}Captcha detected (${captcha.provider}); it requires a human.`;
    }

    return {
        url: main.url,
        viewport: main.viewport,
        truncated,
        viewportOnly,
        stats,
        emptyHint,
        ...(hint ? { hint } : {}),
        ...(captcha ? { captcha, humanRequired: true } : {}),
        ...(frames.length ? { frames } : {}),
        nodes
    } as ManagedStructureResult;
}

/** In-page: body innerText plus text inside open shadow roots (innerText does not cross shadow boundaries). */
function textWithShadow(): { url: string; text: string } {
    const parts: string[] = [document.body?.innerText ?? ''];
    const walk = (root: Document | ShadowRoot | Element) => {
        for (const el of Array.from(root.querySelectorAll('*'))) {
            const sr = el.shadowRoot;
            if (sr) {
                const t = Array.from(sr.children)
                    .map((c) => (c as HTMLElement).innerText ?? '')
                    .filter((s) => s.trim())
                    .join('\n')
                    .trim();
                if (t) parts.push(t);
                walk(sr);
            }
        }
    };
    walk(document);
    return { url: location.href, text: parts.filter((s) => s.trim()).join('\n') };
}

export async function managedGetPageText(page: Page, maxChars: number, includeFrames = true) {
    const main = await evalWithRetry(page, () => page.mainFrame().evaluate(textWithShadow));
    let text = main.text;
    if (includeFrames) {
        for (const { frame } of await visibleChildFrames(page, false)) {
            try {
                const t = (await frame.evaluate(textWithShadow)).text.trim();
                if (t) text += `\n\n[iframe ${frame.url().slice(0, 100)}]\n${t}`;
            } catch {
                /* ignore */
            }
            if (text.length > maxChars) break;
        }
    }
    return {
        url: main.url,
        text: text.slice(0, maxChars),
        truncated: text.length > maxChars,
        sourceLength: text.length
    };
}

export async function managedGetSelectedText(page: Page) {
    return evalWithRetry(page, () =>
        page.evaluate(() => {
            const text = globalThis.getSelection()?.toString() ?? '';
            return { text, empty: text.length === 0 };
        })
    );
}
