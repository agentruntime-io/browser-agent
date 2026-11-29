// SPDX-License-Identifier: Apache-2.0
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import { isExtensionBackend, type AutomationBackend } from './automationBackend.js';
import { saveRecording, type RecordedFrame } from './recorder.js';
import { fingerprint, fingerprintDiff, imageToPage, recallShot, writeAudit, type Region } from './shotUtil.js';
import type { ToolRuntime } from './toolRuntime.js';
import { registerWrappedTool } from './toolRuntime.js';
import { callExt, errFromException, errText, okToolOutput, tf } from './toolHelpers.js';

/**
 * Emulation, mouse input, recording, clipboard and window tools. Most work without the debugger permission (no Chrome
 * bar); dark-mode emulation, hidden-tab/full-page screenshots, trusted mouse events and smooth recording need the user to
 * enable DevTools features in the extension popup. Requires extension >= 0.3.0.
 */

const Loose = z.object({}).passthrough();
const tabIdArg = z.number().int().optional().describe('Optional; defaults to the connected tab.');

export function registerCdpTools(mcp: McpServer, bridge: AutomationBackend, runtime: ToolRuntime): void {
    const simple = (
        name: string,
        title: string,
        description: string,
        method: string,
        inputSchema: z.ZodType,
        build: (args: any) => Record<string, unknown>,
        annotations?: Record<string, unknown>,
        deadlineMs = 60_000
    ) =>
        registerWrappedTool(
            mcp,
            runtime,
            name,
            { title, description, inputSchema, outputSchema: Loose, ...(annotations ? { annotations } : {}) },
            async (args: any) => {
                try {
                    const out = await callExt(bridge, method, build(args), name, deadlineMs);
                    return okToolOutput(Loose, out);
                } catch (e) {
                    return errFromException(e);
                }
            }
        );

    // ---- Chrome profiles (one extension install per profile) ----------------------------------
    registerWrappedTool(
        mcp,
        runtime,
        'browser_profiles',
        {
            title: 'List connected Chrome profiles',
            description:
                'Each Chrome profile that has the extension connects separately (label set in the extension popup). Lists them and says which one receives tool calls. ' +
                'Tab and window ids belong to one profile. Use browser_use_profile to switch (for example one profile signed in as account A, another as account B).',
            inputSchema: z.object({}),
            outputSchema: Loose
        },
        async () => {
            if (!isExtensionBackend(bridge)) {
                return errText('Profiles exist only with the Chrome extension driver.');
            }
            return okToolOutput(Loose, { profiles: bridge.listProfiles() });
        }
    );
    registerWrappedTool(
        mcp,
        runtime,
        'browser_use_profile',
        {
            title: 'Choose the Chrome profile for later calls',
            description:
                'Route all following browser_* calls to the Chrome profile with this label (or id prefix). Pass an empty string to go back to the default ' +
                '(earliest connected). Call browser_get_tabs afterwards: tab ids differ per profile.',
            inputSchema: z.object({ profile: z.string().describe('Profile label or id prefix; empty string clears the choice.') }),
            outputSchema: Loose
        },
        async (args: any) => {
            if (!isExtensionBackend(bridge)) {
                return errText('Profiles exist only with the Chrome extension driver.');
            }
            try {
                const p = bridge.selectProfile(args.profile === '' ? null : args.profile);
                return okToolOutput(Loose, { selected: p, profiles: bridge.listProfiles() });
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    // ---- default tab per agent ------------------------------------------------------------------
    registerWrappedTool(
        mcp,
        runtime,
        'browser_use_tab',
        {
            title: 'Choose the tab for following calls',
            description:
                'Set this agent\'s default tab: calls that give no tabId act on it. Pick by tabId, or by match = text found in the tab URL or title ' +
                '(for example "billing" or "console.agentruntime.io/billing"). If several tabs match, the active one wins, otherwise the call fails and lists the candidates. ' +
                'clear:true removes the choice (the extension popup\'s active/pinned tab applies again). To open a fresh tab and use it, call browser_tab_open with use:true.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                match: z.string().min(1).optional().describe('Substring of the tab URL or title (case-insensitive).'),
                clear: z.boolean().optional()
            }),
            outputSchema: Loose
        },
        async (args: any) => {
            if (!isExtensionBackend(bridge)) {
                return errText('Default tabs exist only with the Chrome extension driver.');
            }
            try {
                if (args.clear === true) {
                    bridge.setDefaultTab(null);
                    return okToolOutput(Loose, { cleared: true });
                }
                if (args.tabId === undefined && !args.match) {
                    return errText('Give tabId, match, or clear:true.');
                }
                const out = (await callExt(bridge, 'get_tabs', {}, 'browser_use_tab')) as {
                    tabs?: { tabId: number; title?: string; url?: string; active?: boolean }[];
                };
                const all = out.tabs ?? [];
                const normal = (t: { url?: string }) => !/^(chrome|chrome-extension|edge|about|devtools):/i.test(t.url ?? '');
                let hits = all;
                if (args.tabId !== undefined) {
                    hits = all.filter((t) => t.tabId === args.tabId);
                } else {
                    const m = String(args.match).toLowerCase();
                    hits = all.filter((t) => normal(t) && ((t.url ?? '').toLowerCase().includes(m) || (t.title ?? '').toLowerCase().includes(m)));
                    if (hits.length > 1) {
                        const act = hits.filter((t) => t.active);
                        if (act.length === 1) {
                            hits = act;
                        }
                    }
                }
                if (hits.length === 0) {
                    return errText(`No open tab matches ${args.tabId !== undefined ? `id ${args.tabId}` : `"${args.match}"`}. Use browser_get_tabs to see tabs, or browser_tab_open with use:true.`);
                }
                if (hits.length > 1) {
                    const list = hits.slice(0, 8).map((t) => `#${t.tabId} ${(t.title ?? '').slice(0, 50)} - ${(t.url ?? '').slice(0, 70)}`).join('; ');
                    return errText(`${hits.length} tabs match "${args.match}": ${list}. Narrow the match text or pass tabId.`);
                }
                bridge.setDefaultTab(hits[0]!.tabId);
                return okToolOutput(Loose, { tab: hits[0], default: true });
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    // ---- emulation --------------------------------------------------------------------------
    simple(
        'browser_set_viewport',
        'Emulate phone / tablet / custom viewport',
        'Resize the page viewport via DevTools emulation (works in any window). preset: mobile (375x812, touch, mobile UA), ' +
            'mobile-small (320x568), tablet (768x1024), laptop (1366x768), desktop (1568x772) — or give width and height. ' +
            'Default (no Chrome debugging bar): the layout width is emulated by page zoom, so touch, mobile user agent and pixel ratio are not emulated and the window must be narrow enough. ' +
            'With DevTools features enabled in the extension popup it is a true device emulation (shows the bar). Stays active until browser_reset_emulation.',
        'set_viewport',
        z.object({
            tabId: tabIdArg,
            preset: z.enum(['mobile', 'mobile-small', 'tablet', 'laptop', 'desktop']).optional(),
            width: z.number().int().min(200).max(4000).optional(),
            height: z.number().int().min(200).max(4000).optional(),
            deviceScaleFactor: z.number().min(1).max(4).optional(),
            mobile: z.boolean().optional().describe('Touch + mobile user agent. Defaults from the preset (engine cdp only).'),
            engine: z.enum(['auto', 'cdp']).optional().describe('auto (default): no Chrome debugging bar. cdp: true DevTools behaviour (asks to allow DevTools once; the bar shows during the call).'),
        }),
        (a) => ({ tabId: a.tabId, preset: a.preset, width: a.width, height: a.height, deviceScaleFactor: a.deviceScaleFactor, mobile: a.mobile, engine: a.engine })
    );

    simple(
        'browser_set_color_scheme',
        'Emulate light or dark mode',
        'Override prefers-color-scheme for the tab (light, dark, or none). REQUIRES DevTools features enabled in the extension popup (shows the Chrome debugging bar); otherwise returns cdp_not_enabled, so change the app own theme setting instead.',
        'set_color_scheme',
        z.object({ tabId: tabIdArg, scheme: z.enum(['light', 'dark', 'none']) }),
        (a) => ({ tabId: a.tabId, scheme: a.scheme })
    );

    simple(
        'browser_reset_emulation',
        'Clear viewport and color-scheme emulation',
        'Remove viewport, touch, user-agent and color-scheme overrides and release the debugger on the tab.',
        'reset_emulation',
        z.object({ tabId: tabIdArg }),
        (a) => ({ tabId: a.tabId })
    );

    // ---- pointer ----------------------------------------------------------------------------
    const pointerArgs = z.object({
        tabId: tabIdArg,
        frameId: z.number().int().optional(),
        ref: z.string().optional().describe('Element ref from browser_snapshot (e.g. @e3). Or give x and y.'),
        x: z.number().optional().describe('Viewport X in CSS pixels (alternative to ref).'),
        y: z.number().optional().describe('Viewport Y in CSS pixels (alternative to ref).'),
        holdMs: z.number().int().min(0).max(30_000).optional().describe('Hold before releasing / moving on.'),
        engine: z.enum(['auto', 'cdp']).optional().describe('auto (default): no Chrome debugging bar. cdp: true DevTools behaviour (asks to allow DevTools once; the bar shows during the call).'),
    });
    const needTarget = (a: { ref?: string; x?: number; y?: number }) => {
        if (a.ref == null && (a.x == null || a.y == null)) {
            throw new Error('Give ref, or both x and y.');
        }
    };
    const pointerTool = (name: string, title: string, description: string, action: string) =>
        registerWrappedTool(
            mcp,
            runtime,
            name,
            { title, description, inputSchema: pointerArgs, outputSchema: Loose, annotations: { destructiveHint: true } },
            async (args: any) => {
                try {
                    needTarget(args);
                    const out = await callExt(
                        bridge,
                        'pointer',
                        tf(args, { action, ref: args.ref, x: args.x, y: args.y, holdMs: args.holdMs, engine: args.engine }),
                        name
                    );
                    return okToolOutput(Loose, out);
                } catch (e) {
                    return args && (args.ref == null && (args.x == null || args.y == null))
                        ? errText('Give ref, or both x and y.')
                        : errFromException(e);
                }
            }
        );
    pointerTool('browser_mouse_move', 'Move mouse (and hold)', 'Move the real mouse pointer to a ref or x,y. holdMs keeps it there (tooltips, hover menus).', 'move');
    pointerTool('browser_double_click', 'Double-click', 'Real double-click (two press/release pairs with clickCount 1 and 2) on a ref or x,y.', 'double_click');
    pointerTool('browser_right_click', 'Right-click', 'Real right-click that opens the page context menu handlers (contextmenu event) on a ref or x,y.', 'right_click');

    registerWrappedTool(
        mcp,
        runtime,
        'browser_drag',
        {
            title: 'Drag and drop (mouse)',
            description:
                'Press at the start (ref or x,y), move in steps, release at the end (toRef or toX,toY). For canvases, sortable lists, sliders. ' +
                'HTML5 drag-and-drop with dataTransfer may need holdMs ~150.',
            inputSchema: z.object({
                tabId: tabIdArg,
                frameId: z.number().int().optional(),
                ref: z.string().optional(),
                x: z.number().optional(),
                y: z.number().optional(),
                toRef: z.string().optional(),
                toX: z.number().optional(),
                toY: z.number().optional(),
                steps: z.number().int().min(2).max(60).optional(),
                holdMs: z.number().int().min(0).max(30_000).optional(),
                engine: z.enum(['auto', 'cdp']).optional().describe('auto (default): no Chrome debugging bar. cdp: true DevTools behaviour (asks to allow DevTools once; the bar shows during the call).'),
            }),
            outputSchema: Loose,
            annotations: { destructiveHint: true }
        },
        async (args: any) => {
            try {
                needTarget(args);
                if (args.toRef == null && (args.toX == null || args.toY == null)) {
                    return errText('Give toRef, or both toX and toY.');
                }
                const out = await callExt(
                    bridge,
                    'pointer',
                    tf(args, {
                        action: 'drag',
                        ref: args.ref,
                        x: args.x,
                        y: args.y,
                        toRef: args.toRef,
                        toX: args.toX,
                        toY: args.toY,
                        steps: args.steps,
                        holdMs: args.holdMs,
                        engine: args.engine
                    }),
                    'browser_drag'
                );
                return okToolOutput(Loose, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    // ---- click and wheel at coordinates (canvas apps, games) -----------------------------------------
    const regionSchema = z.object({ x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive() });
    const engineArg = z
        .enum(['auto', 'cdp'])
        .optional()
        .describe(
            'auto (default): untrusted page events, no Chrome debugging bar. Some canvases and games ignore them. cdp: trusted mouse input through DevTools; ' +
                'the user must allow DevTools access first (an Allow window opens once, or the popup switch), and Chrome shows its debugging bar during the call.'
        );

    const grab = async (args: any, name: string): Promise<{ data: string; scale: number } | null> => {
        const out = await callExt(bridge, 'screenshot_visible', tf(args, { format: 'jpeg', quality: 70, mode: 'auto' }), name);
        return typeof out['dataBase64'] === 'string'
            ? { data: out['dataBase64'] as string, scale: typeof out['imageScale'] === 'number' ? (out['imageScale'] as number) : 1 }
            : null;
    };

    registerWrappedTool(
        mcp,
        runtime,
        'browser_click_at',
        {
            title: 'Click at coordinates',
            description:
                'Single click (left or right, optional hold) at x,y for pages with no clickable elements to refer to, such as canvases and games. ' +
                'Coordinates are page (CSS) pixels by default. With onShot:true they are pixel positions in the LAST browser_screenshot_visible image of this tab ' +
                '(cropped or enlarged shots are handled), so you can read a position straight off the picture. ' +
                'audit:true saves a before and an after screenshot and a log line under ~/.ar_browser/audit/ for every click. engine:"cdp" gives a trusted click but needs the user to allow DevTools access.',
            inputSchema: z.object({
                tabId: tabIdArg,
                x: z.number(),
                y: z.number(),
                button: z.enum(['left', 'right']).optional(),
                holdMs: z.number().int().min(0).max(30_000).optional(),
                onShot: z.boolean().optional().describe('x,y are pixels in the last screenshot of this tab.'),
                audit: z.boolean().optional().describe('Save before/after screenshots and a log line for this click.'),
                settleMs: z.number().int().min(0).max(5000).optional().describe('Wait this long before the "after" screenshot (default 700).'),
                engine: engineArg
            }),
            outputSchema: Loose,
            annotations: { destructiveHint: true }
        },
        async (args: any) => {
            try {
                let { x, y } = args as { x: number; y: number };
                if (args.onShot === true) {
                    const info = recallShot(args.tabId);
                    if (!info) {
                        return errText('No earlier screenshot to read coordinates from. Take browser_screenshot_visible first, or pass page coordinates.');
                    }
                    ({ x, y } = imageToPage(info, x, y));
                }
                const before = args.audit ? await grab(args, 'browser_click_at') : null;
                const out = await callExt(
                    bridge,
                    'pointer',
                    tf(args, { action: args.button === 'right' ? 'right_click' : 'click', x, y, holdMs: args.holdMs, engine: args.engine }),
                    'browser_click_at'
                );
                const res: Record<string, unknown> = { ...out, pageX: Math.round(x * 10) / 10, pageY: Math.round(y * 10) / 10 };
                if (args.audit) {
                    await new Promise((r) => setTimeout(r, args.settleMs ?? 700));
                    const after = await grab(args, 'browser_click_at');
                    res['audit'] = writeAudit(
                        { tool: 'browser_click_at', tabId: args.tabId ?? null, pageX: x, pageY: y, button: args.button ?? 'left', engine: args.engine ?? 'auto', onShot: args.onShot === true },
                        before?.data,
                        after?.data
                    );
                }
                return okToolOutput(Loose, res);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(
        mcp,
        runtime,
        'browser_wheel',
        {
            title: 'Mouse wheel at a point',
            description:
                'Scroll the mouse wheel at x,y (page CSS pixels, or onShot:true for pixels in the last screenshot). Works on canvases and maps that have no element to scroll. ' +
                'deltaY positive scrolls down. engine:"cdp" sends a trusted wheel event (user must allow DevTools access).',
            inputSchema: z.object({
                tabId: tabIdArg,
                x: z.number(),
                y: z.number(),
                deltaY: z.number().optional(),
                deltaX: z.number().optional(),
                onShot: z.boolean().optional(),
                engine: engineArg
            }),
            outputSchema: Loose
        },
        async (args: any) => {
            try {
                let { x, y } = args as { x: number; y: number };
                if (args.onShot === true) {
                    const info = recallShot(args.tabId);
                    if (!info) {
                        return errText('No earlier screenshot to read coordinates from. Take browser_screenshot_visible first.');
                    }
                    ({ x, y } = imageToPage(info, x, y));
                }
                const out = await callExt(
                    bridge,
                    'pointer',
                    tf(args, { action: 'wheel', x, y, deltaX: args.deltaX ?? 0, deltaY: args.deltaY ?? 0, engine: args.engine }),
                    'browser_wheel'
                );
                return okToolOutput(Loose, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(
        mcp,
        runtime,
        'browser_wait_change',
        {
            title: 'Wait until the screen changes or settles',
            description:
                'Takes screenshots every ~0.7 s and compares them. mode "settle" (default) returns when the screen stopped changing (animations finished); ' +
                'mode "change" returns when it differs from now (something appeared after a click). Optional region (page pixels) to watch only part of the page. ' +
                'Use after browser_click_at on canvases and games.',
            inputSchema: z.object({
                tabId: tabIdArg,
                mode: z.enum(['settle', 'change']).optional(),
                timeoutMs: z.number().int().min(1000).max(60_000).optional(),
                intervalMs: z.number().int().min(600).max(5000).optional(),
                threshold: z.number().min(0.05).max(50).optional().describe('Percent difference that counts as a change (default 0.8).'),
                region: regionSchema.optional()
            }),
            outputSchema: Loose
        },
        async (args: any) => {
            try {
                const mode = args.mode ?? 'settle';
                const timeout = args.timeoutMs ?? 8000;
                const interval = args.intervalMs ?? 700;
                const threshold = args.threshold ?? 0.8;
                const t0 = Date.now();
                const first = await grab(args, 'browser_wait_change');
                if (!first) {
                    return errText('Could not take a screenshot to compare.');
                }
                let prev = await fingerprint(first.data, first.scale, args.region as Region | undefined);
                const base = prev;
                let shots = 1;
                let quiet = 0;
                let lastDiff = 0;
                while (Date.now() - t0 < timeout) {
                    await new Promise((r) => setTimeout(r, interval));
                    const cur = await grab(args, 'browser_wait_change');
                    if (!cur) {
                        continue;
                    }
                    shots += 1;
                    const fp = await fingerprint(cur.data, cur.scale, args.region as Region | undefined);
                    if (mode === 'change') {
                        lastDiff = fingerprintDiff(base, fp);
                        if (lastDiff > threshold) {
                            return okToolOutput(Loose, { changed: true, waitedMs: Date.now() - t0, diffPercent: Number(lastDiff.toFixed(2)), shots });
                        }
                    } else {
                        lastDiff = fingerprintDiff(prev, fp);
                        quiet = lastDiff <= threshold ? quiet + 1 : 0;
                        if (quiet >= 2) {
                            return okToolOutput(Loose, { settled: true, waitedMs: Date.now() - t0, diffPercent: Number(lastDiff.toFixed(2)), shots });
                        }
                        prev = fp;
                    }
                }
                return okToolOutput(Loose, {
                    [mode === 'change' ? 'changed' : 'settled']: false,
                    timedOut: true,
                    waitedMs: Date.now() - t0,
                    diffPercent: Number(lastDiff.toFixed(2)),
                    shots
                });
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    // ---- clipboard --------------------------------------------------------------------------
    simple(
        'browser_clipboard_read',
        'Read clipboard text',
        'Read the system clipboard as text through the page (permission granted over DevTools). Use after clicking a Copy button.',
        'clipboard_read',
        z.object({ tabId: tabIdArg }),
        (a) => ({ tabId: a.tabId })
    );
    simple(
        'browser_clipboard_write',
        'Write clipboard text',
        'Put text on the system clipboard, then paste it with browser_press_key (ctrl+v) if needed.',
        'clipboard_write',
        z.object({ tabId: tabIdArg, text: z.string().max(100_000) }),
        (a) => ({ tabId: a.tabId, text: a.text }),
        { destructiveHint: true }
    );

    // ---- recording --------------------------------------------------------------------------
    simple(
        'browser_record_start',
        'Start screen recording of the tab',
        'Start a DevTools screencast of the tab (works with the window hidden). Frames are captured whenever the page repaints; ' +
            'stop with browser_record_stop to get an MP4 (and optional GIF) on disk. Max ~900 frames.',
        'record_start',
        z.object({
            tabId: tabIdArg,
            maxWidth: z.number().int().min(320).max(1920).optional(),
            quality: z.number().int().min(30).max(95).optional(),
            engine: z.enum(['auto', 'cdp']).optional().describe('auto (default): no Chrome debugging bar. cdp: true DevTools behaviour (asks to allow DevTools once; the bar shows during the call).'),
        }),
        (a) => ({ tabId: a.tabId, maxWidth: a.maxWidth, quality: a.quality, engine: a.engine })
    );

    registerWrappedTool(
        mcp,
        runtime,
        'browser_record_stop',
        {
            title: 'Stop recording and save MP4',
            description:
                'Stop the screencast, pull the frames, and encode <name>.mp4 (and <name>.gif if gif=true) with ffmpeg under ' +
                '~/.ar_browser/recordings/<name>/. Returns the file paths.',
            inputSchema: z.object({
                tabId: tabIdArg,
                name: z.string().max(60).optional().describe('File name stem, letters/digits/-_ only.'),
                gif: z.boolean().optional(),
                outDir: z.string().optional().describe('Absolute folder to write into instead of ~/.ar_browser/recordings.')
            }),
            outputSchema: Loose
        },
        async (args: any) => {
            try {
                const stop = (await callExt(bridge, 'record_stop', tf(args, {}), 'browser_record_stop')) as {
                    frameCount: number;
                };
                const frames: RecordedFrame[] = [];
                const CHUNK = 10;
                for (let from = 0; from < stop.frameCount; from += CHUNK) {
                    const r = (await callExt(
                        bridge,
                        'record_fetch',
                        tf(args, { from, count: CHUNK }),
                        'browser_record_stop',
                        120_000
                    )) as { frames: RecordedFrame[] };
                    frames.push(...r.frames);
                }
                await callExt(bridge, 'record_discard', tf(args, {}), 'browser_record_stop').catch(() => undefined);
                const saved = await saveRecording(frames, { name: args.name, gif: args.gif, outDir: args.outDir });
                return okToolOutput(Loose, saved);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    // ---- windows ----------------------------------------------------------------------------
    simple(
        'browser_window_list',
        'List browser windows',
        'List Chrome windows with size, state, focus and their tabs. Use to find which window is the one the user is looking at.',
        'window_list',
        z.object({}),
        () => ({})
    );
    simple(
        'browser_window_open',
        'Open a new browser window',
        'Open a dedicated window (optionally sized) and return its first tab id. Pass that tabId to other tools. ' +
            'Good for clean recordings: a fresh window with a fixed size.',
        'window_open',
        z.object({
            url: z.string().optional(),
            width: z.number().int().min(200).max(4000).optional(),
            height: z.number().int().min(200).max(4000).optional(),
            left: z.number().int().optional(),
            top: z.number().int().optional(),
            focused: z.boolean().optional(),
            popup: z.boolean().optional().describe('Chrome-less popup window.')
        }),
        (a) => ({ ...a })
    );
    simple(
        'browser_window_resize',
        'Resize or move a window',
        'Set a window size/position or state (normal, maximized, minimized, fullscreen).',
        'window_resize',
        z.object({
            windowId: z.number().int(),
            width: z.number().int().min(200).max(4000).optional(),
            height: z.number().int().min(200).max(4000).optional(),
            left: z.number().int().optional(),
            top: z.number().int().optional(),
            state: z.enum(['normal', 'maximized', 'minimized', 'fullscreen']).optional()
        }),
        (a) => ({ ...a })
    );
    simple(
        'browser_window_focus',
        'Bring a window to the front',
        'Focus a window by id and flash its taskbar button.',
        'window_focus',
        z.object({ windowId: z.number().int() }),
        (a) => ({ windowId: a.windowId })
    );
}
