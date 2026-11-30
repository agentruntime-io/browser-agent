// SPDX-License-Identifier: Apache-2.0
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { arBrowserRoot } from './arBrowserPaths.js';

/**
 * Whether the helper asks the extension for the pairing token. Off by default: the Origin check (bridge.ts) already keeps
 * web pages out, and an install that needs no extra step is worth more than the little a token adds on top. Turn it on with
 * `--require-token` or BROWSER_AGENT_REQUIRE_TOKEN=1. The older `--insecure-no-token` flag is accepted and does nothing:
 * it names what is now the default.
 */
export function tokenRequired(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): boolean {
    if (argv.includes('--require-token')) {
        return true;
    }
    const v = env['BROWSER_AGENT_REQUIRE_TOKEN']?.trim().toLowerCase();
    return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

/**
 * The pairing token, used only when the helper requires it (see tokenRequired): one secret per computer, shared by every
 * helper process (Cursor, Claude Desktop, the command-line daemon). The user pastes it into the extension popup once; the
 * extension keeps it and sends it with every connection. It lives next to the other helper data, in ~/.ar_browser
 * (override with BROWSER_AGENT_HOME).
 */
export function bridgeTokenPath(): string {
    return path.join(arBrowserRoot(), 'bridge-token');
}

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{32,128}$/;

function readValid(file: string): string | null {
    try {
        const t = fs.readFileSync(file, 'utf8').trim();
        return TOKEN_SHAPE.test(t) ? t : null;
    } catch {
        return null;
    }
}

/** Read the token, creating it on first use. Safe when several helpers start at the same moment: the first writer wins. */
export function loadOrCreateBridgeToken(file: string = bridgeTokenPath()): string {
    const existing = readValid(file);
    if (existing) {
        return existing;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const fresh = randomBytes(32).toString('base64url');
    try {
        // 'wx' fails if the file exists, so a helper that lost the race reads the winner's token instead of overwriting it.
        fs.writeFileSync(file, `${fresh}\n`, { flag: 'wx', mode: 0o600 });
        return fresh;
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') {
            throw e;
        }
    }
    // Someone else created the file between our read and our write. It may still be half written: look a few times.
    for (let i = 0; i < 6; i++) {
        const raced = readValid(file);
        if (raced) {
            return raced;
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
    // Still empty or damaged: replace it.
    fs.writeFileSync(file, `${fresh}\n`, { mode: 0o600 });
    return fresh;
}
