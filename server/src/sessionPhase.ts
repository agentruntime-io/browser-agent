// SPDX-License-Identifier: Apache-2.0
import type { SessionRuntime } from './automationSession.js';

export type TaskTier = 'light' | 'heavy';

export function inferTierFromLabel(label: string | undefined): TaskTier {
    if (!label) return 'light';
    const l = label.toLowerCase();
    if (/multi.?site|heavy/.test(l)) return 'heavy';
    return 'light';
}

export function sessionPhaseFields(session: SessionRuntime): Record<string, unknown> {
    const out: Record<string, unknown> = {
        automationSessionId: session.id,
        tier: session.tier ?? 'light',
        needsEvidenceAfterNavigate: session.needsEvidenceAfterNavigate,
        toolCountThisSession: session.toolCount ?? 0
    };
    return out;
}
