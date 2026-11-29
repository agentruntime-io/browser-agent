// SPDX-License-Identifier: Apache-2.0
// The settings were renamed from BROWSER_AUTOMATION_* to BROWSER_AGENT_*. Hosts that still pass the old
// names keep working: each old name is copied to the new one when the new one is unset. Import this file
// first in main.ts, so it runs before any other module reads the environment.

const OLD_PREFIX = 'BROWSER_AUTOMATION_';
const NEW_PREFIX = 'BROWSER_AGENT_';

export function applyLegacyEnvNames(env: NodeJS.ProcessEnv = process.env): string[] {
    const used: string[] = [];
    for (const [name, value] of Object.entries(env)) {
        if (!name.startsWith(OLD_PREFIX) || value === undefined) continue;
        const next = NEW_PREFIX + name.slice(OLD_PREFIX.length);
        if (env[next] === undefined) env[next] = value;
        used.push(name);
    }
    return used;
}

// BROWSER_AGENT_HUMAN_LIKE* was renamed to BROWSER_AGENT_PACING*.
const RENAMED: Record<string, string> = {
    BROWSER_AGENT_HUMAN_LIKE: 'BROWSER_AGENT_PACING',
    BROWSER_AGENT_HUMAN_LIKE_MIN_MS: 'BROWSER_AGENT_PACING_MIN_MS',
    BROWSER_AGENT_HUMAN_LIKE_MAX_MS: 'BROWSER_AGENT_PACING_MAX_MS'
};

export function applyRenamedEnvNames(env: NodeJS.ProcessEnv = process.env): string[] {
    const used: string[] = [];
    for (const [oldName, newName] of Object.entries(RENAMED)) {
        const value = env[oldName];
        if (value === undefined) continue;
        if (env[newName] === undefined) env[newName] = value;
        used.push(oldName);
    }
    return used;
}

const legacyUsed = [...applyLegacyEnvNames(), ...applyRenamedEnvNames()];
if (legacyUsed.length > 0) {
    console.error(
        `[browser-agent] ${legacyUsed.join(', ')} are old names; use the BROWSER_AGENT_* names, and BROWSER_AGENT_PACING* instead of BROWSER_AGENT_HUMAN_LIKE* (the old names still work for now).`
    );
}
