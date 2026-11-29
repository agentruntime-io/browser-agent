// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

// @ts-expect-error plain ESM without types
const mcp = await import('../../cli/mcp.mjs');

describe('browser-agent install writes the host config', () => {
    it('does not turn the pairing token off', () => {
        const entry = mcp.serverEntry('node', 'C:\\x\\server\\dist\\main.js', 18791);
        expect(entry.args).not.toContain('--insecure-no-token');
        expect(entry.args).toHaveLength(1);
        expect(entry.env).toEqual({ BROWSER_AGENT_WS_PORT: '18791' });
    });

    it('replaces an older entry that had the flag and the legacy key', () => {
        const doc = {
            preferences: { keep: true },
            mcpServers: {
                'browser-automation': { command: 'node', args: ['old.js', '--insecure-no-token'] },
                'browser-agent': { command: 'node', args: ['old.js', '--insecure-no-token'] },
                other: { command: 'x' }
            }
        };
        const out = mcp.applyBrowserServer(doc, { nodeExe: 'node', mainJs: 'main.js', port: 18792, remove: false });
        expect(out.preferences).toEqual({ keep: true });
        expect(out.mcpServers['browser-automation']).toBeUndefined();
        expect(out.mcpServers.other).toEqual({ command: 'x' });
        expect(out.mcpServers['browser-agent'].args).not.toContain('--insecure-no-token');
    });
});
