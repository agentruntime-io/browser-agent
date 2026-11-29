// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { applyLegacyEnvNames, applyRenamedEnvNames } from './envCompat.js';

describe('applyLegacyEnvNames', () => {
    it('copies an old name to the new name', () => {
        const env: NodeJS.ProcessEnv = { BROWSER_AUTOMATION_ALLOW_EVAL: '0' };
        const used = applyLegacyEnvNames(env);
        expect(used).toEqual(['BROWSER_AUTOMATION_ALLOW_EVAL']);
        expect(env.BROWSER_AGENT_ALLOW_EVAL).toBe('0');
    });

    it('never overrides a new name that is already set', () => {
        const env: NodeJS.ProcessEnv = {
            BROWSER_AUTOMATION_CONFIRM_TAB_CLOSE: '0',
            BROWSER_AGENT_CONFIRM_TAB_CLOSE: '1'
        };
        applyLegacyEnvNames(env);
        expect(env.BROWSER_AGENT_CONFIRM_TAB_CLOSE).toBe('1');
    });

    it('does nothing when no old name is present', () => {
        const env: NodeJS.ProcessEnv = { BROWSER_AGENT_WS_PORT: '18792', PATH: 'x' };
        expect(applyLegacyEnvNames(env)).toEqual([]);
        expect(env).toEqual({ BROWSER_AGENT_WS_PORT: '18792', PATH: 'x' });
    });
});

describe('applyRenamedEnvNames', () => {
    it('copies the old pacing names to the new ones', () => {
        const env: NodeJS.ProcessEnv = { BROWSER_AGENT_HUMAN_LIKE: '1', BROWSER_AGENT_HUMAN_LIKE_MIN_MS: '10' };
        const used = applyRenamedEnvNames(env);
        expect(used).toEqual(['BROWSER_AGENT_HUMAN_LIKE', 'BROWSER_AGENT_HUMAN_LIKE_MIN_MS']);
        expect(env.BROWSER_AGENT_PACING).toBe('1');
        expect(env.BROWSER_AGENT_PACING_MIN_MS).toBe('10');
    });

    it('keeps an explicit new name', () => {
        const env: NodeJS.ProcessEnv = { BROWSER_AGENT_HUMAN_LIKE: '1', BROWSER_AGENT_PACING: '0' };
        applyRenamedEnvNames(env);
        expect(env.BROWSER_AGENT_PACING).toBe('0');
    });
});
