// SPDX-License-Identifier: Apache-2.0
/**
 * AgentRuntime Browser Agent — content script (isolated world).
 * Injected programmatically; guard prevents duplicate listeners on re-inject.
 */
// @ts-nocheck

if (globalThis.__BROWSER_AGENT_CS_V5__) {
    /* already armed */
} else {
    globalThis.__BROWSER_AGENT_CS_V5__ = true;

    const SUBMIT_BUTTON_RE = /\b(submit|post|send|publish|save|continue|reply|tweet)\b/i;

    const refMap = new Map();

    function isInteractive(el) {
        if (!(el instanceof Element)) {
            return false;
        }
        const tag = el.tagName.toLowerCase();
        if (['button', 'a', 'input', 'select', 'textarea', 'summary'].includes(tag)) {
            return true;
        }
        if (tag === 'iframe') {
            const r = el.getBoundingClientRect();
            return r.width >= 40 && r.height >= 20;
        }
        const role = el.getAttribute('role');
        if (role && ['button', 'link', 'textbox', 'checkbox', 'radio', 'tab', 'menuitem', 'option'].includes(role)) {
            return true;
        }
        if (el.hasAttribute('onclick') || el.getAttribute('tabindex') === '0') {
            return true;
        }
        return false;
    }

    function isFocusable(el) {
        if (!(el instanceof Element) || !visible(el)) {
            return false;
        }
        if (el instanceof HTMLIFrameElement) {
            return true;
        }
        if (el instanceof HTMLButtonElement || el instanceof HTMLInputElement) {
            return !el.disabled;
        }
        if (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
            return !el.disabled;
        }
        const tag = el.tagName.toLowerCase();
        if (tag === 'a' && el.hasAttribute('href')) {
            return true;
        }
        const ti = el.getAttribute('tabindex');
        if (ti !== null && ti !== '-1') {
            return true;
        }
        if (isInteractive(el)) {
            return true;
        }
        return false;
    }

    /** Shadow root of el: open roots directly; closed roots too via the extension-only chrome.dom API. */
    function shadowRootOf(el) {
        try {
            return (
                (typeof chrome !== 'undefined' && chrome.dom?.openOrClosedShadowRoot?.(el)) ||
                el.shadowRoot ||
                null
            );
        } catch {
            return el.shadowRoot || null;
        }
    }

    /** All elements in document order, descending into shadow roots (document.querySelectorAll does not). */
    function deepQueryAll(root = document, out = []) {
        for (const el of root.querySelectorAll('*')) {
            out.push(el);
            const sr = shadowRootOf(el);
            if (sr) {
                deepQueryAll(sr, out);
            }
        }
        return out;
    }

    function getFocusableElements() {
        const all = deepQueryAll();
        const out = [];
        for (const el of all) {
            if (isFocusable(el)) {
                out.push(el);
            }
        }
        return out;
    }

    function focusLabel(el) {
        if (!(el instanceof Element)) {
            return '';
        }
        if (el instanceof HTMLIFrameElement) {
            const src = el.src || el.getAttribute('src') || '';
            if (/google/i.test(src) || /google/i.test(el.title || '')) {
                return 'Continue with Google';
            }
            return el.title || src.slice(0, 80) || 'iframe';
        }
        return elementLabel(el) || el.tagName.toLowerCase();
    }

    function focusAdjacent(fromEl, backward) {
        const list = getFocusableElements();
        if (!list.length) {
            return null;
        }
        let idx = list.indexOf(fromEl);
        if (idx < 0) {
            idx = backward ? list.length : -1;
        }
        const next = backward ? list[idx - 1] ?? list[list.length - 1] : list[idx + 1] ?? list[0];
        if (next && typeof next.focus === 'function') {
            next.focus({ focusVisible: true });
        }
        return next;
    }

    function visible(el) {
        if (!(el instanceof Element)) {
            return false;
        }
        const s = globalThis.getComputedStyle(el);
        if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) {
            return false;
        }
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
    }

    function rectInViewport(rect, vw, vh) {
        const margin = 2;
        const right = rect.x + rect.w;
        const bottom = rect.y + rect.h;
        if (right <= margin || bottom <= margin || rect.x >= vw - margin || rect.y >= vh - margin) {
            return false;
        }
        const visibleW = Math.min(right, vw) - Math.max(rect.x, 0);
        const visibleH = Math.min(bottom, vh) - Math.max(rect.y, 0);
        if (visibleW <= 0 || visibleH <= 0) {
            return false;
        }
        const area = rect.w * rect.h;
        if (area <= 0) {
            return false;
        }
        const visibleArea = visibleW * visibleH;
        return visibleArea / area >= 0.25;
    }

    function isLikelySkipLink(el, rect) {
        if (rect.x < -50) {
            return true;
        }
        const id = (el.id || '').toLowerCase();
        if (id.startsWith('skip') || id === 'skiptocontent') {
            return true;
        }
        const cls = typeof el.className === 'string' ? el.className : '';
        if (/skip|sr-only|visually-hidden|screenreader|a11y/i.test(cls)) {
            return true;
        }
        return false;
    }

    function emptyStructureHint(stats, bodyTextLen) {
        if (stats.emitted > 0) {
            return null;
        }
        if (stats.skippedOffViewport > 0 || stats.skippedSkipLink > 0) {
            return (
                'No in-viewport interactives in snapshot (' +
                stats.skippedOffViewport +
                ' off-viewport, ' +
                stats.skippedSkipLink +
                ' skip/hidden). Dismiss modals, browser_wait_for, or retry with viewportOnly:false.'
            );
        }
        if (bodyTextLen > 80) {
            return 'Page has text but no interactive nodes matched — page may still be loading or controls are in shadow DOM/iframes.';
        }
        return 'Empty structure — wait for load or check tab URL.';
    }

    function visibleLabelText(el) {
        try {
            const l = el.labels && el.labels[0];
            return l ? (l.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120) : '';
        } catch {
            return '';
        }
    }

    function elementLabel(el) {
        const tag = el.tagName.toLowerCase();
        if (el instanceof HTMLInputElement) {
            const t = el.type || 'text';
            const bits = [];
            if (t === 'submit' || t === 'button' || t === 'reset') {
                bits.push(el.value || el.getAttribute('value') || '');
            }
            bits.push(
                el.getAttribute('aria-label'),
                t === 'submit' || t === 'button' || t === 'reset' ? '' : visibleLabelText(el),
                el.placeholder,
                t !== 'text' && t !== 'search' ? `[${t}]` : '',
                el.name,
                el.id
            );
            return bits.filter(Boolean).join(' · ').slice(0, 220);
        }
        if (el instanceof HTMLButtonElement) {
            return (
                el.innerText?.trim() ||
                el.value ||
                el.getAttribute('aria-label') ||
                el.title ||
                ''
            ).slice(0, 220);
        }
        if (el instanceof HTMLIFrameElement) {
            const src = el.src || el.getAttribute('src') || '';
            if (/google/i.test(src) || /google/i.test(el.title || '')) {
                return 'Continue with Google';
            }
            return (
                el.getAttribute('aria-label') ||
                el.title ||
                (src ? `iframe ${new URL(src, location.href).hostname}` : 'iframe')
            ).slice(0, 220);
        }
        if (el instanceof HTMLSelectElement) {
            const opt = el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
            return (
                el.getAttribute('aria-label') ||
                visibleLabelText(el) ||
                el.name ||
                el.id ||
                (opt ? opt.text?.trim() : '') ||
                ''
            ).slice(0, 220);
        }
        if (el instanceof HTMLTextAreaElement) {
            return (
                el.getAttribute('aria-label') || visibleLabelText(el) || el.placeholder || el.name || el.id || ''
            ).slice(0, 220);
        }
        return (
            el.getAttribute('aria-label') ||
            el.title ||
            el.textContent?.trim().slice(0, 160) ||
            ''
        ).slice(0, 220);
    }

    function resolveRef(ref) {
        const key = ref != null ? String(ref).trim() : '';
        if (!key) {
            return null;
        }
        const mapped = refMap.get(key);
        if (mapped) {
            return mapped;
        }
        try {
            return document.querySelector(`[data-ar-ref="${CSS.escape(key)}"]`);
        } catch {
            return null;
        }
    }

    function fileInputLabel(el) {
        if (!(el instanceof HTMLInputElement) || el.type !== 'file') {
            return '';
        }
        const id = el.id;
        if (id) {
            const byFor = document.querySelector(`label[for="${CSS.escape(id)}"]`);
            if (byFor) {
                return elementLabel(byFor) || byFor.textContent?.trim().slice(0, 200) || 'file upload';
            }
        }
        const parentLabel = el.closest('label');
        if (parentLabel) {
            return elementLabel(parentLabel) || parentLabel.textContent?.trim().slice(0, 200) || 'file upload';
        }
        const prev = el.previousElementSibling;
        if (prev instanceof Element) {
            const t = elementLabel(prev) || prev.textContent?.trim();
            if (t) {
                return t.slice(0, 200);
            }
        }
        const bits = [el.getAttribute('aria-label'), el.name, el.id, 'file upload'].filter(Boolean);
        return bits.join(' · ').slice(0, 220);
    }

    function fileInputPresentationRect(el) {
        if (!(el instanceof HTMLInputElement) || el.type !== 'file') {
            const r = el.getBoundingClientRect();
            return { x: r.x, y: r.y, w: r.width, h: r.height };
        }
        const id = el.id;
        if (id) {
            const byFor = document.querySelector(`label[for="${CSS.escape(id)}"]`);
            if (byFor instanceof Element) {
                const lr = byFor.getBoundingClientRect();
                if (lr.width > 0 && lr.height > 0) {
                    return { x: lr.x, y: lr.y, w: lr.width, h: lr.height };
                }
            }
        }
        const parentLabel = el.closest('label');
        if (parentLabel) {
            const lr = parentLabel.getBoundingClientRect();
            if (lr.width > 0 && lr.height > 0) {
                return { x: lr.x, y: lr.y, w: lr.width, h: lr.height };
            }
        }
        const prev = el.previousElementSibling;
        if (prev instanceof Element) {
            const pr = prev.getBoundingClientRect();
            if (pr.width > 0 && pr.height > 0) {
                return { x: pr.x, y: pr.y, w: pr.width, h: pr.height };
            }
        }
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
            return { x: r.x, y: r.y, w: r.width, h: r.height };
        }
        const size = 44;
        return { x: r.x, y: r.y - size / 2, w: size, h: size };
    }

    function isHiddenFileInput(el) {
        return el instanceof HTMLInputElement && el.type === 'file' && !visible(el);
    }

    function presentationRectForRef(el) {
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
        const hiddenFile = isHiddenFileInput(el);
        const r = hiddenFile ? fileInputPresentationRect(el) : el.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.w ?? r.width, h: r.h ?? r.height };
    }

    function walkInteractive(maxNodes, options) {
        refMap.clear();
        const viewportOnly = options?.viewportOnly !== false;
        const vw = globalThis.innerWidth;
        const vh = globalThis.innerHeight;
        const nodes = [];
        const stats = {
            scanned: 0,
            skippedOffViewport: 0,
            skippedSkipLink: 0,
            emitted: 0
        };
        const all = deepQueryAll();
        let n = 0;
        for (const el of all) {
            const hiddenFile = isHiddenFileInput(el);
            if (!hiddenFile && (!visible(el) || !isInteractive(el))) {
                continue;
            }
            stats.scanned += 1;
            const rectRaw = hiddenFile
                ? fileInputPresentationRect(el)
                : el.getBoundingClientRect();
            const rect = { x: rectRaw.x, y: rectRaw.y, w: rectRaw.w ?? rectRaw.width, h: rectRaw.h ?? rectRaw.height };
            if (viewportOnly) {
                if (isLikelySkipLink(el, rect)) {
                    stats.skippedSkipLink += 1;
                    continue;
                }
                if (!rectInViewport(rect, vw, vh)) {
                    stats.skippedOffViewport += 1;
                    continue;
                }
            }
            n += 1;
            const ref = `e${n}`;
            refMap.set(ref, el);
            if (el instanceof Element) {
                el.setAttribute('data-ar-ref', ref);
            }
            const role = el.getAttribute('role') || el.tagName.toLowerCase();
            const tag = el.tagName.toLowerCase();
            const label = hiddenFile ? fileInputLabel(el) : elementLabel(el);
            let name = label;
            if (!name) {
                if ('ariaLabel' in el && el.ariaLabel) {
                    name = String(el.ariaLabel);
                } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
                    name =
                        el.getAttribute('placeholder') ||
                        el.getAttribute('name') ||
                        el.getAttribute('id') ||
                        '';
                } else {
                    name = el.textContent?.trim().slice(0, 200) || el.getAttribute('title') || '';
                }
            }
            const inputType = el instanceof HTMLInputElement ? el.type || 'text' : undefined;
            nodes.push({
                ref,
                role,
                name: name.slice(0, 300),
                tag,
                inputType: tag === 'input' ? inputType : tag === 'textarea' ? 'textarea' : undefined,
                hint: hiddenFile
                    ? (label ? label.slice(0, 300) : 'file upload') + ' [hidden file input]'
                    : label
                      ? label.slice(0, 300)
                      : undefined,
                disabled: el instanceof HTMLButtonElement || el instanceof HTMLInputElement ? el.disabled : false,
                frameSrc:
                    el instanceof HTMLIFrameElement
                        ? el.src || (el.hasAttribute('srcdoc') ? 'about:srcdoc' : '')
                        : undefined,
                rect
            });
            stats.emitted += 1;
            if (nodes.length >= maxNodes) {
                break;
            }
        }
        if (nodes.length < maxNodes) {
            const fileSeen = new Set();
            for (const mapped of refMap.values()) {
                if (mapped instanceof HTMLInputElement && mapped.type === 'file') {
                    fileSeen.add(mapped);
                }
            }
            for (const el of all.filter((x) => x instanceof HTMLInputElement && x.type === 'file')) {
                if (fileSeen.has(el)) {
                    continue;
                }
                stats.scanned += 1;
                const rectRaw = fileInputPresentationRect(el);
                const rect = { x: rectRaw.x, y: rectRaw.y, w: rectRaw.w, h: rectRaw.h };
                if (viewportOnly) {
                    if (!rectInViewport(rect, vw, vh)) {
                        stats.skippedOffViewport += 1;
                        continue;
                    }
                }
                n += 1;
                const ref = `e${n}`;
                refMap.set(ref, el);
                el.setAttribute('data-ar-ref', ref);
                const label = fileInputLabel(el);
                nodes.push({
                    ref,
                    role: 'input',
                    name: label.slice(0, 300),
                    tag: 'input',
                    inputType: 'file',
                    hint: (label ? label.slice(0, 300) : 'file upload') + ' [hidden file input]',
                    disabled: el.disabled,
                    rect
                });
                stats.emitted += 1;
                fileSeen.add(el);
                if (nodes.length >= maxNodes) {
                    break;
                }
            }
        }
        const bodyTextLen = document.body?.innerText?.length ?? 0;
        return {
            truncated: nodes.length >= maxNodes,
            nodes,
            stats,
            emptyHint: emptyStructureHint(stats, bodyTextLen)
        };
    }

    function getPageText(maxChars) {
        // innerText does not cross shadow boundaries: append text of every shadow root.
        const parts = [document.body?.innerText ?? ''];
        for (const el of deepQueryAll()) {
            const sr = shadowRootOf(el);
            if (sr) {
                const st = Array.from(sr.children)
                    .map((c) => c.innerText ?? '')
                    .filter((s) => s.trim())
                    .join('\n')
                    .trim();
                if (st) {
                    parts.push(st);
                }
            }
        }
        const t = parts.filter((s) => s.trim()).join('\n');
        const truncated = t.length > maxChars;
        return { text: t.slice(0, maxChars), truncated, length: t.length };
    }

    function sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function randomBetween(min, max) {
        if (max <= min) return min;
        return min + Math.floor(Math.random() * (max - min + 1));
    }

    function dispatchHover(el) {
        const r = el.getBoundingClientRect();
        const cx = r.left + Math.min(Math.max(r.width / 2, 1), Math.max(r.width - 1, 1));
        const cy = r.top + Math.min(Math.max(r.height / 2, 1), Math.max(r.height - 1, 1));
        const opts = { bubbles: true, cancelable: true, clientX: cx, clientY: cy, view: window };
        el.dispatchEvent(new PointerEvent('pointerover', opts));
        el.dispatchEvent(new MouseEvent('mouseover', opts));
        el.dispatchEvent(new MouseEvent('mouseenter', { ...opts, bubbles: false }));
    }

    function readFillValue(el) {
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
            return el.value;
        }
        if (el.isContentEditable) {
            return el.textContent ?? '';
        }
        return '';
    }

    function dispatchEditorInsert(el, text) {
        if (!text) {
            return;
        }
        el.dispatchEvent(
            new InputEvent('beforeinput', {
                bubbles: true,
                cancelable: true,
                inputType: 'insertText',
                data: text
            })
        );
        document.execCommand('insertText', false, text);
        el.dispatchEvent(
            new InputEvent('input', {
                bubbles: true,
                inputType: 'insertText',
                data: text
            })
        );
    }

    function clearFillTarget(el) {
        el.focus();
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
            el.value = '';
            el.dispatchEvent(new Event('input', { bubbles: true }));
            return;
        }
        if (el.isContentEditable) {
            document.execCommand('selectAll', false);
            document.execCommand('delete', false);
        }
    }

    async function fillContentEditable(el, val, clearFirst, opts) {
        const pacing = !!opts?.pacing;
        const typingMode = opts?.typingMode === 'bulk' ? 'bulk' : 'char';
        el.focus();
        if (clearFirst) {
            clearFillTarget(el);
        }
        if (typingMode === 'bulk') {
            dispatchEditorInsert(el, val);
        } else {
            for (const ch of val) {
                dispatchEditorInsert(el, ch);
                if (pacing) {
                    await sleep(randomBetween(25, 75));
                }
            }
        }
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    async function typeStepByStep(el, val, clearFirst) {
        el.focus();
        if (clearFirst) {
            clearFillTarget(el);
        }
        for (const ch of val) {
            if (el.isContentEditable) {
                dispatchEditorInsert(el, ch);
            } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
                document.execCommand('insertText', false, ch);
                el.dispatchEvent(
                    new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ch })
                );
            }
            await sleep(randomBetween(25, 75));
        }
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function submitButtonLabel(el) {
        if (!(el instanceof Element)) {
            return '';
        }
        if (el instanceof HTMLInputElement) {
            return (el.value || el.getAttribute('value') || elementLabel(el) || '').trim();
        }
        return (elementLabel(el) || el.textContent || '').trim().slice(0, 80);
    }

    function isDisabledSubmitControl(el) {
        if (!(el instanceof Element)) {
            return false;
        }
        const ariaDisabled = el.getAttribute('aria-disabled');
        if (ariaDisabled === 'true') {
            return true;
        }
        if (el instanceof HTMLButtonElement || el instanceof HTMLInputElement) {
            return !!el.disabled;
        }
        return false;
    }

    function isSubmitLikeControl(el) {
        if (!(el instanceof Element)) {
            return false;
        }
        if (el instanceof HTMLInputElement && el.type === 'submit') {
            return true;
        }
        const label = submitButtonLabel(el);
        const role = el.getAttribute('role') || '';
        if (SUBMIT_BUTTON_RE.test(label)) {
            return true;
        }
        return role === 'button' && SUBMIT_BUTTON_RE.test(label);
    }

    function findDisabledSubmitButtons(scope) {
        const root =
            scope instanceof Element
                ? scope.closest('form, [role="dialog"], main') || scope.ownerDocument?.body || document.body
                : document.body;
        const out = [];
        for (const el of root.querySelectorAll(
            'button, input[type="submit"], [role="button"]'
        )) {
            if (!isSubmitLikeControl(el) || !isDisabledSubmitControl(el)) {
                continue;
            }
            const name = submitButtonLabel(el) || el.tagName.toLowerCase();
            out.push({ name, disabled: true });
        }
        return out;
    }

    function submitStateAfterFill(el) {
        const actualValue = readFillValue(el).trim();
        if (!actualValue) {
            return { submitStillDisabled: false };
        }
        const disabledSubmitButtons = findDisabledSubmitButtons(el);
        if (disabledSubmitButtons.length === 0) {
            return { submitStillDisabled: false };
        }
        return {
            submitStillDisabled: true,
            disabledSubmitButtons: disabledSubmitButtons.slice(0, 5)
        };
    }

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (msg?.type !== 'ba-rpc') {
            return;
        }
        const { method, params } = msg;
        (async () => {
            try {
                switch (method) {
                    case 'get_page_text': {
                        const max = params.maxChars ?? 50000;
                        const { text, truncated, length } = getPageText(max);
                        sendResponse({
                            ok: true,
                            result: { url: location.href, text, truncated, sourceLength: length }
                        });
                        break;
                    }
                    case 'get_page_structure': {
                        const maxNodes = params.maxNodes ?? 500;
                        const includeRects = params.includeRects !== false;
                        const viewportOnly = params.viewportOnly !== false;
                        const { nodes, truncated, stats, emptyHint } = walkInteractive(maxNodes, {
                            viewportOnly
                        });
                        sendResponse({
                            ok: true,
                            result: {
                                url: location.href,
                                viewport: {
                                    width: globalThis.innerWidth,
                                    height: globalThis.innerHeight,
                                    scrollX: globalThis.scrollX,
                                    scrollY: globalThis.scrollY
                                },
                                truncated,
                                viewportOnly,
                                stats,
                                emptyHint: nodes.length === 0 ? emptyHint : null,
                                nodes: includeRects ? nodes : nodes.map(({ rect, ...r }) => r)
                            }
                        });
                        break;
                    }
                    case 'click_element': {
                        const el = resolveRef(params.ref);
                        if (!el) {
                            sendResponse({
                                ok: false,
                                error: { code: 'stale_ref', message: 'Ref not in current snapshot' }
                            });
                            break;
                        }
                        el.scrollIntoView({ block: 'center', inline: 'nearest' });
                        if (params.pacing) {
                            dispatchHover(el);
                            await sleep(randomBetween(50, 150));
                        }
                        if (typeof el.click === 'function') {
                            el.click();
                        } else {
                            el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                        }
                        sendResponse({
                            ok: true,
                            result: { clicked: true, ref: params.ref, pacing: !!params.pacing }
                        });
                        break;
                    }
                    case 'fill_input': {
                        const el = resolveRef(params.ref);
                        if (!el) {
                            sendResponse({
                                ok: false,
                                error: { code: 'stale_ref', message: 'Ref not in current snapshot' }
                            });
                            break;
                        }
                        const val = params.value ?? '';
                        const clearFirst = params.clearFirst !== false;
                        const pacing = !!params.pacing;
                        const typingMode =
                            params.typingMode === 'bulk' || params.typingMode === 'char'
                                ? params.typingMode
                                : 'char';
                        if (pacing) {
                            await typeStepByStep(el, val, clearFirst);
                            const actualValue = readFillValue(el);
                            const submitState = el.isContentEditable ? submitStateAfterFill(el) : {};
                            sendResponse({
                                ok: true,
                                result: {
                                    filled: true,
                                    ref: params.ref,
                                    pacing: true,
                                    typingMode: el.isContentEditable ? 'char' : undefined,
                                    actualValue: actualValue.slice(0, 500),
                                    fillMismatch: actualValue !== val,
                                    ...submitState
                                }
                            });
                            break;
                        }
                        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
                            el.focus();
                            if (clearFirst) {
                                el.value = '';
                            }
                            el.value = val;
                            el.dispatchEvent(new Event('input', { bubbles: true }));
                            el.dispatchEvent(new Event('change', { bubbles: true }));
                            sendResponse({
                                ok: true,
                                result: {
                                    filled: true,
                                    ref: params.ref,
                                    actualValue: readFillValue(el).slice(0, 500),
                                    fillMismatch: readFillValue(el) !== val
                                }
                            });
                        } else if (el.isContentEditable) {
                            await fillContentEditable(el, val, clearFirst, { pacing: false, typingMode });
                            const actualValue = readFillValue(el);
                            sendResponse({
                                ok: true,
                                result: {
                                    filled: true,
                                    ref: params.ref,
                                    typingMode,
                                    actualValue: actualValue.slice(0, 500),
                                    fillMismatch: actualValue !== val,
                                    ...submitStateAfterFill(el)
                                }
                            });
                        } else {
                            sendResponse({
                                ok: false,
                                error: { code: 'invalid_params', message: 'Element is not fillable' }
                            });
                        }
                        break;
                    }
                    case 'press_key': {
                        if (params.pacing) {
                            await sleep(randomBetween(40, 120));
                        }
                        let target = document.activeElement;
                        if (params.ref) {
                            const el = resolveRef(params.ref);
                            if (!el) {
                                sendResponse({
                                    ok: false,
                                    error: { code: 'stale_ref', message: 'Ref not in current snapshot' }
                                });
                                break;
                            }
                            if (typeof el.focus === 'function') {
                                el.focus();
                            }
                            target = el;
                        }
                        const key = String(params.key ?? '').trim();
                        if (!key) {
                            sendResponse({
                                ok: false,
                                error: { code: 'invalid_params', message: 'press_key requires key' }
                            });
                            break;
                        }
                        const t =
                            target && target.isConnected && target instanceof Element
                                ? target
                                : document.body;
                        if (key === 'Tab') {
                            const moved = focusAdjacent(t, !!params.shiftKey);
                            sendResponse({
                                ok: true,
                                result: {
                                    sent: true,
                                    key,
                                    ref: params.ref ?? null,
                                    focused: moved ? focusLabel(moved) : null
                                }
                            });
                            break;
                        }
                        const active =
                            document.activeElement instanceof Element
                                ? document.activeElement
                                : t;
                        if (
                            (key === 'Enter' || key === ' ') &&
                            active instanceof HTMLIFrameElement &&
                            typeof active.click === 'function'
                        ) {
                            active.click();
                        }
                        const code = String(params.code || key);
                        const base = {
                            key,
                            code,
                            bubbles: true,
                            cancelable: true,
                            ctrlKey: !!params.ctrlKey,
                            shiftKey: !!params.shiftKey,
                            altKey: !!params.altKey,
                            metaKey: !!params.metaKey
                        };
                        active.dispatchEvent(new KeyboardEvent('keydown', base));
                        if (key.length === 1) {
                            active.dispatchEvent(
                                new KeyboardEvent('keypress', {
                                    ...base,
                                    charCode: key.charCodeAt(0)
                                })
                            );
                        }
                        active.dispatchEvent(new KeyboardEvent('keyup', base));
                        sendResponse({
                            ok: true,
                            result: {
                                sent: true,
                                key,
                                ref: params.ref ?? null,
                                focused: focusLabel(active)
                            }
                        });
                        break;
                    }
                    case 'scroll': {
                        if (params.ref) {
                            const el = resolveRef(params.ref);
                            if (!el) {
                                sendResponse({
                                    ok: false,
                                    error: { code: 'stale_ref', message: 'Ref not in current snapshot' }
                                });
                                break;
                            }
                            el.scrollIntoView({
                                block: params.block || 'center',
                                inline: params.inline || 'nearest',
                                behavior: params.smooth ? 'smooth' : 'auto'
                            });
                            sendResponse({
                                ok: true,
                                result: { scrolled: true, mode: 'into_view', ref: params.ref }
                            });
                            break;
                        }
                        const dir = params.direction;
                        const amount = Math.min(Math.max(Number(params.amount) || 0.85, 0.1), 3);
                        const vh = globalThis.innerHeight;
                        const vw = globalThis.innerWidth;
                        if (dir === 'down') {
                            globalThis.scrollBy(0, vh * amount);
                        } else if (dir === 'up') {
                            globalThis.scrollBy(0, -vh * amount);
                        } else if (dir === 'right') {
                            globalThis.scrollBy(vw * amount, 0);
                        } else if (dir === 'left') {
                            globalThis.scrollBy(-vw * amount, 0);
                        } else {
                            const dx = Number(params.deltaX) || 0;
                            const dy = Number(params.deltaY) || 0;
                            globalThis.scrollBy(dx, dy);
                        }
                        sendResponse({
                            ok: true,
                            result: { scrolled: true, mode: 'by', direction: dir ?? 'delta' }
                        });
                        break;
                    }
                    case 'select_option': {
                        const el = resolveRef(params.ref);
                        if (!el) {
                            sendResponse({
                                ok: false,
                                error: { code: 'stale_ref', message: 'Ref not in current snapshot' }
                            });
                            break;
                        }
                        if (!(el instanceof HTMLSelectElement)) {
                            sendResponse({
                                ok: false,
                                error: { code: 'invalid_params', message: 'Element is not a select' }
                            });
                            break;
                        }
                        const by = params.by || 'value';
                        const raw = params.value;
                        if (by === 'value') {
                            el.value = String(raw ?? '');
                        } else if (by === 'label') {
                            const want = String(raw ?? '')
                                .trim()
                                .toLowerCase();
                            let found = false;
                            for (let i = 0; i < el.options.length; i++) {
                                const o = el.options[i];
                                if (
                                    o.text.trim().toLowerCase() === want ||
                                    (o.label && o.label.trim().toLowerCase() === want)
                                ) {
                                    el.selectedIndex = i;
                                    found = true;
                                    break;
                                }
                            }
                            if (!found) {
                                sendResponse({
                                    ok: false,
                                    error: { code: 'not_found', message: 'No option with that label' }
                                });
                                break;
                            }
                        } else if (by === 'index') {
                            el.selectedIndex = Number(raw);
                        } else {
                            sendResponse({
                                ok: false,
                                error: { code: 'invalid_params', message: 'Invalid by (use value|label|index)' }
                            });
                            break;
                        }
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        el.dispatchEvent(new Event('change', { bubbles: true }));
                        sendResponse({
                            ok: true,
                            result: { selected: true, ref: params.ref, value: el.value }
                        });
                        break;
                    }
                    case 'hover': {
                        const el = resolveRef(params.ref);
                        if (!el) {
                            sendResponse({
                                ok: false,
                                error: { code: 'stale_ref', message: 'Ref not in current snapshot' }
                            });
                            break;
                        }
                        el.scrollIntoView({ block: 'center', inline: 'nearest' });
                        const r = el.getBoundingClientRect();
                        const cx = r.left + Math.min(Math.max(r.width / 2, 1), Math.max(r.width - 1, 1));
                        const cy = r.top + Math.min(Math.max(r.height / 2, 1), Math.max(r.height - 1, 1));
                        const opts = { bubbles: true, cancelable: true, clientX: cx, clientY: cy, view: window };
                        el.dispatchEvent(new PointerEvent('pointerover', opts));
                        el.dispatchEvent(new MouseEvent('mouseover', opts));
                        el.dispatchEvent(
                            new MouseEvent('mouseenter', { ...opts, bubbles: false })
                        );
                        sendResponse({ ok: true, result: { hovered: true, ref: params.ref } });
                        break;
                    }
                    case 'get_selected_text': {
                        const text = document.getSelection()?.toString() ?? '';
                        sendResponse({ ok: true, result: { text, empty: text.length === 0 } });
                        break;
                    }
                    case 'check_text_contains': {
                        const sub = params.substring != null ? String(params.substring) : '';
                        if (!sub) {
                            sendResponse({
                                ok: false,
                                error: { code: 'invalid_params', message: 'substring required' }
                            });
                            break;
                        }
                        const hay = document.body?.innerText ?? '';
                        const found = hay.includes(sub);
                        sendResponse({
                            ok: true,
                            result: { found, sourceLength: hay.length }
                        });
                        break;
                    }
                    case 'get_viewport_chrome_insets': {
                        const chromeTop = Math.max(0, window.outerHeight - window.innerHeight);
                        const chromeLeft = Math.max(0, (window.outerWidth - window.innerWidth) / 2);
                        const vv = window.visualViewport;
                        const ox = vv && typeof vv.offsetLeft === 'number' ? vv.offsetLeft : 0;
                        const oy = vv && typeof vv.offsetTop === 'number' ? vv.offsetTop : 0;
                        const dpr =
                            typeof globalThis.devicePixelRatio === 'number' &&
                            globalThis.devicePixelRatio > 0
                                ? globalThis.devicePixelRatio
                                : 1;
                        sendResponse({
                            ok: true,
                            result: { left: chromeLeft + ox, top: chromeTop + oy, dpr }
                        });
                        break;
                    }
                    case 'get_ref_presentation_rect': {
                        const el = resolveRef(params.ref);
                        if (!el) {
                            sendResponse({
                                ok: false,
                                error: { code: 'stale_ref', message: 'Ref not in current snapshot' }
                            });
                            break;
                        }
                        const rect = presentationRectForRef(el);
                        const dpr =
                            typeof globalThis.devicePixelRatio === 'number' &&
                            globalThis.devicePixelRatio > 0
                                ? globalThis.devicePixelRatio
                                : 1;
                        sendResponse({
                            ok: true,
                            result: { ...rect, dpr }
                        });
                        break;
                    }
                    case 'get_ref_viewport_rect': {
                        const el = resolveRef(params.ref);
                        if (!el) {
                            sendResponse({
                                ok: false,
                                error: { code: 'stale_ref', message: 'Ref not in current snapshot' }
                            });
                            break;
                        }
                        const rect = presentationRectForRef(el);
                        const dpr =
                            typeof globalThis.devicePixelRatio === 'number' &&
                            globalThis.devicePixelRatio > 0
                                ? globalThis.devicePixelRatio
                                : 1;
                        sendResponse({
                            ok: true,
                            result: {
                                x: rect.x,
                                y: rect.y,
                                w: rect.w,
                                h: rect.h,
                                dpr
                            }
                        });
                        break;
                    }
                    case 'get_ref_screen_rect': {
                        sendResponse({
                            ok: false,
                            error: {
                                code: 'use_background',
                                message: 'get_ref_screen_rect is handled in the service worker'
                            }
                        });
                        break;
                    }
                    case 'set_file_input': {
                        const el = resolveRef(params.ref);
                        if (!el) {
                            sendResponse({
                                ok: false,
                                error: { code: 'stale_ref', message: 'Ref not in current snapshot' }
                            });
                            break;
                        }
                        if (!(el instanceof HTMLInputElement) || el.type !== 'file') {
                            sendResponse({
                                ok: false,
                                error: {
                                    code: 'invalid_params',
                                    message: 'Element is not input[type=file]'
                                }
                            });
                            break;
                        }
                        const b64 = params.dataBase64 != null ? String(params.dataBase64) : '';
                        const fileName =
                            params.fileName != null ? String(params.fileName).trim() : '';
                        if (!b64 || !fileName) {
                            sendResponse({
                                ok: false,
                                error: {
                                    code: 'invalid_params',
                                    message: 'dataBase64 and fileName required'
                                }
                            });
                            break;
                        }
                        let bytes;
                        try {
                            const bin = atob(b64);
                            bytes = new Uint8Array(bin.length);
                            for (let i = 0; i < bin.length; i++) {
                                bytes[i] = bin.charCodeAt(i);
                            }
                        } catch {
                            sendResponse({
                                ok: false,
                                error: { code: 'invalid_params', message: 'Invalid base64' }
                            });
                            break;
                        }
                        const mime =
                            params.mimeType != null && String(params.mimeType).trim()
                                ? String(params.mimeType).trim()
                                : 'application/octet-stream';
                        const file = new File([bytes], fileName, { type: mime });
                        const dt = new DataTransfer();
                        dt.items.add(file);
                        el.files = dt.files;
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        el.dispatchEvent(new Event('change', { bubbles: true }));
                        sendResponse({
                            ok: true,
                            result: {
                                set: true,
                                ref: params.ref,
                                name: file.name,
                                size: file.size
                            }
                        });
                        break;
                    }
                    default:
                        sendResponse({
                            ok: false,
                            error: { code: 'unknown_method', message: `Unknown CS method ${method}` }
                        });
                }
            } catch (e) {
                sendResponse({
                    ok: false,
                    error: { code: 'internal', message: e instanceof Error ? e.message : String(e) }
                });
            }
        })();
        return true;
    });
}
