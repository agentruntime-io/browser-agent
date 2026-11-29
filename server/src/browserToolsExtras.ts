// SPDX-License-Identifier: Apache-2.0
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import type { AutomationBackend } from './automationBackend.js';
import { collectDebugSnapshot } from './debugSnapshot.js';
import { allowEvaluate } from './guardrails.js';
import { cropCaptureToPng } from './screenshotCrop.js';
import { filterStructureNodes, type StructureNodeLike } from './structureFilter.js';
import type { ToolRuntime } from './toolRuntime.js';
import { registerWrappedTool } from './toolRuntime.js';
import { callExt, errFromException, errText, okToolOutput, tf } from './toolHelpers.js';
import {
    AssertOutput,
    ConsoleRecentOutput,
    DebugSnapshotOutput,
    EvaluateOutput,
    FileInputOutput,
    ElementScreenRectOutput,
    FindNodesOutput,
    NetworkRecentOutput,
    ScreenshotElementOutput,
    DownloadsOutput,
    SnapshotOutput,
    WaitForOutput
} from './toolSchemas.js';
import { renderSnapshot, type SnapshotStructure } from './snapshotText.js';

export function registerExtendedBrowserTools(mcp: McpServer, bridge: AutomationBackend, runtime: ToolRuntime): void {
    registerWrappedTool(mcp, runtime,
        'browser_snapshot',
        {
            title: 'Text snapshot (compact, token-efficient)',
            description:
                'PREFERRED way to look at a page. Returns a compact text list of interactive elements, one per line: ' +
                '`@e3 button "Submit"`. Use the ref (with or without the @) in browser_click_element / browser_fill_input / etc. ' +
                'Includes iframes (refs like @f2.e1) and open shadow DOM, and flags captchas. ' +
                '~5x fewer tokens than browser_get_page_structure JSON. Set includeText to append visible page text.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                maxNodes: z.number().int().min(10).max(2000).optional(),
                viewportOnly: z.boolean().optional(),
                includeFrames: z.boolean().optional(),
                includeText: z.boolean().optional().describe('Append visible page text (up to maxTextChars).'),
                maxTextChars: z.number().int().min(200).max(20_000).optional(),
                maxNameChars: z.number().int().min(20).max(300).optional()
            }),
            outputSchema: SnapshotOutput
        },
        async (args) => {
            try {
                const raw = (await callExt(
                    bridge,
                    'get_page_structure',
                    tf(args, {
                        maxNodes: args.maxNodes ?? 300,
                        includeRects: false,
                        viewportOnly: args.viewportOnly ?? true,
                        includeFrames: args.includeFrames ?? true
                    }),
                    'browser_snapshot'
                )) as unknown as SnapshotStructure;
                let title: string | undefined;
                try {
                    const cur = await callExt(bridge, 'get_current_tab', tf(args, {}), 'browser_snapshot');
                    title = typeof cur['title'] === 'string' ? (cur['title'] as string) : undefined;
                } catch {
                    /* title is optional */
                }
                let pageText: string | undefined;
                if (args.includeText) {
                    const t = await callExt(
                        bridge,
                        'get_page_text',
                        tf(args, { maxChars: args.maxTextChars ?? 2000, includeFrames: args.includeFrames ?? true }),
                        'browser_snapshot'
                    );
                    pageText = String(t['text'] ?? '').replace(/\n{3,}/g, '\n\n');
                }
                const snapshot = renderSnapshot(raw, { title, maxNameChars: args.maxNameChars, pageText });
                return okToolOutput(SnapshotOutput, {
                    snapshot,
                    url: raw.url ?? '',
                    title,
                    nodeCount: raw.nodes?.length ?? 0,
                    truncated: raw.truncated,
                    captcha: raw.captcha ?? null
                });
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_downloads',
        {
            title: 'Recent file downloads',
            description:
                'Managed driver: lists files downloaded by page actions (clicks on download links) with the saved path on disk. ' +
                'Click the download link, then call this (wait briefly if state is in_progress).',
            inputSchema: z.object({
                waitMs: z.number().int().min(0).max(30_000).optional().describe('Wait up to this long for in-progress downloads.')
            }),
            outputSchema: DownloadsOutput
        },
        async (args) => {
            try {
                const out = await callExt(bridge, 'get_downloads', { waitMs: args.waitMs ?? 0 }, 'browser_downloads', 60_000);
                return okToolOutput(DownloadsOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_wait_for',
        {
            title: 'Wait for URL or page text',
            description:
                'Polls until tab URL contains a substring and/or page body text contains substring, or timeout. ' +
                'LIGHT tasks: timeoutMs 3000–5000 after fill/click. HEAVY (post-navigate): 15–30000. Capped at 120s. ' +
                'On timeout, read [server-hint] in the result.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                urlContains: z.string().optional(),
                textContains: z.string().optional(),
                timeoutMs: z.number().int().min(500).max(120_000).optional(),
                pollMs: z.number().int().min(100).max(3000).optional()
            }),
            outputSchema: WaitForOutput
        },
        async (args) => {
            try {
                if (!args.urlContains?.trim() && !args.textContains?.trim()) {
                    return errText('Provide urlContains and/or textContains');
                }
                const out = await callExt(
                    bridge,
                    'wait_for',
                    tf(args, {
                        urlContains: args.urlContains,
                        textContains: args.textContains,
                        timeoutMs: args.timeoutMs ?? 30_000,
                        pollMs: args.pollMs ?? 400
                    }),
                    'browser_wait_for',
                    130_000
                );
                return okToolOutput(WaitForOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_find_nodes',
        {
            title: 'Find nodes in snapshot',
            description:
                'Calls browser_get_page_structure internally and filters by role/name/tag/inputType/disabled. Returns matching refs.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                maxNodes: z.number().int().min(10).max(5000).optional(),
                includeRects: z.boolean().optional(),
                roleContains: z.string().optional(),
                nameContains: z.string().optional(),
                tag: z.string().optional(),
                inputType: z.string().optional(),
                disabled: z.boolean().optional(),
                viewportOnly: z.boolean().optional()
            }),
            outputSchema: FindNodesOutput
        },
        async (args) => {
            try {
                const raw = await callExt(
                    bridge,
                    'get_page_structure',
                    tf(args, {
                        maxNodes: args.maxNodes ?? 500,
                        includeRects: args.includeRects ?? true,
                        viewportOnly: args.viewportOnly ?? true
                    }),
                    'browser_find_nodes'
                );
                const nodes = raw['nodes'] as StructureNodeLike[] | undefined;
                if (!Array.isArray(nodes)) {
                    return errText('Invalid structure response');
                }
                const matches = filterStructureNodes(nodes, {
                    roleContains: args.roleContains,
                    nameContains: args.nameContains,
                    tag: args.tag,
                    inputType: args.inputType,
                    disabled: args.disabled
                });
                return okToolOutput(FindNodesOutput, { count: matches.length, nodes: matches });
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_screenshot_element',
        {
            title: 'Screenshot element region',
            description:
                'Scrolls ref into view, captures viewport, crops to element box (PNG). Requires snapshot ref.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                ref: z.string().min(1),
                format: z.enum(['png', 'jpeg']).optional(),
                quality: z.number().int().min(40).max(95).optional(),
                settleMs: z.number().int().min(0).max(3000).optional()
            }),
            outputSchema: ScreenshotElementOutput
        },
        async (args) => {
            try {
                const shot = await callExt(
                    bridge,
                    'screenshot_element',
                    tf(args, {
                        ref: args.ref,
                        format: args.format ?? 'png',
                        quality: args.quality ?? 85,
                        settleMs: args.settleMs ?? 150
                    }),
                    'browser_screenshot_element',
                    90_000
                );
                const mime = String(shot['mimeType'] ?? 'image/png');
                const b64 = String(shot['dataBase64'] ?? '');
                const crop = shot['cropCssRect'] as
                    | { x: number; y: number; w: number; h: number; dpr: number }
                    | undefined;
                if (!crop || !b64) {
                    return errText('screenshot_element: missing crop or image');
                }
                const cropped = await cropCaptureToPng(b64, mime, crop);
                return okToolOutput(ScreenshotElementOutput, cropped);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_console_recent',
        {
            title: 'Recent console lines',
            description:
                'Installs a lightweight console hook in the page (MAIN world) and returns the last log lines.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                maxEntries: z.number().int().min(1).max(100).optional(),
                clear: z.boolean().optional()
            }),
            outputSchema: ConsoleRecentOutput
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'console_recent',
                    tf(args, {
                        maxEntries: args.maxEntries ?? 50,
                        clear: args.clear ?? false
                    }),
                    'browser_console_recent',
                    60_000
                );
                return okToolOutput(ConsoleRecentOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_network_recent',
        {
            title: 'Recent network responses',
            description:
                'Returns recent http(s) request completions (URL prefix, status, method) from extension ring buffer — no bodies.',
            inputSchema: z.object({
                maxEntries: z.number().int().min(1).max(80).optional()
            }),
            outputSchema: NetworkRecentOutput
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'get_network_log',
                    { maxEntries: args.maxEntries ?? 50 },
                    'browser_network_recent',
                    30_000
                );
                return okToolOutput(NetworkRecentOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_evaluate',
        {
            title: 'Evaluate JS expression',
            description:
                'Runs an expression in page MAIN world (eval). Requires BROWSER_AGENT_ALLOW_EVAL=1. Dangerous — no arbitrary strings from untrusted users.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                expression: z.string().min(1).max(8000)
            }),
            outputSchema: EvaluateOutput,
            annotations: { destructiveHint: true }
        },
        async (args) => {
            try {
                if (!allowEvaluate()) {
                    return errText('Set BROWSER_AGENT_ALLOW_EVAL=1 to enable browser_evaluate');
                }
                const out = await callExt(
                    bridge,
                    'evaluate_expression',
                    tf(args, { expression: args.expression }),
                    'browser_evaluate',
                    30_000
                );
                return okToolOutput(EvaluateOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_get_element_screen_rect',
        {
            title: 'Element screen coordinates',
            description:
                'Maps a snapshot ref to OS screen pixels (centerX/centerY for desktop_click). ' +
                'Call after browser_get_page_structure or browser_find_nodes. Hybrid flow: ' +
                'get_element_screen_rect → desktop_click at centerX/centerY.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                ref: z.string().min(1)
            }),
            outputSchema: ElementScreenRectOutput
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'get_ref_screen_rect',
                    tf(args, { ref: args.ref }),
                    'browser_get_element_screen_rect',
                    30_000
                );
                return okToolOutput(ElementScreenRectOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_set_file_input',
        {
            title: 'Attach file to input',
            description:
                'Sets files on input[type=file] from base64. Confirm sensitive uploads with the user first.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                ref: z.string().min(1),
                dataBase64: z.string().min(1),
                fileName: z.string().min(1).max(500),
                mimeType: z.string().max(200).optional()
            }),
            outputSchema: FileInputOutput,
            annotations: { destructiveHint: true }
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'set_file_input',
                    tf(args, {
                        ref: args.ref,
                        dataBase64: args.dataBase64,
                        fileName: args.fileName,
                        mimeType: args.mimeType
                    }),
                    'browser_set_file_input',
                    120_000
                );
                return okToolOutput(FileInputOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_assert_url_contains',
        {
            title: 'Assert URL substring',
            description: 'Passes if connected tab URL contains substring (http/https only).',
            inputSchema: z.object({
                substring: z.string().min(1),
                tabId: z.number().int().optional()
            }),
            outputSchema: AssertOutput
        },
        async (args) => {
            try {
                const cur = await callExt(
                    bridge,
                    'get_current_tab',
                    { tabId: args.tabId },
                    'browser_assert_url_contains'
                );
                const url = String(cur['url'] ?? '');
                const sub = args.substring;
                const pass = url.includes(sub);
                return okToolOutput(AssertOutput, {
                    pass,
                    detail: pass ? undefined : `URL "${url.slice(0, 200)}" does not contain "${sub}"`
                });
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_assert_text_contains',
        {
            title: 'Assert page text substring',
            description: 'Passes if visible page text contains substring.',
            inputSchema: z.object({
                substring: z.string().min(1),
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                maxChars: z.number().int().min(1000).max(200_000).optional()
            }),
            outputSchema: AssertOutput
        },
        async (args) => {
            try {
                const page = await callExt(
                    bridge,
                    'get_page_text',
                    tf(args, {
                        maxChars: args.maxChars ?? 80_000
                    }),
                    'browser_assert_text_contains'
                );
                const text = String(page['text'] ?? '');
                const sub = args.substring;
                const pass = text.includes(sub);
                return okToolOutput(AssertOutput, {
                    pass,
                    detail: pass ? undefined : `Page text (${text.length} chars) does not contain "${sub}"`
                });
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_debug_snapshot',
        {
            title: 'Debug snapshot bundle',
            description:
                'One-shot debug bundle: current tab, in-viewport structure (with stats/emptyHint), text preview, recent network, optional viewport screenshot. Use when nodes:[] or automation fails.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                includeScreenshot: z.boolean().optional(),
                screenshotFormat: z.enum(['jpeg', 'png']).optional(),
                maxNodes: z.number().int().min(10).max(500).optional(),
                maxTextChars: z.number().int().min(500).max(20_000).optional(),
                maxNetworkEntries: z.number().int().min(1).max(80).optional(),
                includeConsole: z.boolean().optional()
            }),
            outputSchema: DebugSnapshotOutput
        },
        async (args) => {
            try {
                const out = await collectDebugSnapshot(bridge, {
                    tabId: args.tabId,
                    frameId: args.frameId,
                    includeScreenshot: args.includeScreenshot ?? true,
                    screenshotFormat: args.screenshotFormat ?? 'jpeg',
                    maxNodes: args.maxNodes ?? 200,
                    maxTextChars: args.maxTextChars ?? 4000,
                    maxNetworkEntries: args.maxNetworkEntries ?? 30,
                    includeConsole: args.includeConsole ?? false
                });
                return okToolOutput(DebugSnapshotOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );
}
