// SPDX-License-Identifier: Apache-2.0
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import { registerExtendedBrowserTools } from './browserToolsExtras.js';
import { registerCdpTools } from './cdpTools.js';
import { cropAndScale, rememberShot } from './shotUtil.js';
import { isExtensionBackend } from './automationBackend.js';
import { registerWorkflowTools } from './workflowTools.js';
import type { AutomationBackend } from './automationBackend.js';
import { mustConfirmCrossOriginNavigate, mustConfirmTabClose, hostnameOf } from './guardrails.js';
import { callExt, errFromException, errText, okToolOutput, tf } from './toolHelpers.js';
import type { ToolRuntime } from './toolRuntime.js';
import { registerWrappedTool } from './toolRuntime.js';
import {
    AskConfirmationOutput,
    ClickElementOutput,
    CurrentTabOutput,
    FillInputOutput,
    GetPageStructureOutput,
    GetPageTextOutput,
    GetSelectedTextOutput,
    GetTabsOutput,
    GoBackOutput,
    HoverOutput,
    NavigateOutput,
    PressKeyOutput,
    ReloadOutput,
    ScreenshotVisibleOutput,
    ScrollOutput,
    SelectOptionOutput,
    TabActivateOutput,
    TabCloseOutput,
    TabOpenOutput,
    WaitOutput
} from './toolSchemas.js';

