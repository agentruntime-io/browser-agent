// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bridgeTokenPath, loadOrCreateBridgeToken } from './bridgeToken.js';

describe('bridge pairing token', () => {
    let dir: string;
    let file: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-token-'));
        file = path.join(dir, 'nested', 'bridge-token');
    });
    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('creates a long random token on first use and returns the same one afterwards', () => {
        const a = loadOrCreateBridgeToken(file);
        expect(a).toMatch(/^[A-Za-z0-9_-]{43,}$/);
        expect(loadOrCreateBridgeToken(file)).toBe(a);
        expect(fs.readFileSync(file, 'utf8').trim()).toBe(a);
    });

    it('two different computers (folders) get different tokens', () => {
        const other = path.join(dir, 'other', 'bridge-token');
        expect(loadOrCreateBridgeToken(file)).not.toBe(loadOrCreateBridgeToken(other));
    });

    it('keeps a token that was already there, with or without a trailing newline', () => {
        const mine = 'A'.repeat(43);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, mine);
        expect(loadOrCreateBridgeToken(file)).toBe(mine);
        fs.writeFileSync(file, `${mine}\r\n`);
        expect(loadOrCreateBridgeToken(file)).toBe(mine);
    });

    it('replaces an empty or damaged file', () => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        for (const junk of ['', 'short', 'not a token at all, spaces and punctuation!!!!!!!!!!!!!!!!!!!!']) {
            fs.writeFileSync(file, junk);
            const t = loadOrCreateBridgeToken(file);
            expect(t).toMatch(/^[A-Za-z0-9_-]{43,}$/);
            expect(fs.readFileSync(file, 'utf8').trim()).toBe(t);
        }
    });

    it('is not readable by other users on systems that have file modes', () => {
        if (process.platform === 'win32') return;
        loadOrCreateBridgeToken(file);
        expect(fs.statSync(file).mode & 0o077).toBe(0);
    });

    it('lives in the helper data folder, which BROWSER_AGENT_HOME moves', () => {
        const before = process.env['BROWSER_AGENT_HOME'];
        process.env['BROWSER_AGENT_HOME'] = dir;
        try {
            expect(bridgeTokenPath()).toBe(path.join(path.resolve(dir), 'bridge-token'));
        } finally {
            if (before === undefined) delete process.env['BROWSER_AGENT_HOME'];
            else process.env['BROWSER_AGENT_HOME'] = before;
        }
    });
});
