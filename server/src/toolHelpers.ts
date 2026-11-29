// SPDX-License-Identifier: Apache-2.0
import { isExtensionBackend, type AutomationBackend } from './automationBackend.js';
import { mergePacingBridgeParams } from './pacing.js';
import { ProtocolError } from './protocol.js';
import * as z from 'zod';
import { asStructured } from './toolSchemas.js';

export type StructuredErrorBody = {
    error: string;
    message: string;
    hint?: string;
    recoveryTools?: string[];
};

const RECOVERY: Record<string, string[]> = {
    not_connected: ['browser_extension_status', 'browser_tab_open', 'browser_get_current_tab'],
    stale_target_tab: ['browser_get_tabs', 'browser_tab_open', 'browser_get_current_tab'],
    navigate_discipline: ['browser_get_page_text', 'browser_wait_for', 'browser_debug_snapshot'],
    timeout: ['browser_get_current_tab', 'browser_extension_status'],
    tab_not_allowed: ['browser_get_current_tab', 'browser_get_tabs'],
    internal: ['browser_debug_snapshot', 'browser_get_current_tab']
};

export function errText(msg: string) {
    return {
        content: [{ type: 'text' as const, text: msg }],
        isError: true as const
    };
}

export function structuredError(body: StructuredErrorBody) {
    const recovery = body.recoveryTools ?? RECOVERY[body.error] ?? ['browser_get_current_tab'];
    return errText(JSON.stringify({ ...body, recoveryTools: recovery }, null, 2));
}

export function formatProtocolError(e: ProtocolError): string {
    let code = e.code;
    let message = e.message;
    if (code === 'internal' && /no tab with id/i.test(message)) {
        code = 'stale_target_tab';
    }

    const body: StructuredErrorBody = { error: code, message };
    switch (code) {
        case 'stale_target_tab':
            body.hint =
                'Tab was closed or is invalid. Call browser_get_tabs or browser_tab_open and pass tabId, or focus an https:// tab in Chrome.';
            break;
        case 'not_connected':
            body.hint =
                'Focus an https:// tab in the front Chrome window (automation uses the active tab by default), or pass tabId from browser_get_tabs.';
            if (/chrome:\/\//i.test(message)) {
                body.hint =
                    'Active tab is not scriptable — focus an https:// tab in Chrome or browser_tab_open with a URL.';
            }
            break;
        case 'timeout':
            body.hint = 'Extension did not respond in time — check browser_extension_status and reconnect.';
            break;
        case 'unsupported':
            body.hint =
                'This tool needs the extension driver (default). Use BROWSER_AGENT_DRIVER=extension or a supported managed tool.';
            break;
        case 'tab_not_allowed':
            body.hint =
                'The user limits which tabs you may use (tab mode in the extension popup). Call browser_get_current_tab to see the tab and the rule, ' +
                'work only there, and ask the user to change the mode or pin a tab if you need more. Do not retry other tabs.';
            break;
        case 'stale_ref':
            body.hint = 'Take a fresh browser_get_page_structure before click/fill.';
            break;
    }
    body.recoveryTools = RECOVERY[code] ?? RECOVERY.internal;
    return JSON.stringify(body, null, 2);
}

export function errFromException(e: unknown) {
    if (e instanceof ProtocolError) {
        return errText(formatProtocolError(e));
    }
    return structuredError({
        error: 'internal',
        message: String(e),
        hint: 'Unexpected server error.',
        recoveryTools: RECOVERY.internal
    });
}

export function okToolOutput<S extends z.ZodType>(schema: S, data: unknown) {
    const structuredContent = asStructured(schema, data);
    return {
        content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }],
        structuredContent: structuredContent as Record<string, unknown>
    };
}

const OMITTED = '<omitted: returned as MCP image content block>';

type ContentBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

/** Find a screenshot payload either at the top level or under `screenshot`. */
function findImage(s: Record<string, unknown> | undefined): { data: string; mimeType: string } | null {
    if (!s) return null;
    const candidates = [s, s['screenshot'] as Record<string, unknown> | undefined];
    for (const c of candidates) {
        if (c && typeof c['dataBase64'] === 'string' && (c['dataBase64'] as string).length > 0) {
            return { data: c['dataBase64'] as string, mimeType: String(c['mimeType'] ?? 'image/png') };
        }
    }
    return null;
}

/**
 * Screenshots: return a real MCP image content block so vision clients can see the picture, and keep the
 * text block small (base64 replaced by a marker). structuredContent is untouched and still carries
 * dataBase64 for programmatic consumers and session logs. The text block stays first (content[0]) because
 * the runtime reads it.
 */
export function withImageBlock<T extends { content: Array<{ type: 'text'; text: string }>; structuredContent?: Record<string, unknown>; isError?: true }>(
    result: T
): Omit<T, 'content'> & { content: ContentBlock[] } {
    const image = result.isError ? null : findImage(result.structuredContent);
    if (!image) return result as Omit<T, 'content'> & { content: ContentBlock[] };
    const text = (result.content[0]?.text ?? '').split(image.data).join(OMITTED);
    return { ...result, content: [{ type: 'text', text }, { type: 'image', data: image.data, mimeType: image.mimeType }] };
}

const NO_DEFAULT_TAB = new Set([
    'get_tabs', 'tab_open', 'window_list', 'window_open', 'window_resize', 'window_focus', 'get_downloads', 'get_network_log', 'ask_confirmation'
]);

export async function callExt(
    bridge: AutomationBackend,
    method: string,
    params: Record<string, unknown>,
    mcpTool: string,
    deadlineMs = 60_000
): Promise<Record<string, unknown>> {
    // Accept snapshot-style refs ("@e3") everywhere a ref is taken.
    if (typeof params['ref'] === 'string' && params['ref'].startsWith('@')) {
        params = { ...params, ref: params['ref'].slice(1) };
    }
    // Calls that name no tab use this agent's default tab (browser_use_tab / browser_tab_open use:true), if one is set.
    let injected = false;
    if (isExtensionBackend(bridge) && params['tabId'] === undefined && !NO_DEFAULT_TAB.has(method)) {
        const t = bridge.getDefaultTab();
        if (t !== null) {
            params = { ...params, tabId: t, tabFromAgentDefault: true };
            injected = true;
        }
    }
    let raw: unknown;
    try {
        raw = await bridge.sendRequest(method, mergePacingBridgeParams(params), { mcpTool, deadlineMs }, deadlineMs);
    } catch (e) {
        if (injected && e instanceof ProtocolError && e.code === 'stale_target_tab' && isExtensionBackend(bridge)) {
            bridge.setDefaultTab(null); // that tab is gone: fall back to the popup's tab choice
        }
        throw e;
    }
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
        return raw as Record<string, unknown>;
    }
    return { value: raw };
}

export function tf(
    args: { tabId?: number; frameId?: number },
    rest: Record<string, unknown>
): Record<string, unknown> {
    const o: Record<string, unknown> = { ...rest };
    if (args.tabId !== undefined) {
        o.tabId = args.tabId;
    }
    if (args.frameId !== undefined) {
        o.frameId = args.frameId;
    }
    return o;
}
