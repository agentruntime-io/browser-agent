// SPDX-License-Identifier: Apache-2.0
/**
 * MCP tool output schemas (Zod) — validated structuredContent for clients.
 * Use type aliases (not interfaces) for inferred outputs per MCP SDK guidance.
 */
import * as z from 'zod';

export const CurrentTabOutput = z
    .object({
        tabId: z.number().int(),
        title: z.string().optional(),
        url: z.string().optional(),
        windowId: z.number().int().optional(),
        active: z.boolean().optional(),
        scriptable: z.boolean().optional(),
        profile: z.string().optional(),
        tabMode: z.enum(['freeform', 'follow', 'pinned']).optional(),
        tabRule: z.string().optional(),
        pinnedTabs: z.array(z.number().int()).optional()
    })
    .passthrough();

export type CurrentTabOutput = z.infer<typeof CurrentTabOutput>;

export const TabMinimal = z
    .object({
        tabId: z.number().int(),
        title: z.string().optional(),
        url: z.string().optional(),
        active: z.boolean().optional()
    })
    .passthrough();

export const GetTabsOutput = z
    .object({
        tabs: z.array(TabMinimal)
    })
    .passthrough();

export type GetTabsOutput = z.infer<typeof GetTabsOutput>;

export const NavigateOutput = z
    .object({
        navigated: z.literal(true),
        tabId: z.number().int(),
        url: z.string().optional(),
        pendingUrl: z.string().optional()
    })
    .passthrough();

export type NavigateOutput = z.infer<typeof NavigateOutput>;

export const GetPageTextOutput = z
    .object({
        url: z.string().optional(),
        text: z.string(),
        truncated: z.boolean().optional(),
        sourceLength: z.number().int().optional()
    })
    .passthrough();

export type GetPageTextOutput = z.infer<typeof GetPageTextOutput>;

export const RectOutput = z.object({
    x: z.number(),
    y: z.number(),
    w: z.number(),
    h: z.number()
});

export const StructureNodeOutput = z
    .object({
        ref: z.string(),
        role: z.string(),
        name: z.string(),
        disabled: z.boolean().optional(),
        rect: RectOutput.optional(),
        tag: z.string().optional(),
        inputType: z.string().optional(),
        hint: z.string().optional()
    })
    .passthrough();

export const GetPageStructureOutput = z
    .object({
        url: z.string(),
        viewport: z
            .object({
                width: z.number(),
                height: z.number(),
                scrollX: z.number(),
                scrollY: z.number()
            })
            .passthrough(),
        truncated: z.boolean().optional(),
        nodes: z.array(StructureNodeOutput)
    })
    .passthrough();

export type GetPageStructureOutput = z.infer<typeof GetPageStructureOutput>;

export const SnapshotOutput = z
    .object({
        snapshot: z.string(),
        url: z.string(),
        title: z.string().optional(),
        nodeCount: z.number().int(),
        truncated: z.boolean().optional(),
        captcha: z.object({ provider: z.string(), frameUrl: z.string().optional() }).nullable().optional()
    })
    .passthrough();

export const DownloadsOutput = z
    .object({
        downloads: z.array(
            z
                .object({
                    id: z.number().int(),
                    suggestedFilename: z.string(),
                    url: z.string(),
                    state: z.enum(['completed', 'failed', 'in_progress']),
                    path: z.string().optional(),
                    sizeBytes: z.number().optional(),
                    error: z.string().optional()
                })
                .passthrough()
        ),
        downloadDir: z.string()
    })
    .passthrough();

export const ClickElementOutput = z
    .object({
        clicked: z.boolean(),
        ref: z.string().optional()
    })
    .passthrough();

export const FillInputOutput = z
    .object({
        filled: z.boolean(),
        ref: z.string().optional()
    })
    .passthrough();

export const ScreenshotVisibleOutput = z
    .object({
        mimeType: z.string(),
        dataBase64: z.string()
    })
    .passthrough();

export const GetSelectedTextOutput = z
    .object({
        text: z.string(),
        empty: z.boolean().optional()
    })
    .passthrough();

export const WaitOutput = z
    .object({
        ok: z.boolean(),
        waitedMs: z.number().optional()
    })
    .passthrough();

export const AskConfirmationApproved = z.object({
    decision: z.literal('approved'),
    approvalToken: z.string(),
    approvedAt: z.string()
});

export const AskConfirmationDenied = z.object({
    decision: z.literal('denied'),
    reason: z.string().optional()
});

export const AskConfirmationOutput = z.discriminatedUnion('decision', [
    AskConfirmationApproved,
    AskConfirmationDenied
]);

export type AskConfirmationOutput = z.infer<typeof AskConfirmationOutput>;

export const PressKeyOutput = z
    .object({
        sent: z.boolean(),
        key: z.string().optional(),
        ref: z.string().nullable().optional()
    })
    .passthrough();

export const ScrollOutput = z
    .object({
        scrolled: z.boolean(),
        mode: z.string().optional(),
        ref: z.string().optional(),
        direction: z.string().optional()
    })
    .passthrough();

export const SelectOptionOutput = z
    .object({
        selected: z.boolean(),
        ref: z.string(),
        value: z.string().optional()
    })
    .passthrough();

export const HoverOutput = z
    .object({
        hovered: z.boolean(),
        ref: z.string()
    })
    .passthrough();

