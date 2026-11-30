// SPDX-License-Identifier: Apache-2.0
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer as createTcpServer, type AddressInfo, type Server as TcpServer } from 'node:net';
import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExtensionBridge } from './bridge.js';
import { defaultPeerRange, findPeerPorts } from './peers.js';
import { DEFAULT_WS_PORT, PROTO_VERSION, WS_PORT_FALLBACK_ATTEMPTS } from './protocol.js';

/** A bridge that looks at no real ports, so a test never depends on the helpers running on the machine. */
function quietBridge(extra: ConstructorParameters<typeof ExtensionBridge>[0] = {}): ExtensionBridge {
    return new ExtensionBridge({ port: 0, requireSessionToken: false, discoverPeers: async () => [], ...extra });
}

async function freePort(): Promise<number> {
    const s = createTcpServer();
    await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
    const port = (s.address() as AddressInfo).port;
    await new Promise<void>((resolve) => s.close(() => resolve()));
    return port;
}

describe('findPeerPorts: other helpers on this computer', () => {
    let a: ExtensionBridge;
    let b: ExtensionBridge;
    let silent: TcpServer;
    const silentSockets = new Set<import('node:net').Socket>();
    let web: HttpServer;
    let silentPort: number;
    let webPort: number;
    let nothingPort: number;

    beforeAll(async () => {
        a = quietBridge();
        b = quietBridge();
        await a.start();
        await b.start();
        // Something that accepts connections but never speaks, and an ordinary web server: neither is a helper.
        silent = createTcpServer((s) => {
            silentSockets.add(s);
            s.on('close', () => silentSockets.delete(s));
        });
        await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
        silentPort = (silent.address() as AddressInfo).port;
        web = createHttpServer((_req, res) => res.end('hello'));
        await new Promise<void>((resolve) => web.listen(0, '127.0.0.1', resolve));
        webPort = (web.address() as AddressInfo).port;
        nothingPort = await freePort();
    });

    afterAll(async () => {
        await a.stop();
        await b.stop();
        for (const s of silentSockets) {
            s.destroy();
        }
        await new Promise<void>((resolve) => silent.close(() => resolve()));
        web.closeAllConnections();
        await new Promise<void>((resolve) => web.close(() => resolve()));
    });

    it('reports the other helper and nothing else', async () => {
        const ports = [a.boundPort, b.boundPort, silentPort, webPort, nothingPort];
        expect(await findPeerPorts({ selfPort: a.boundPort, ports, timeoutMs: 400 })).toEqual([b.boundPort]);
        expect(await findPeerPorts({ selfPort: b.boundPort, ports, timeoutMs: 400 })).toEqual([a.boundPort]);
    });

    it('lists several helpers, sorted, and leaves out its own port', async () => {
        const c = quietBridge();
        await c.start();
        try {
            const found = await findPeerPorts({ selfPort: a.boundPort, ports: [c.boundPort, b.boundPort, a.boundPort], timeoutMs: 400 });
            expect(found).toEqual([b.boundPort, c.boundPort].sort((x, y) => x - y));
        } finally {
            await c.stop();
        }
    });

    it('does not leave a session behind on the helper it asked', async () => {
        await findPeerPorts({ selfPort: a.boundPort, ports: [b.boundPort], timeoutMs: 400 });
        expect(b.isExtensionConnected()).toBe(false);
        expect(b.listProfiles()).toEqual([]);
    });

    it('looks at the helper range by default: 32 ports from 18791', () => {
        const range = defaultPeerRange();
        expect(range).toHaveLength(WS_PORT_FALLBACK_ATTEMPTS);
        expect(range[0]).toBe(DEFAULT_WS_PORT);
        expect(range[range.length - 1]).toBe(DEFAULT_WS_PORT + WS_PORT_FALLBACK_ATTEMPTS - 1);
    });
});

