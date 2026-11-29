// SPDX-License-Identifier: Apache-2.0
/**
 * Opt-in human gates for destructive / cross-origin actions (set env before starting MCP).
 */
export function mustConfirmCrossOriginNavigate(): boolean {
    return process.env['BROWSER_AGENT_CONFIRM_CROSS_ORIGIN'] === '1';
}

export function mustConfirmTabClose(): boolean {
    return process.env['BROWSER_AGENT_CONFIRM_TAB_CLOSE'] === '1';
}

export function allowEvaluate(): boolean {
    return process.env['BROWSER_AGENT_ALLOW_EVAL'] === '1';
}

export function hostnameOf(url: string | undefined): string | null {
    if (!url || !/^https?:\/\//i.test(url)) {
        return null;
    }
    try {
        return new URL(url).hostname.toLowerCase();
    } catch {
        return null;
    }
}
