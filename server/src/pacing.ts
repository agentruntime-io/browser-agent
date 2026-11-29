// SPDX-License-Identifier: Apache-2.0
/**
 * Optional pacing: a short, varying wait between actions and step-by-step input, so pages that react to every
 * click or keystroke can keep up. Flag: BROWSER_AGENT_PACING=1 (default off).
 * Also detects pages that ask for human verification, so the agent stops and asks the person.
 */

export const PACING_ENV = 'BROWSER_AGENT_PACING';

export const ACT_TOOLS = new Set([
    'browser_navigate',
    'browser_click_element',
    'browser_fill_input',
    'browser_press_key',
    'browser_scroll',
    'browser_select_option',
    'browser_hover'
]);

const VERIFICATION_WALL_PATTERNS: { re: RegExp; label: string }[] = [
    { re: /\brobot check\b/i, label: 'robot check' },
    { re: /\benter the characters you see\b/i, label: 'captcha prompt' },
    { re: /\btype the characters\b/i, label: 'captcha prompt' },
    { re: /\bautomated access\b/i, label: 'automated access' },
    { re: /\bunusual traffic\b/i, label: 'unusual traffic' },
    { re: /\bverify you are a human\b/i, label: 'human verification' },
    { re: /\bnot a robot\b/i, label: 'captcha' }
];

export function pacingEnabled(): boolean {
    const v = process.env[PACING_ENV]?.trim().toLowerCase();
    return v === '1' || v === 'true' || v === 'yes';
}

function envInt(name: string, fallback: number): number {
    const raw = process.env[name]?.trim();
    if (!raw) return fallback;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function pacingMinMs(): number {
    return envInt('BROWSER_AGENT_PACING_MIN_MS', 400);
}

export function pacingMaxMs(): number {
    const min = pacingMinMs();
    const max = envInt('BROWSER_AGENT_PACING_MAX_MS', 1200);
    return max >= min ? max : min;
}

export function isActTool(tool: string): boolean {
    return ACT_TOOLS.has(tool);
}

export function detectVerificationWall(text: string | undefined): { matched: string } | null {
    if (!text || text.length < 20) return null;
    for (const { re, label } of VERIFICATION_WALL_PATTERNS) {
        if (re.test(text)) return { matched: label };
    }
    return null;
}

export function mergePacingBridgeParams(
    params: Record<string, unknown>
): Record<string, unknown> {
    if (!pacingEnabled()) return params;
    return { ...params, pacing: true };
}

export type PaceState = {
    lastActMs: number;
    recentActMs: number[];
};

export function createPaceState(): PaceState {
    return { lastActMs: 0, recentActMs: [] };
}

function randomBetween(min: number, max: number): number {
    if (max <= min) return min;
    return min + Math.floor(Math.random() * (max - min + 1));
}

export function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Wait before a mutating tool when pacing is on. Returns ms waited. */
export async function waitBeforeAct(state: PaceState): Promise<number> {
    if (!pacingEnabled()) return 0;
    const target = randomBetween(pacingMinMs(), pacingMaxMs());
    const now = Date.now();
    const elapsed = state.lastActMs === 0 ? target : now - state.lastActMs;
    const waitMs = state.lastActMs === 0 ? 0 : Math.max(0, target - elapsed);
    if (waitMs > 0) await sleep(waitMs);
    const ts = Date.now();
    state.lastActMs = ts;
    const cutoff = ts - 2000;
    state.recentActMs = [...state.recentActMs.filter((t) => t >= cutoff), ts];
    return waitMs;
}

export function paceRapidHint(state: PaceState): string | null {
    if (!pacingEnabled()) return null;
    if (state.recentActMs.length >= 3) {
        return (
            'Pacing: 3+ act tools in 2s — use browser_wait_for or browser_wait before more clicks/fills.'
        );
    }
    return null;
}
