// SPDX-License-Identifier: Apache-2.0
import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExtensionBridge, isAllowedOrigin } from './bridge.js';
import { PROTO_VERSION } from './protocol.js';

const CHROME_EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const FIREFOX_EXT = 'moz-extension://0b1f2e3c-4d5e-4f60-8a9b-0c1d2e3f4a5b';

type Attempt = { result: 'open'; socket: WebSocket } | { result: 'refused'; status: number };

/** Open a connection the way a browser would, with the given Origin header (or none). */
function attempt(port: number, origin?: string): Promise<Attempt> {
    return new Promise((resolve, reject) => {
        const c = new WebSocket(`ws://127.0.0.1:${port}`, origin === undefined ? {} : { origin });
        c.once('open', () => resolve({ result: 'open', socket: c }));
        c.once('unexpected-response', (_req, res) => {
            res.resume();
            resolve({ result: 'refused', status: res.statusCode ?? 0 });
        });
        c.once('error', (e) => {
            // ws reports a refused handshake as 'unexpected-response'; any other error is a real failure.
            if (!/Unexpected server response/.test(String(e))) {
                reject(e);
            }
        });
    });
}

function sessionOpen(c: WebSocket, token: string): void {
    c.send(
        JSON.stringify({
            proto: PROTO_VERSION,
            type: 'session.open',
            id: 'open-1',
            payload: { token, extensionId: 'test', client: 'vitest', clientVersion: '0', instanceId: 'instance-0001' }
        })
    );
}

describe('isAllowedOrigin', () => {
    it('allows the extension origins and a handshake with no Origin (a program, not a page)', () => {
        expect(isAllowedOrigin(undefined)).toBe(true);
        expect(isAllowedOrigin(CHROME_EXT)).toBe(true);
        expect(isAllowedOrigin(FIREFOX_EXT)).toBe(true);
    });

    it('refuses web pages and look-alikes', () => {
        for (const origin of [
            'https://evil.example',
            'http://localhost:3000',
            'http://127.0.0.1:18791',
            'http://[::1]:8080',
            'null',
            '',
            'file://',
            'chrome-extension://',
            'chrome-extension://short',
            `${CHROME_EXT}.evil.example`,
            `${CHROME_EXT}/popup.html`,
            `https://${CHROME_EXT}`,
            `http://example.com/${CHROME_EXT}`,
            'safari-web-extension://abcdefghijklmnopabcdefghijklmnop'
        ]) {
            expect(isAllowedOrigin(origin), origin).toBe(false);
        }
    });
});

describe('ExtensionBridge origin and token checks', () => {
    const token = 'test-token-0123456789-abcdefghijklmnopqrstuvwxyz';
    let open: ExtensionBridge;
    let strict: ExtensionBridge;

    beforeAll(async () => {
        // Token off (the old --insecure-no-token mode): the Origin check must still hold.
        open = new ExtensionBridge({ port: 0, requireSessionToken: false });
        await open.start();
        strict = new ExtensionBridge({ port: 0, requireSessionToken: true, sessionToken: token });
        await strict.start();
    });

    afterAll(async () => {
        await open.stop();
        await strict.stop();
    });

    it('refuses a web page with 403, with the token off and on', async () => {
        for (const bridge of [open, strict]) {
            for (const origin of ['https://evil.example', 'http://localhost:3000', 'null']) {
                const r = await attempt(bridge.boundPort, origin);
                expect(r, origin).toEqual({ result: 'refused', status: 403 });
            }
            expect(bridge.isExtensionConnected()).toBe(false);
            expect(bridge.listProfiles()).toEqual([]);
        }
    });

    it('lets the extension in, in Chrome and Firefox form', async () => {
        for (const origin of [CHROME_EXT, FIREFOX_EXT]) {
            const r = await attempt(open.boundPort, origin);
            expect(r.result).toBe('open');
            if (r.result !== 'open') continue;
            sessionOpen(r.socket, '');
            expect((await nextJson(r.socket))['type']).toBe('session.opened');
            r.socket.close();
        }
    });

    it('with the token on: extension origin plus the right token is accepted', async () => {
        const r = await attempt(strict.boundPort, CHROME_EXT);
        expect(r.result).toBe('open');
        if (r.result !== 'open') return;
        sessionOpen(r.socket, token);
        expect((await nextJson(r.socket))['type']).toBe('session.opened');
        expect(strict.isExtensionConnected()).toBe(true);
        r.socket.close();
    });

    it('with the token on: a program with no Origin and the right token is accepted', async () => {
        const r = await attempt(strict.boundPort);
        expect(r.result).toBe('open');
        if (r.result !== 'open') return;
        sessionOpen(r.socket, token);
        expect((await nextJson(r.socket))['type']).toBe('session.opened');
        r.socket.close();
    });

    it('with the token on: a missing or wrong token is refused even from the extension origin', async () => {
        for (const bad of ['', 'wrong', `${token}x`, token.slice(0, -1)]) {
            const r = await attempt(strict.boundPort, CHROME_EXT);
            expect(r.result).toBe('open');
            if (r.result !== 'open') continue;
            const closed = new Promise<number>((resolve) => r.socket.once('close', (code) => resolve(code)));
            sessionOpen(r.socket, bad);
            const err = await nextJson(r.socket);
            expect(err['type']).toBe('error');
            expect((err['payload'] as { code: string }).code).toBe('unauthorized');
            expect(await closed).toBe(4001);
        }
    });

    it('reports the token it was given', () => {
        expect(strict.getSessionToken()).toBe(token);
        expect(strict.requiresSessionToken()).toBe(true);
        expect(open.requiresSessionToken()).toBe(false);
    });
});

