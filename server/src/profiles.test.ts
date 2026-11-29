// SPDX-License-Identifier: Apache-2.0
import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExtensionBridge } from './bridge.js';
import { PROTO_VERSION } from './protocol.js';

type Client = { ws: WebSocket; requests: string[] };

/** Fake extension: answers every request with {answeredBy: label}. */
async function connect(port: number, instanceId: string, label: string): Promise<Client> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const requests: string[] = [];
    await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
    });
    const opened = new Promise<void>((resolve) => {
        ws.on('message', (d) => {
            const m = JSON.parse(d.toString()) as { type: string; id: string; payload: { method?: string } };
            if (m.type === 'session.opened') {
                resolve();
            } else if (m.type === 'request') {
                requests.push(m.payload.method ?? '');
                ws.send(
                    JSON.stringify({ proto: PROTO_VERSION, type: 'response', id: m.id, payload: { ok: true, result: { answeredBy: label } } })
                );
            }
        });
    });
    ws.send(
        JSON.stringify({
            proto: PROTO_VERSION,
            type: 'session.open',
            id: `open-${label}`,
            payload: { token: '', extensionId: 'x', client: 'test', clientVersion: '0', instanceId, label }
        })
    );
    await opened;
    return { ws, requests };
}

describe('multiple Chrome profiles on one bridge', () => {
    let bridge: ExtensionBridge;
    const clients: Client[] = [];

    beforeAll(async () => {
        bridge = new ExtensionBridge({ port: 0, requireSessionToken: false });
        await bridge.start();
    });
    afterAll(async () => {
        for (const c of clients) c.ws.close();
        await bridge.stop();
    });

    it('accepts two extensions and lists both; the earliest is the default', async () => {
        clients.push(await connect(bridge.boundPort, 'aaaaaaaa-1111', 'account-A'));
        clients.push(await connect(bridge.boundPort, 'bbbbbbbb-2222', 'account-B'));
        const list = bridge.listProfiles();
        expect(list.map((p) => p.label)).toEqual(['account-A', 'account-B']);
        expect(list.find((p) => p.active)?.label).toBe('account-A');
        expect(await bridge.sendRequest('get_tabs', {})).toEqual({ answeredBy: 'account-A' });
    });

    it('routes calls to the selected profile (label, case-insensitive, or id prefix)', async () => {
        bridge.selectProfile('ACCOUNT-b');
        expect(await bridge.sendRequest('get_tabs', {})).toEqual({ answeredBy: 'account-B' });
        bridge.selectProfile('aaaaaaaa');
        expect(await bridge.sendRequest('get_tabs', {})).toEqual({ answeredBy: 'account-A' });
        bridge.selectProfile(null);
        expect(bridge.listProfiles().some((p) => p.selected)).toBe(false);
    });

    it('rejects unknown and ambiguous profile names with the connected labels in the message', () => {
        expect(() => bridge.selectProfile('nope')).toThrow(/account-A, account-B/);
        expect(() => bridge.selectProfile('account')).toThrow(/several profiles/);
    });

    it('a reconnect with the same instance id replaces the old socket without duplicating', async () => {
        clients.push(await connect(bridge.boundPort, 'bbbbbbbb-2222', 'account-B'));
        expect(bridge.listProfiles().filter((p) => p.label === 'account-B')).toHaveLength(1);
        bridge.selectProfile('account-B');
        expect(await bridge.sendRequest('get_tabs', {})).toEqual({ answeredBy: 'account-B' });
        bridge.selectProfile(null);
    });

    it('falls back to the default when the selected profile disconnects', async () => {
        bridge.selectProfile('account-A');
        clients[0]!.ws.close();
        await new Promise((r) => setTimeout(r, 100));
        expect(bridge.listProfiles().map((p) => p.label)).toEqual(['account-B']);
        expect(await bridge.sendRequest('get_tabs', {})).toEqual({ answeredBy: 'account-B' });
    });
});
