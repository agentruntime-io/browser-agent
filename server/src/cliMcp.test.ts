// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

// @ts-expect-error plain ESM without types
const mcp = await import('../../cli/mcp.mjs');

describe('browser-agent install writes the host config', () => {
    it('writes no flag by default: the install needs no pairing step', () => {
        const entry = mcp.serverEntry('node', 'C:\\x\\server\\dist\\main.js', 18791);
        expect(entry.args).toEqual([expect.stringContaining('main.js')]);
        expect(entry.env).toEqual({ BROWSER_AGENT_WS_PORT: '18791' });
    });

    it('adds --require-token only when asked, and never the old --insecure-no-token', () => {
        const entry = mcp.serverEntry('node', 'main.js', 18791, { requireToken: true });
        expect(entry.args).toHaveLength(2);
        expect(entry.args[1]).toBe('--require-token');
        expect(entry.args).not.toContain('--insecure-no-token');
        const doc = mcp.applyBrowserServer({ mcpServers: {} }, { nodeExe: 'node', mainJs: 'main.js', port: 18791, remove: false, requireToken: true });
        expect(doc.mcpServers['browser-agent'].args).toContain('--require-token');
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
