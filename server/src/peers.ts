// SPDX-License-Identifier: Apache-2.0
import WebSocket from 'ws';
import { DEFAULT_WS_PORT, PROTO_VERSION, WS_PORT_FALLBACK_ATTEMPTS } from './protocol.js';

/**
 * Finding the other helpers on this computer, so the extension does not have to guess.
 *
 * Every AI app starts its own helper, and a helper whose usual port is taken moves to the next free one. The extension only
 * tries a few fixed ports by itself (each refused attempt is logged by Chrome as an error), so a helper on an unusual port
 * was never found. A helper can look at the whole range cheaply, because Node logs nothing when a connection is refused,
 * and it tells the extension what it found (in `session.opened` and in every ping). The extension then connects to exactly
 * those ports: no scan, no refused attempts.
 */

/** The ports a helper may end up on (its own fall-forward range). */
export function defaultPeerRange(): number[] {
    return Array.from({ length: WS_PORT_FALLBACK_ATTEMPTS }, (_, i) => DEFAULT_WS_PORT + i);
}

/** True when something on `port` answers a protocol ping with a pong. The bridge answers a ping before any login. */
function isBridge(port: number, timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
        let done = false;
        const probeId = 'peer-probe';
        const ws = new WebSocket(`ws://127.0.0.1:${port}`, { handshakeTimeout: timeoutMs });
        const finish = (ok: boolean): void => {
            if (done) {
                return;
            }
            done = true;
            clearTimeout(timer);
            try {
                ws.terminate();
            } catch {
                /* already gone */
            }
            resolve(ok);
        };
        const timer = setTimeout(() => finish(false), timeoutMs);
        ws.on('open', () => {
            ws.send(JSON.stringify({ proto: PROTO_VERSION, type: 'ping', id: probeId, payload: {} }));
        });
        ws.on('message', (data) => {
            try {
                const m = JSON.parse(String(data)) as { type?: unknown; id?: unknown };
                finish(m.type === 'pong' && m.id === probeId);
            } catch {
                finish(false);
            }
        });
        ws.on('error', () => finish(false));
        ws.on('close', () => finish(false));
    });
}

/**
 * Ports, other than `selfPort`, where another browser-agent helper is listening. Sorted. A plain web server or any other
 * program on one of the ports does not answer the ping with a pong and is not reported.
 */
export async function findPeerPorts(options: { selfPort: number; ports?: number[]; timeoutMs?: number }): Promise<number[]> {
    const timeoutMs = options.timeoutMs ?? 400;
    const ports = (options.ports ?? defaultPeerRange()).filter((p) => p !== options.selfPort);
    const found = await Promise.all(ports.map(async (p) => ((await isBridge(p, timeoutMs)) ? p : 0)));
    return found.filter((p) => p > 0).sort((a, b) => a - b);
}