export function registerBrowserTools(mcp: McpServer, bridge: AutomationBackend, runtime: ToolRuntime): void {
    runtime.registerSessionTools(mcp);

    registerWrappedTool(mcp, runtime,
        'browser_get_current_tab',
        {
            title: 'Get current tab',
            description:
                'Return title, URL, and tab id for the automation tab (focused https:// tab by default; optional pinned tab in extension). ' +
                'If the tab was closed, returns stale_target_tab. chrome:// pages cannot be scripted — focus an https:// tab first.',
            inputSchema: z.object({}),
            outputSchema: CurrentTabOutput
        },
        async () => {
            try {
                const out = await callExt(bridge, 'get_current_tab', {}, 'browser_get_current_tab');
                return okToolOutput(CurrentTabOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_get_tabs',
        {
            title: 'List tabs',
            description:
                'List open tabs with minimal metadata. Prefer get_current_tab when possible.',
            inputSchema: z.object({
                activeOnly: z.boolean().optional()
            }),
            outputSchema: GetTabsOutput
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'get_tabs',
                    {
                        activeOnly: args.activeOnly ?? false
                    },
                    'browser_get_tabs'
                );
                return okToolOutput(GetTabsOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_navigate',
        {
            title: 'Navigate tab',
            description:
                'Load a URL in the connected tab (http or https only). After this returns, call browser_wait then ' +
                'browser_get_page_text or browser_get_page_structure again — interstitials/bot checks may redirect before the final page. ' +
                'Prefer browser_press_key with Enter to submit search fields after browser_fill_input.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                url: z.string().min(1).describe('Absolute URL, must start with http:// or https://'),
                waitUntil: z
                    .enum(['commit', 'domcontentloaded', 'load'])
                    .optional()
                    .describe(
                        'Managed driver only. commit = return when the response starts (fastest); domcontentloaded (default); load = all resources.'
                    )
            }),
            outputSchema: NavigateOutput,
            annotations: { destructiveHint: true }
        },
        async (args) => {
            try {
                if (mustConfirmCrossOriginNavigate()) {
                    const cur = await callExt(bridge, 'get_current_tab', {}, 'browser_navigate');
                    const nh = hostnameOf(args.url);
                    const oh = hostnameOf(cur['url'] as string | undefined);
                    if (nh && oh && nh !== oh) {
                        const d = await callExt(
                            bridge,
                            'ask_confirmation',
                            {
                                title: 'Cross-origin navigation',
                                summary: `Navigate from ${oh} to ${nh}?`,
                                risk: 'medium',
                                timeoutMs: 120_000
                            },
                            'browser_navigate_confirm',
                            130_000
                        );
                        if ((d as { decision?: string }).decision !== 'approved') {
                            return errText('denied: cross-origin navigation not approved');
                        }
                    }
                }
                const out = await callExt(
                    bridge,
                    'navigate',
                    tf(args, { url: args.url, waitUntil: args.waitUntil }),
                    'browser_navigate'
                );
                return okToolOutput(NavigateOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_get_page_text',
        {
            title: 'Get page text',
            description: 'Extract visible text from the connected tab (truncated to maxChars).',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                maxChars: z.number().int().min(1000).max(500_000).optional(),
                includeFrames: z
                    .boolean()
                    .optional()
                    .describe('Append visible text of iframes (default true).')
            }),
            outputSchema: GetPageTextOutput
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'get_page_text',
                    tf(args, {
                        maxChars: args.maxChars ?? 50_000,
                        includeFrames: args.includeFrames ?? true
                    }),
                    'browser_get_page_text'
                );
                return okToolOutput(GetPageTextOutput, out as Record<string, unknown>);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_get_page_structure',
        {
            title: 'Page structure',
            description:
                'Interactive-element snapshot with stable refs (e1, e2, …). ' +
                'Always take a fresh snapshot after browser_navigate / redirects before click or fill. Do not guess refs from a prior page. ' +
                'Use "hint" and submit button names to pick controls. browser_click_element / browser_fill_input require exact ref strings.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                maxNodes: z.number().int().min(10).max(5000).optional(),
                includeRects: z.boolean().optional(),
                viewportOnly: z
                    .boolean()
                    .optional()
                    .describe(
                        'When true (default), omit off-viewport skip links and mostly hidden controls.'
                    ),
                includeFrames: z
                    .boolean()
                    .optional()
                    .describe(
                        'Include controls inside iframes (default true). Frame refs look like f2.e5; open shadow DOM is always pierced.'
                    )
            }),
            outputSchema: GetPageStructureOutput
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'get_page_structure',
                    tf(args, {
                        maxNodes: args.maxNodes ?? 500,
                        includeRects: args.includeRects ?? true,
                        viewportOnly: args.viewportOnly ?? true,
                        includeFrames: args.includeFrames ?? true
                    }),
                    'browser_get_page_structure'
                );
                return okToolOutput(GetPageStructureOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_click_element',
        {
            title: 'Click element',
            description:
                'Click by ref from the latest browser_get_page_structure (e.g. e2). Refs expire when the page changes; take a fresh snapshot. Do not pass CSS selectors.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                ref: z.string().min(1),
                button: z.enum(['left', 'middle', 'right']).optional()
            }),
            outputSchema: ClickElementOutput,
            annotations: { destructiveHint: true }
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'click_element',
                    tf(args, {
                        ref: args.ref,
                        button: args.button ?? 'left'
                    }),
                    'browser_click_element'
                );
                return okToolOutput(ClickElementOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_fill_input',
        {
            title: 'Fill input',
            description:
                'Set value on input/textarea/contenteditable by ref from browser_get_page_structure (e.g. e5). ' +
                'Contenteditable uses beforeinput+insertText (typingMode char by default). ' +
                'Result includes submitStillDisabled when a submit-like button stays disabled. Re-snapshot after navigation.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                ref: z.string().min(1),
                value: z.string(),
                clearFirst: z.boolean().optional(),
                typingMode: z
                    .enum(['char', 'bulk'])
                    .optional()
                    .describe(
                        'Contenteditable only: char (default) fires beforeinput per character; bulk is one insertText.'
                    )
            }),
            outputSchema: FillInputOutput,
            annotations: { destructiveHint: true }
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'fill_input',
                    tf(args, {
                        ref: args.ref,
                        value: args.value,
                        clearFirst: args.clearFirst ?? true,
                        typingMode: args.typingMode
                    }),
                    'browser_fill_input'
                );
                return okToolOutput(FillInputOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_screenshot_visible',
        {
            title: 'Screenshot viewport',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                format: z.enum(['png', 'jpeg']).optional(),
                quality: z.number().int().min(40).max(95).optional(),
                maxWidth: z.number().int().min(200).max(4096).optional(),
                mode: z
                    .enum(['auto', 'visible', 'cdp'])
                    .optional()
                    .describe(
                        'auto (default): fast tab capture if the tab is active in a focused window, otherwise DevTools capture (works hidden). visible: force tab capture (focuses the window). cdp: force DevTools capture.'
                    ),
                fullPage: z.boolean().optional().describe('Capture the whole scrollable page (DevTools capture, up to 16000px).'),
                region: z
                    .object({ x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive() })
                    .optional()
                    .describe('Crop to this region, in page (CSS) pixels, e.g. to read a small number or timer.'),
                scale: z.number().min(0.25).max(6).optional().describe('Enlarge (or shrink) the result, e.g. 3 to read small text.'),
                restoreWindow: z
                    .boolean()
                    .optional()
                    .describe('If the tab is in a minimized window: restore it briefly (unfocused), capture, then minimize it again.')
            }),
            description:
                'Capture the page as a base64 image (JPEG or PNG). Works even when the window is hidden or covered (DevTools capture); ' +
                'fullPage captures beyond the viewport.',
            outputSchema: ScreenshotVisibleOutput
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'screenshot_visible',
                    tf(args, {
                        format: args.format ?? 'jpeg',
                        quality: args.quality ?? 80,
                        maxWidth: args.maxWidth ?? 1280,
                        mode: args.mode ?? 'auto',
                        fullPage: args.fullPage === true,
                        restoreWindow: args.restoreWindow === true
                    }),
                    'browser_screenshot_visible'
                );
                const baseScale = typeof out['imageScale'] === 'number' ? (out['imageScale'] as number) : 1;
                if ((args.region || (args.scale && args.scale !== 1)) && typeof out['dataBase64'] === 'string') {
                    const c = await cropAndScale(out['dataBase64'] as string, baseScale, args.region, args.scale ?? 1);
                    out['dataBase64'] = c.dataBase64;
                    out['mimeType'] = c.mimeType;
                    out['imageScale'] = c.imageScale;
                    out['regionOrigin'] = { x: c.originX, y: c.originY };
                    rememberShot(args.tabId, { imageScale: c.imageScale, originX: c.originX, originY: c.originY });
                } else {
                    rememberShot(args.tabId, { imageScale: baseScale, originX: 0, originY: 0 });
                }
                out['howToClick'] =
                    'Coordinates in this image are image pixels. Page (CSS) pixels = image pixels / imageScale + regionOrigin. browser_click_at with onShot:true does this for you.';
                return okToolOutput(ScreenshotVisibleOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_get_selected_text',
        {
            title: 'Selected text',
            description: 'Return the current text selection in the page.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional()
            }),
            outputSchema: GetSelectedTextOutput
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'get_selected_text',
                    tf(args, {}),
                    'browser_get_selected_text'
                );
                return okToolOutput(GetSelectedTextOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_wait',
        {
            title: 'Wait',
            description: 'Wait for a bounded time (time) in the extension.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                ms: z.number().int().min(0).max(30_000).optional(),
                until: z.enum(['time', 'navigation_idle']).optional()
            }),
            outputSchema: WaitOutput
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'wait',
                    {
                        tabId: args.tabId,
                        ms: args.ms ?? 500,
                        until: args.until ?? 'time'
                    },
                    'browser_wait'
                );
                return okToolOutput(WaitOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_ask_confirmation',
        {
            title: 'Ask user confirmation',
            description:
                'Show an approval UI in the browser for a sensitive action. Blocks until approve/deny or timeout.',
            inputSchema: z.object({
                title: z.string().max(120),
                summary: z.string().max(4000),
                risk: z.enum(['low', 'medium', 'high']),
                suggestedAction: z.string().max(500).optional(),
                timeoutMs: z.number().int().min(5000).max(600_000).optional()
            }),
            outputSchema: AskConfirmationOutput,
            annotations: { destructiveHint: false }
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'ask_confirmation',
                    {
                        title: args.title,
                        summary: args.summary,
                        risk: args.risk,
                        suggestedAction: args.suggestedAction,
                        timeoutMs: args.timeoutMs ?? 120_000
                    },
                    'browser_ask_confirmation'
                );
                return okToolOutput(AskConfirmationOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_press_key',
        {
            title: 'Press key',
            description:
                'Dispatch key events on the focused element or on ref from browser_get_page_structure. ' +
                'Use key "Enter" to submit forms after fill, "Escape" to dismiss dialogs, "Tab" to move focus.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                ref: z.string().optional().describe('Optional; snapshot ref to focus before key'),
                key: z.string().min(1).describe('e.g. Enter, Escape, Tab, or a single character'),
                code: z.string().optional(),
                ctrlKey: z.boolean().optional(),
                shiftKey: z.boolean().optional(),
                altKey: z.boolean().optional(),
                metaKey: z.boolean().optional()
            }),
            outputSchema: PressKeyOutput,
            annotations: { destructiveHint: true }
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'press_key',
                    tf(args, {
                        ref: args.ref,
                        key: args.key,
                        code: args.code,
                        ctrlKey: args.ctrlKey,
                        shiftKey: args.shiftKey,
                        altKey: args.altKey,
                        metaKey: args.metaKey
                    }),
                    'browser_press_key'
                );
                return okToolOutput(PressKeyOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_scroll',
        {
            title: 'Scroll page or element',
            description:
                'Either scroll_into_view for a ref, or scroll the window by direction (up/down/left/right) or deltaX/deltaY.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                ref: z.string().optional(),
                direction: z.enum(['up', 'down', 'left', 'right']).optional(),
                amount: z.number().min(0.1).max(3).optional(),
                deltaX: z.number().optional(),
                deltaY: z.number().optional(),
                block: z.enum(['start', 'center', 'end', 'nearest']).optional(),
                inline: z.enum(['start', 'center', 'end', 'nearest']).optional(),
                smooth: z.boolean().optional()
            }),
            outputSchema: ScrollOutput
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'scroll',
                    tf(args, {
                        ref: args.ref,
                        direction: args.direction,
                        amount: args.amount,
                        deltaX: args.deltaX,
                        deltaY: args.deltaY,
                        block: args.block,
                        inline: args.inline,
                        smooth: args.smooth
                    }),
                    'browser_scroll'
                );
                return okToolOutput(ScrollOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_select_option',
        {
            title: 'Select dropdown option',
            description:
                'Set value on a <select> by ref. by=value sets option value; by=label matches visible text; by=index sets selectedIndex.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                ref: z.string().min(1),
                by: z.enum(['value', 'label', 'index']).optional(),
                value: z.union([z.string(), z.number()]).describe('Option value, label text, or index')
            }),
            outputSchema: SelectOptionOutput,
            annotations: { destructiveHint: true }
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'select_option',
                    tf(args, {
                        ref: args.ref,
                        by: args.by ?? 'value',
                        value: args.value
                    }),
                    'browser_select_option'
                );
                return okToolOutput(SelectOptionOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_hover',
        {
            title: 'Hover element',
            description:
                'Dispatch pointer/mouse over events on ref (menus, tooltips). Take ref from browser_get_page_structure.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                ref: z.string().min(1)
            }),
            outputSchema: HoverOutput,
            annotations: { destructiveHint: false }
        },
        async (args) => {
            try {
                const out = await callExt(bridge, 'hover', tf(args, { ref: args.ref }), 'browser_hover');
                return okToolOutput(HoverOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_go_back',
        {
            title: 'History back',
            description: 'chrome.tabs.goBack on the target tab (fails if no history entry).',
            inputSchema: z.object({ tabId: z.number().int().optional() }),
            outputSchema: GoBackOutput,
            annotations: { destructiveHint: true }
        },
        async (args) => {
            try {
                const out = await callExt(bridge, 'go_back', { tabId: args.tabId }, 'browser_go_back');
                return okToolOutput(GoBackOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_reload',
        {
            title: 'Reload tab',
            description: 'Reload the target tab; optional bypassCache.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                bypassCache: z.boolean().optional()
            }),
            outputSchema: ReloadOutput,
            annotations: { destructiveHint: true }
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'reload',
                    { tabId: args.tabId, bypassCache: args.bypassCache },
                    'browser_reload'
                );
                return okToolOutput(ReloadOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_tab_open',
        {
            title: 'Open new tab',
            description:
                'Create a tab (about:blank if url omitted). With use:true the new tab also becomes this agent\'s default tab, so following calls act on it without a tabId.',
            inputSchema: z.object({
                url: z.string().optional(),
                active: z.boolean().optional(),
                use: z.boolean().optional().describe('Make the new tab the default tab for following calls.')
            }),
            outputSchema: TabOpenOutput
        },
        async (args) => {
            try {
                const out = await callExt(
                    bridge,
                    'tab_open',
                    { url: args.url, active: args.active },
                    'browser_tab_open'
                );
                if (args.use === true && isExtensionBackend(bridge) && typeof out['tabId'] === 'number') {
                    bridge.setDefaultTab(out['tabId']);
                }
                return okToolOutput(TabOpenOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_tab_close',
        {
            title: 'Close tab',
            description:
                'Remove tab by tabId, or close extension target tab if tabId omitted.',
            inputSchema: z.object({
                tabId: z.number().int().optional()
            }),
            outputSchema: TabCloseOutput,
            annotations: { destructiveHint: true }
        },
        async (args) => {
            try {
                if (mustConfirmTabClose()) {
                    const d = await callExt(
                        bridge,
                        'ask_confirmation',
                        {
                            title: 'Close tab',
                            summary: 'Close the target browser tab?',
                            risk: 'medium',
                            timeoutMs: 120_000
                        },
                        'browser_tab_close_confirm',
                        130_000
                    );
                    if ((d as { decision?: string }).decision !== 'approved') {
                        return errText('denied: tab close not approved');
                    }
                }
                const out = await callExt(bridge, 'tab_close', tf(args, {}), 'browser_tab_close');
                return okToolOutput(TabCloseOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_tab_activate',
        {
            title: 'Activate tab',
            description: 'Focus window and activate extension target tab or tabId if provided.',
            inputSchema: z.object({
                tabId: z.number().int().optional()
            }),
            outputSchema: TabActivateOutput
        },
        async (args) => {
            try {
                const out = await callExt(bridge, 'tab_activate', tf(args, {}), 'browser_tab_activate');
                return okToolOutput(TabActivateOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerExtendedBrowserTools(mcp, bridge, runtime);
    registerCdpTools(mcp, bridge, runtime);
    registerWorkflowTools(mcp, bridge, runtime);
}
