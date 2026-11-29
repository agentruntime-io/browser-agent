// SPDX-License-Identifier: Apache-2.0
/**
 * Automation backend: extension WebSocket (default) or Playwright-managed browser.
 */
export type AutomationDriverMode = 'extension' | 'managed';

export interface AutomationBackend {
    readonly mode: AutomationDriverMode;
    /** True when the backend can accept tool RPCs (extension connected or managed page open). */
    isReady(): boolean;
    sendRequest(
        method: string,
        params: Record<string, unknown>,
        meta?: { mcpTool?: string; deadlineMs?: number },
        deadlineMs?: number
    ): Promise<unknown>;
    start(): Promise<void>;
    stop(): Promise<void>;
}

/** Extension-only fields (optional on managed backend). */
export interface ExtensionBackend extends AutomationBackend {
    readonly mode: 'extension';
    readonly boundPort: number;
    isExtensionConnected(): boolean;
    requiresSessionToken(): boolean;
    getSessionToken(): string;
    /** Connected extensions (one per Chrome profile). */
    listProfiles(): ProfileInfo[];
    /** Route later requests to a profile by label or instance id prefix; null clears the choice. */
    selectProfile(query: string | null): ProfileInfo | null;
    /** Default tab for calls that name none (per profile and per agent server). */
    getDefaultTab(): number | null;
    setDefaultTab(tabId: number | null): void;
}

export interface ProfileInfo {
    instanceId: string;
    label: string;
    connectedAt: number;
    lastActiveAt: number;
    /** Last time a window of this profile got focus (0 = never reported). */
    lastFocusedAt: number;
    /** Explicitly chosen with selectProfile. */
    selected: boolean;
    /** Receives requests right now (the selected one, else the earliest connected). */
    active: boolean;
}

export function isExtensionBackend(b: AutomationBackend): b is ExtensionBackend {
    return b.mode === 'extension';
}

export function resolveDriverMode(): AutomationDriverMode {
    const raw = (process.env['BROWSER_AGENT_DRIVER'] ?? '').trim().toLowerCase();
    if (raw === 'managed' || raw === 'playwright') {
        return 'managed';
    }
    return 'extension';
}

export function managedHeadlessFromEnv(): boolean {
    if (process.env['BROWSER_AGENT_HEADED'] === '1') {
        return false;
    }
    if (process.env['BROWSER_AGENT_HEADLESS'] === '0') {
        return false;
    }
    return true;
}
