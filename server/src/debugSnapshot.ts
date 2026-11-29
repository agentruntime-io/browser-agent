// SPDX-License-Identifier: Apache-2.0
import type { AutomationBackend } from './automationBackend.js';
import { callExt, tf } from './toolHelpers.js';

export type DebugSnapshotArgs = {
    tabId?: number;
    frameId?: number;
    includeScreenshot?: boolean;
    screenshotFormat?: 'jpeg' | 'png';
    maxNodes?: number;
    maxTextChars?: number;
    maxNetworkEntries?: number;
    includeConsole?: boolean;
};

export async function collectDebugSnapshot(
    bridge: AutomationBackend,
    args: DebugSnapshotArgs
): Promise<Record<string, unknown>> {
    const tab = (await callExt(
        bridge,
        'get_current_tab',
        { tabId: args.tabId },
        'browser_debug_snapshot',
        30_000
    )) as Record<string, unknown>;

    const structure = (await callExt(
        bridge,
        'get_page_structure',
        tf(args, {
            maxNodes: args.maxNodes ?? 200,
            includeRects: true,
            viewportOnly: true
        }),
        'browser_debug_snapshot',
        60_000
    )) as Record<string, unknown>;

    const pageText = (await callExt(
        bridge,
        'get_page_text',
        tf(args, { maxChars: args.maxTextChars ?? 4000 }),
        'browser_debug_snapshot',
        30_000
    )) as Record<string, unknown>;

    const network = (await callExt(
        bridge,
        'get_network_log',
        { maxEntries: args.maxNetworkEntries ?? 30 },
        'browser_debug_snapshot',
        30_000
    )) as Record<string, unknown>;

    const nodes = structure['nodes'];
    const nodeCount = Array.isArray(nodes) ? nodes.length : 0;
    const textLen =
        typeof pageText['sourceLength'] === 'number'
            ? pageText['sourceLength']
            : String(pageText['text'] ?? '').length;
    const stats = structure['stats'] as Record<string, unknown> | undefined;

    const diagnostics: Record<string, unknown> = {
        nodeCount,
        textLength: textLen,
        structureEmpty: nodeCount === 0,
        url: structure['url'] ?? tab['url'],
        hint: structure['emptyHint'] ?? null
    };
    if (stats) {
        diagnostics['structureStats'] = stats;
    }

    const pageTextPreview = {
        url: pageText['url'],
        truncated: pageText['truncated'],
        sourceLength: pageText['sourceLength'],
        text: pageText['text']
    };

    const out: Record<string, unknown> = {
        capturedAt: new Date().toISOString(),
        tab,
        structure,
        pageTextPreview,
        networkRecent: network,
        diagnostics
    };

    if (args.includeConsole) {
        out['consoleRecent'] = await callExt(
            bridge,
            'console_recent',
            tf(args, { maxEntries: 30, clear: false }),
            'browser_debug_snapshot',
            30_000
        );
    }

    if (args.includeScreenshot !== false) {
        const fmt = args.screenshotFormat ?? 'jpeg';
        out['screenshot'] = await callExt(
            bridge,
            'screenshot_visible',
            tf(args, {
                format: fmt,
                quality: fmt === 'jpeg' ? 75 : undefined
            }),
            'browser_debug_snapshot',
            60_000
        );
    }

    return out;
}
