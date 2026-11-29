// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import {
    checkNavigateAllowed,
    createSession,
    enrichToolText,
    loadSession,
    recordToolOnSession,
    resetNavigateTurnCounter,
    saveSession,
    type SessionRuntime
} from './automationSession.js';
import { arBrowserRoot, bootstrapArBrowserAssets } from './arBrowserPaths.js';
import { SessionLogWriter, summarizeToolResult } from './sessionLog.js';
import { inferTierFromLabel, sessionPhaseFields } from './sessionPhase.js';
import { structuredError, withImageBlock } from './toolHelpers.js';
import {
    SessionOpenOutput,
    SessionResumeOutput
} from './toolSchemas.js';
import { errText, okToolOutput } from './toolHelpers.js';
import {
    createPaceState,
    detectVerificationWall,
    pacingEnabled,
    paceRapidHint,
    isActTool,
    type PaceState,
    waitBeforeAct
} from './pacing.js';

const DEFAULT_SESSION = 'default';

export type ToolResult = {
    content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: true;
};

type Handler = (args: any) => Promise<ToolResult>;

export class ToolRuntime {
    readonly log: SessionLogWriter | null;
    private activeSessionId = DEFAULT_SESSION;
    private readonly sessions = new Map<string, SessionRuntime>();
    private readonly pace = new Map<string, PaceState>();

    constructor() {
        bootstrapArBrowserAssets();
        this.log = SessionLogWriter.openFromEnv();
        if (this.log) {
            console.error(`[browser-automation] session log ${this.log.filePath}`);
        }
        console.error(`[browser-automation] ar_browser ${arBrowserRoot()}`);
        if (pacingEnabled()) {
            console.error(
                '[browser-agent] BROWSER_AGENT_PACING=1 (a short wait between actions, step-by-step input)'
            );
        }
        this.ensureSession(DEFAULT_SESSION);
    }

    private paceState(sid: string): PaceState {
        let s = this.pace.get(sid);
        if (!s) {
            s = createPaceState();
            this.pace.set(sid, s);
        }
        return s;
    }

    close(): void {
        this.log?.close();
    }

    getActiveSessionId(): string {
        return this.activeSessionId;
    }

    ensureSession(id: string): SessionRuntime {
        let s = this.sessions.get(id) ?? loadSession(id);
        if (!s) s = createSession(id);
        this.sessions.set(id, s);
        return s;
    }

    resolveSessionId(explicit?: string): string {
        const id = explicit?.trim() || this.activeSessionId || DEFAULT_SESSION;
        return this.ensureSession(id).id;
    }