/** Collect messages from a socket until one satisfies the test, or give up. */
function waitFor(
    c: WebSocket,
    test: (m: { type?: string; payload?: Record<string, unknown> }) => boolean,
    ms = 3000
): Promise<{ type?: string; payload?: Record<string, unknown> }> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out waiting for a matching frame')), ms);
        c.on('message', (d) => {
            try {
                const m = JSON.parse(d.toString()) as { type?: string; payload?: Record<string, unknown> };
                if (test(m)) {
                    clearTimeout(timer);
                    resolve(m);
                }
            } catch {
                /* not JSON */
            }
        });
    });
}

function open(port: number): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
        const c = new WebSocket(`ws://127.0.0.1:${port}`);
        c.once('open', () => {
            c.send(
                JSON.stringify({
                    proto: PROTO_VERSION,
                    type: 'session.open',
                    id: 'open-1',
                    payload: { token: '', extensionId: 'test', client: 'vitest', clientVersion: '0', instanceId: 'instance-0001' }
                })
            );
            resolve(c);
        });
        c.once('error', reject);
    });
}

describe('the helper announces the other helpers to the extension', () => {
    it('puts the peer list in pings, without the helper itself, sorted', async () => {
        const bridge = quietBridge({
            discoverPeers: async (self) => [18795, self, 18793],
            pingIntervalMs: 60,
            peerRefreshMs: 30
        });
        await bridge.start();
        try {
            const c = await open(bridge.boundPort);
            const ping = await waitFor(c, (m) => m.type === 'ping' && Array.isArray(m.payload?.['peers']) && (m.payload['peers'] as number[]).length > 0);
            expect(ping.payload?.['peers']).toEqual([18793, 18795]);
            expect(bridge.getPeerPorts()).toEqual([18793, 18795]);
            c.close();
        } finally {
            await bridge.stop();
        }
    });

    it('tells a newly connected extension straight away, not after the next regular ping', async () => {
        const bridge = quietBridge({ discoverPeers: async () => [18796], pingIntervalMs: 60_000 });
        await bridge.start();
        try {
            const c = new WebSocket(`ws://127.0.0.1:${bridge.boundPort}`);
            const ping = waitFor(c, (m) => m.type === 'ping' && (m.payload?.['peers'] as number[] | undefined)?.[0] === 18796, 3000);
            await new Promise<void>((resolve, reject) => {
                c.once('open', () => resolve());
                c.once('error', reject);
            });
            c.send(
                JSON.stringify({
                    proto: PROTO_VERSION,
                    type: 'session.open',
                    id: 'open-1',
                    payload: { token: '', extensionId: 'test', client: 'vitest', clientVersion: '0', instanceId: 'instance-0002' }
                })
            );
            // The regular ping is a minute away, so this one is the immediate announcement.
            expect((await ping).payload?.['peers']).toEqual([18796]);
            c.close();
        } finally {
            await bridge.stop();
        }
    });

    it('a failing look for peers never breaks a connection', async () => {
        const bridge = quietBridge({
            discoverPeers: async () => {
                throw new Error('probe failed');
            }
        });
        await bridge.start();
        try {
            const c = await open(bridge.boundPort);
            const opened = await waitFor(c, (m) => m.type === 'session.opened');
            expect(opened.payload?.['peers']).toEqual([]);
            expect(bridge.isExtensionConnected()).toBe(true);
            c.close();
        } finally {
            await bridge.stop();
        }
    });
});

describe('what another program on the port cannot do', () => {
    it('a helper answers the ping with a pong and nothing else before login', async () => {
        const bridge = quietBridge();
        await bridge.start();
        try {
            const c = new WebSocket(`ws://127.0.0.1:${bridge.boundPort}`);
            await new Promise<void>((resolve, reject) => {
                c.once('open', () => resolve());
                c.once('error', reject);
            });
            const pong = waitFor(c, (m) => m.type === 'pong');
            c.send(JSON.stringify({ proto: PROTO_VERSION, type: 'ping', id: 'probe-1', payload: {} }));
            await pong;
            expect(bridge.isExtensionConnected()).toBe(false);
            c.close();
        } finally {
            await bridge.stop();
        }
    });
});