export const GoBackOutput = z
    .object({
        wentBack: z.boolean(),
        tabId: z.number().int()
    })
    .passthrough();

export const ReloadOutput = z
    .object({
        reloaded: z.boolean(),
        tabId: z.number().int()
    })
    .passthrough();

export const TabOpenOutput = z
    .object({
        tabId: z.number().int(),
        url: z.string().optional(),
        title: z.string().optional()
    })
    .passthrough();

export const TabCloseOutput = z
    .object({
        closed: z.boolean(),
        tabId: z.number().int()
    })
    .passthrough();

export const TabActivateOutput = z
    .object({
        activated: z.boolean(),
        tabId: z.number().int()
    })
    .passthrough();

export const WaitForOutput = z
    .object({
        ok: z.boolean(),
        matched: z.string().optional(),
        waitedMs: z.number().optional(),
        url: z.string().optional()
    })
    .passthrough();

export const FindNodesOutput = z
    .object({
        count: z.number().int(),
        nodes: z.array(StructureNodeOutput)
    })
    .passthrough();

export const ScreenshotElementOutput = z
    .object({
        mimeType: z.string(),
        dataBase64: z.string()
    })
    .passthrough();

export const ConsoleLogEntryOutput = z
    .object({
        t: z.number(),
        level: z.string(),
        msg: z.string()
    })
    .passthrough();

export const ConsoleRecentOutput = z
    .object({
        entries: z.array(ConsoleLogEntryOutput)
    })
    .passthrough();

export const NetworkEntryOutput = z
    .object({
        url: z.string(),
        statusCode: z.number(),
        method: z.string(),
        ts: z.number(),
        type: z.string()
    })
    .passthrough();

export const NetworkRecentOutput = z
    .object({
        entries: z.array(NetworkEntryOutput)
    })
    .passthrough();

export const EvaluateOutput = z
    .object({
        ok: z.boolean(),
        result: z.string().optional(),
        error: z.string().optional()
    })
    .passthrough();

export const FileInputOutput = z
    .object({
        set: z.boolean(),
        ref: z.string(),
        name: z.string().optional(),
        size: z.number().optional()
    })
    .passthrough();

export const ElementScreenRectOutput = z
    .object({
        screenX: z.number(),
        screenY: z.number(),
        width: z.number(),
        height: z.number(),
        centerX: z.number(),
        centerY: z.number(),
        viewport: RectOutput.optional(),
        window: z
            .object({
                left: z.number(),
                top: z.number(),
                width: z.number(),
                height: z.number()
            })
            .optional(),
        chromeInsets: z
            .object({
                left: z.number(),
                top: z.number(),
                dpr: z.number()
            })
            .optional(),
        mapping: z.string().optional()
    })
    .passthrough();

export const AssertOutput = z
    .object({
        pass: z.boolean(),
        detail: z.string().optional()
    })
    .passthrough();

export const DebugSnapshotOutput = z
    .object({
        capturedAt: z.string(),
        tab: z.record(z.string(), z.unknown()),
        structure: GetPageStructureOutput,
        pageTextPreview: z
            .object({
                url: z.string().optional(),
                truncated: z.boolean().optional(),
                sourceLength: z.number().optional(),
                text: z.string().optional()
            })
            .passthrough(),
        networkRecent: NetworkRecentOutput,
        diagnostics: z
            .object({
                nodeCount: z.number().int(),
                textLength: z.number().int(),
                structureEmpty: z.boolean(),
                url: z.unknown().optional(),
                hint: z.unknown().optional(),
                structureStats: z.record(z.string(), z.unknown()).optional()
            })
            .passthrough(),
        screenshot: ScreenshotVisibleOutput.optional(),
        consoleRecent: ConsoleRecentOutput.optional()
    })
    .passthrough();

/** Parse extension JSON into structured MCP output; throws on mismatch. */
export function asStructured<O extends z.ZodType>(schema: O, data: unknown): z.infer<O> {
    return schema.parse(data) as z.infer<O>;
}

export const SessionOpenOutput = z
    .object({
        automationSessionId: z.string(),
        arBrowserRoot: z.string(),
        active: z.boolean(),
        createdAt: z.string()
    })
    .passthrough();

export type SessionOpenOutput = z.infer<typeof SessionOpenOutput>;

export const SessionResumeOutput = z
    .object({
        automationSessionId: z.string(),
        active: z.boolean(),
        updatedAt: z.string(),
        needsEvidenceAfterNavigate: z.boolean()
    })
    .passthrough();

export type SessionResumeOutput = z.infer<typeof SessionResumeOutput>;

export const FillAndSubmitOutput = z
    .object({
        filled: z.boolean(),
        submitted: z.boolean(),
        submitMethod: z.enum(['enter', 'click', 'none']),
        urlBefore: z.string().optional(),
        url: z.string().optional(),
        tabId: z.number().int().optional(),
        ref: z.string().optional()
    })
    .passthrough();

export const ExtensionStatusOutput = z
    .object({
        extensionConnected: z.boolean(),
        bridgePort: z.number().int(),
        requireSessionToken: z.boolean()
    })
    .passthrough();

export const SessionSummaryOutput = z
    .object({
        automationSessionId: z.string(),
        logPath: z.string(),
        toolCount: z.number().int(),
        errorCount: z.number().int(),
        waitForTimeouts: z.number().int(),
        toolsByName: z.record(z.string(), z.number()),
        urls: z.array(z.string())
    })
    .passthrough();
