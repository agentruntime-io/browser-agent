// SPDX-License-Identifier: Apache-2.0
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import type { AutomationBackend } from './automationBackend.js';
import { isExtensionBackend } from './automationBackend.js';
import { fillAndSubmit } from './compositeTools.js';
import {
    resolveLogPathForSummary,
    summarizeSessionLog
} from './sessionSummary.js';
import type { ToolRuntime } from './toolRuntime.js';
import { registerWrappedTool } from './toolRuntime.js';
import { errFromException, errText, okToolOutput, structuredError, tf } from './toolHelpers.js';
import {
    ExtensionStatusOutput,
    FillAndSubmitOutput,
    SessionSummaryOutput
} from './toolSchemas.js';

export function registerWorkflowTools(
    mcp: McpServer,
    bridge: AutomationBackend,
    runtime: ToolRuntime
): void {
    registerWrappedTool(mcp, runtime,
        'browser_fill_and_submit',
        {
            title: 'Fill input and submit',
            description:
                'LIGHT composite: fill_input → Enter → short wait → click submit button if URL unchanged. One call instead of 4–6 tools.',
            inputSchema: z.object({
                tabId: z.number().int().optional(),
                frameId: z.number().int().optional(),
                ref: z.string().min(1),
                value: z.string(),
                clearFirst: z.boolean().optional(),
                submitNameContains: z.string().optional(),
                timeoutMs: z.number().int().min(1000).max(15000).optional()
            }),
            outputSchema: FillAndSubmitOutput
        },
        async (args) => {
            try {
                const out = await fillAndSubmit(bridge, args);
                return okToolOutput(FillAndSubmitOutput, out);
            } catch (e) {
                return errFromException(e);
            }
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_extension_status',
        {
            title: 'Extension and bridge status',
            description:
                'Check driver mode: extension WebSocket vs managed Playwright, and whether the backend is ready.',
            inputSchema: z.object({}),
            outputSchema: ExtensionStatusOutput
        },
        async () => {
            if (isExtensionBackend(bridge)) {
                return okToolOutput(ExtensionStatusOutput, {
                    driver: 'extension',
                    extensionConnected: bridge.isExtensionConnected(),
                    bridgePort: bridge.boundPort,
                    requireSessionToken: bridge.requiresSessionToken(),
                    managedReady: false
                });
            }
            return okToolOutput(ExtensionStatusOutput, {
                driver: 'managed',
                extensionConnected: false,
                bridgePort: 0,
                requireSessionToken: false,
                managedReady: bridge.isReady()
            });
        }
    );

    registerWrappedTool(mcp, runtime,
        'browser_session_summary',
        {
            title: 'Session JSONL analytics',
            description:
                'Summarize tool usage from ~/.ar_browser/logs/ for an automationSessionId (default: latest log file).',
            inputSchema: z.object({
                logPath: z.string().optional(),
                automationSessionId: z.string().optional()
            }),
            outputSchema: SessionSummaryOutput
        },
        async (args) => {
            const sid = runtime.resolveSessionId(args.automationSessionId);
            const logPath =
                resolveLogPathForSummary(args.logPath) ??
                runtime.log?.filePath ??
                null;
            if (!logPath) {
                return structuredError({
                    error: 'not_found',
                    message: 'No session JSONL log found. Enable BROWSER_AGENT_SESSION_LOG.',
                    recoveryTools: ['browser_session_open']
                });
            }
            const summary = summarizeSessionLog(sid, logPath);
            return okToolOutput(SessionSummaryOutput, summary);
        }
    );
}
