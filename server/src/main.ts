// SPDX-License-Identifier: Apache-2.0
import './envCompat.js'; // keep first: maps old BROWSER_AUTOMATION_* names before other modules read env
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
    managedHeadlessFromEnv,
    resolveDriverMode,
    type AutomationBackend
} from './automationBackend.js';
import { ExtensionBridge, getDefaultPortFromEnv } from './bridge.js';
import { bridgeTokenPath, loadOrCreateBridgeToken } from './bridgeToken.js';
import { ManagedBrowserBridge } from './managedBridge.js';
import { registerBrowserTools } from './tools.js';
import { policyTiersAppendix } from './policyTiers.js';
import { skillsInstructionsAppendix } from './skillsInstructions.js';
import { bootstrapArBrowserAssets } from './arBrowserPaths.js';
import { ToolRuntime } from './toolRuntime.js';

function parseArgs(): { port: number; insecure: boolean; managed: boolean } {
    const argv = process.argv.slice(2);
    let insecure = false;
    let managed = resolveDriverMode() === 'managed';
    const rest: string[] = [];
    for (const a of argv) {
        if (a === '--insecure-no-token') {
            insecure = true;
        } else if (a === '--managed') {
            managed = true;
        } else {
            rest.push(a);
        }
    }
    const port = rest[0] ? parseInt(rest[0]!, 10) : getDefaultPortFromEnv();
    return {
        port: Number.isFinite(port) && port > 0 ? port : getDefaultPortFromEnv(),
        insecure,
        managed
    };
}

function managedInstructions(): string {
    return (
        'Managed Playwright Chromium (BROWSER_AGENT_DRIVER=managed). No Chrome extension — spin-up headless/headed browser. ' +
        'Set BROWSER_AGENT_HEADED=1 for visible window. Prefer browser_snapshot (compact text with @e1 refs; includes iframes + shadow DOM; flags captchas). browser_downloads lists downloaded files. ' +
        'Not your user profile — use extension driver for logged-in Chrome. '
    );
}

async function main(): Promise<void> {
    const { port, insecure, managed } = parseArgs();
    bootstrapArBrowserAssets();

    let backend: AutomationBackend;
    if (managed) {
        // The "one navigate until evidence" gate exists because extension navigations are fire-and-forget and
        // race. Playwright's goto() is awaited, so the gate only adds friction here. Opt back in with =1.
        if (process.env['BROWSER_AGENT_ENFORCE_NAV_DISCIPLINE'] === undefined) {
            process.env['BROWSER_AGENT_ENFORCE_NAV_DISCIPLINE'] = '0';
        }
        backend = new ManagedBrowserBridge({ headless: managedHeadlessFromEnv() });
        await backend.start();
    } else {
        const bridge = new ExtensionBridge({
            port,
            requireSessionToken: !insecure,
            // One token per computer, shared by every helper, so the extension is paired once.
            ...(insecure ? {} : { sessionToken: loadOrCreateBridgeToken() })
        });
        await bridge.start();
        console.error(`[browser-automation] WebSocket ws://127.0.0.1:${bridge.boundPort} (localhost only, extension origins only)`);
        if (insecure) {
            console.error(
                '[browser-automation] WARNING: pairing token turned off (--insecure-no-token). Web pages are still refused, ' +
                    'but any program on this computer can act as the extension. Run "browser-agent install" again to turn it back on.'
            );
        } else {
            console.error(
                `[browser-automation] Pairing token: ${bridgeTokenPath()} (show it with "browser-agent token", paste it once in the extension popup)`
            );
        }
        console.error(`[browser-automation] BRIDGE_PORT=${bridge.boundPort}`);
        backend = bridge;
    }

    const runtime = new ToolRuntime();

    const mcp = new McpServer(
        { name: 'browser-agent', version: '0.1.0' },
        {
            instructions:
                (managed ? managedInstructions() : 'Automates one real Chrome tab via an MV3 extension on localhost. ') +
                'Use browser_navigate for http(s) pages only — chrome://, edge://, the Web Store, and most browser UI ' +
                'tabs cannot be scripted; switch the target tab to a normal website first. ' +
                'Use exactly ONE Node MCP server process: match the extension WebSocket port to BRIDGE_PORT from that process stderr (see README). ' +
                'Automation uses the focused Chrome tab with an http(s) URL by default (optional pin in extension popup). ' +
                'Call browser_session_open at the start of a multi-step workflow; pass automationSessionId on related browser_* tools and on browser_session_resume in later runs. ' +
                'Logs and session state: ~/.ar_browser/ (override with BROWSER_AGENT_HOME). ' +
                policyTiersAppendix() +
                skillsInstructionsAppendix() +
                ' Optional frameId on DOM tools targets a subframe when you have a frame id from devtools (advanced). ' +
                'After browser_navigate use browser_wait_for (urlContains) when possible, then browser_get_page_text or fresh browser_get_page_structure. ' +
                'One navigate at a time until page text or browser_debug_snapshot is captured; do not batch navigates. ' +
                'Ground claims in quoted page text; use browser_find_nodes by name/role before clicking refs. ' +
                'Use refs only from the latest snapshot. browser_find_nodes filters a snapshot for matching controls. ' +
                'browser_snapshot returns a compact text view (@e1 refs, iframes as f2.e1, open shadow DOM, captcha flag) — prefer it over get_page_structure JSON. ' +
                'Hidden input[type=file] nodes appear in structure with hint [hidden file input]. ' +
                'browser_get_element_screen_rect maps a ref to OS screen pixels (centerX/centerY) for hybrid desktop_click. ' +
                'browser_set_file_input attaches files to file input refs (including hidden). ' +
                'browser_screenshot_element crops the viewport to an element box; browser_console_recent and browser_network_recent are diagnostics. ' +
                'browser_debug_snapshot bundles tab + structure (stats/emptyHint) + text + network + screenshot for failures. ' +
                'Structure defaults to viewportOnly (drops off-screen skip links). ' +
                'browser_evaluate runs MAIN-world JS only when the server is started with BROWSER_AGENT_ALLOW_EVAL=1. ' +
                'Set BROWSER_AGENT_CONFIRM_CROSS_ORIGIN=1 or BROWSER_AGENT_CONFIRM_TAB_CLOSE=1 for extra prompts. ' +
                'LIGHT tasks: fill then Enter; if URL unchanged use find_nodes for submit button. ' +
                'browser_tab_* tools manage additional tabs without changing the default active tab unless pinned in the extension popup.'
        }
    );

    registerBrowserTools(mcp, backend, runtime);

    const transport = new StdioServerTransport();
    await mcp.connect(transport);

    let closing = false;
    const shutdown = () => {
        if (closing) return;
        closing = true;
        runtime.close();
        // Close the managed Chromium (releases the profile lock) before exiting; hard-exit if it hangs.
        const force = setTimeout(() => process.exit(0), 5000);
        force.unref();
        void backend.stop().finally(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    // MCP clients disconnect by closing stdin; without this the browser (and its profile lock) is orphaned.
    process.stdin.on('end', shutdown);
    process.stdin.on('close', shutdown);
}

main().catch((e) => {
    console.error('[browser-automation] fatal', e);
    process.exit(1);
});