    openSession(label?: string): SessionRuntime {
        const id = `as_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
        const s = createSession(id);
        s.tier = inferTierFromLabel(label);
        this.sessions.set(id, s);
        this.activeSessionId = id;
        if (label) {
            s.lastUrl = label;
        }
        saveSession(s);
        return s;
    }

    resumeSession(id: string): SessionRuntime | null {
        const s = loadSession(id);
        if (!s) return null;
        this.sessions.set(id, s);
        this.activeSessionId = id;
        resetNavigateTurnCounter(s);
        return s;
    }

    wrap(toolName: string, handler: Handler): Handler {
        return async (args: unknown) => {
            const raw = (args ?? {}) as Record<string, unknown>;
            const sid = this.resolveSessionId(raw['automationSessionId'] as string | undefined);
            const rest = { ...raw, automationSessionId: sid };

            if (pacingEnabled() && isActTool(toolName)) {
                await waitBeforeAct(this.paceState(sid));
            }

            if (toolName === 'browser_navigate') {
                const session = this.ensureSession(sid);
                const gate = checkNavigateAllowed(session);
                if (!gate.allowed) {
                    const result = structuredError({
                        error: gate.error,
                        message: gate.hint,
                        hint: 'Run browser_wait_for then browser_get_page_text or browser_debug_snapshot. Pass automationSessionId on related runs.',
                        recoveryTools: [
                            'browser_get_page_text',
                            'browser_wait_for',
                            'browser_debug_snapshot'
                        ]
                    });
                    this.writeLog(sid, toolName, rest, result);
                    return result;
                }
            }

            const result = await handler(rest);
            return this.finalize(sid, toolName, rest, result);
        };
    }

    finalize(sid: string, toolName: string, args: Record<string, unknown>, result: ToolResult): ToolResult {
        const session = this.ensureSession(sid);
        let text = (result.content[0] as { text?: string } | undefined)?.text ?? '';
        let structured = result.structuredContent as Record<string, unknown> | undefined;

        if (!structured && !result.isError) {
            try {
                const parsed = JSON.parse(text) as unknown;
                if (parsed && typeof parsed === 'object') structured = parsed as Record<string, unknown>;
            } catch {
                /* plain */
            }
        }

        recordToolOnSession(session, toolName, structured, text);

        if (toolName === 'browser_get_page_text' && structured && !result.isError) {
            const textBody = structured['text'] as string | undefined;
            this.applyVerificationWallFields(structured, textBody);
        }

        if (toolName === 'browser_debug_snapshot' && structured && !result.isError) {
            const preview = structured['textPreview'] as string | undefined;
            this.applyVerificationWallFields(structured, preview);
        }

        if (pacingEnabled()) {
            const rapid = paceRapidHint(this.paceState(sid));
            if (rapid && structured) {
                structured['paceWarning'] = rapid;
            }
        }

        if (structured) {
            text = JSON.stringify(structured, null, 2);
        }

        const phase = sessionPhaseFields(session);
        text = enrichToolText(session, toolName, text);

        if (structured) {
            structured = { ...structured, ...phase };
            text = JSON.stringify(structured, null, 2);
        } else if (result.isError) {
            // Error results must NOT carry structuredContent: MCP clients validate any structuredContent
            // against the tool's success outputSchema, which turns a useful error into an opaque McpError.
            try {
                const errObj = JSON.parse(text) as Record<string, unknown>;
                text = JSON.stringify({ ...errObj, ...phase }, null, 2);
            } catch {
                /* plain-text error */
            }
            const errOut: ToolResult = { ...result, content: [{ type: 'text', text }] };
            delete (errOut as { structuredContent?: unknown }).structuredContent;
            this.writeLog(sid, toolName, args, errOut);
            return errOut;
        } else {
            structured = phase;
            text = JSON.stringify(structured, null, 2);
        }

        const out: ToolResult = withImageBlock({
            ...result,
            content: [{ type: 'text', text }],
            structuredContent: structured
        });

        this.writeLog(sid, toolName, args, out);
        return out;
    }

    private applyVerificationWallFields(
        structured: Record<string, unknown>,
        text: string | undefined
    ): void {
        const block = detectVerificationWall(text);
        if (block) {
            structured['humanRequired'] = true;
            structured['verificationWallMatched'] = block.matched;
        }
    }

    private writeLog(
        sid: string,
        toolName: string,
        args: Record<string, unknown>,
        result: ToolResult
    ): void {
        if (!this.log) return;
        const summary = summarizeToolResult(sid, toolName, args, result);
        let screenshotPath: string | undefined;
        if (summary._screenshotB64) {
            screenshotPath = this.log.saveScreenshot(
                summary._screenshotB64,
                summary._screenshotMime ?? 'image/jpeg'
            );
        }
        const { _screenshotB64: _b, _screenshotMime: _m, ...rest } = summary;
        this.log.append({ ...rest, screenshotPath });
    }

    registerSessionTools(mcp: McpServer): void {
        mcp.registerTool(
            'browser_session_open',
            {
                title: 'Open automation workflow session',
                description:
                    'Creates an automationSessionId for navigate guard state, JSONL logs, and resume across related agent runs. ' +
                    'Pass automationSessionId on subsequent browser_* tools. Data under ~/.ar_browser/sessions/.',
                inputSchema: z.object({
                    label: z.string().optional().describe('Optional note stored on session')
                }),
                outputSchema: SessionOpenOutput
            },
            async (args) => {
                const s = this.openSession(args.label);
                return okToolOutput(SessionOpenOutput, {
                    ...sessionPhaseFields(s),
                    arBrowserRoot: arBrowserRoot(),
                    active: true,
                    createdAt: s.createdAt
                });
            }
        );

        mcp.registerTool(
            'browser_session_resume',
            {
                title: 'Resume automation session',
                description: 'Loads a prior automationSessionId from ~/.ar_browser/sessions/ and sets it active.',
                inputSchema: z.object({
                    automationSessionId: z.string().min(1)
                }),
                outputSchema: SessionResumeOutput
            },
            async (args) => {
                const s = this.resumeSession(args.automationSessionId);
                if (!s) {
                    return errText(`session_not_found: ${args.automationSessionId}`);
                }
                return okToolOutput(SessionResumeOutput, {
                    ...sessionPhaseFields(s),
                    active: true,
                    updatedAt: s.updatedAt,
                    needsEvidenceAfterNavigate: s.needsEvidenceAfterNavigate
                });
            }
        );
    }
}

export function registerWrappedTool(
    mcp: McpServer,
    runtime: ToolRuntime,
    name: string,
    meta: {
        title: string;
        description: string;
        inputSchema: z.ZodType;
        outputSchema: z.ZodType;
        annotations?: Record<string, unknown>;
    },
    handler: Handler
): void {
    const schema =
        meta.inputSchema instanceof z.ZodObject
            ? meta.inputSchema.extend({
                  automationSessionId: z
                      .string()
                      .optional()
                      .describe('From browser_session_open; pass on related runs.')
              })
            : meta.inputSchema;

    mcp.registerTool(
        name,
        { ...meta, inputSchema: schema },
        runtime.wrap(name, handler) as never
    );
}