function waitOpen(c: WebSocket): Promise<void> {
    return new Promise((resolve, reject) => {
        c.once('open', () => resolve());
        c.once('error', reject);
    });
}

function nextJson(c: WebSocket): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
        c.once('message', (d) => {
            try {
                resolve(JSON.parse(d.toString()) as Record<string, unknown>);
            } catch (e) {
                reject(e);
            }
        });
        c.once('error', reject);
    });
}

describe('ExtensionBridge port fallback', () => {
    it('binds N+1 when preferred port is in use', async () => {
        const first = new ExtensionBridge({ port: 0, requireSessionToken: false });
        await first.start();
        const occupied = first.boundPort;

        const second = new ExtensionBridge({ port: occupied, requireSessionToken: false });
        await second.start();
        // Falls forward to the next free port; a parallel test may already hold occupied + 1, so only require a higher port.
        expect(second.boundPort).toBeGreaterThan(occupied);
        expect(second.boundPort).not.toBe(occupied);

        await second.stop();
        await first.stop();
    });
});

describe('ExtensionBridge integration', () => {
    let bridge: ExtensionBridge;

    beforeAll(async () => {
        bridge = new ExtensionBridge({ port: 0, requireSessionToken: false });
        await bridge.start();
    });

    afterAll(async () => {
        await bridge.stop();
    });

    it('binds ephemeral port', () => {
        expect(bridge.boundPort).toBeGreaterThan(0);
    });

    it('session.open then request/response round-trip', async () => {
        const c = new WebSocket(`ws://127.0.0.1:${bridge.boundPort}`);
        await waitOpen(c);

        c.send(
            JSON.stringify({
                proto: PROTO_VERSION,
                type: 'session.open',
                id: 'open-1',
                payload: {
                    token: '',
                    extensionId: 'test',
                    client: 'vitest',
                    clientVersion: '0'
                }
            })
        );

        const opened = await nextJson(c);
        expect(opened['type']).toBe('session.opened');

        const resultPromise = bridge.sendRequest(
            'echo_test',
            { a: 1 },
            { mcpTool: 'test' },
            5000
        );

        const request = await nextJson(c);
        expect(request['type']).toBe('request');
        const reqId = request['id'] as string;
        expect((request['payload'] as { method: string }).method).toBe('echo_test');

        c.send(
            JSON.stringify({
                proto: PROTO_VERSION,
                type: 'response',
                id: reqId,
                payload: { ok: true, result: { hello: 'world' } }
            })
        );

        await expect(resultPromise).resolves.toEqual({ hello: 'world' });
        c.close();
    });
});
