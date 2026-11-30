// SPDX-License-Identifier: Apache-2.0
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import {
    assertWireEnvelope,
    type BridgeRequestPayload,
    type BridgeResponseErrorPayload,
    type BridgeResponsePayload,
    DEFAULT_MAX_PAYLOAD_BYTES,
    DEFAULT_WS_PORT,
    WS_PORT_FALLBACK_ATTEMPTS,
    parseJsonFrame,
    PROTO_VERSION,
    ProtocolError,
    type SessionOpenPayload,
    type WireEnvelope
} from './protocol.js';
import type { ExtensionBackend, ProfileInfo } from './automationBackend.js';
import { findPeerPorts } from './peers.js';

export { ProtocolError } from './protocol.js';

const SERVER_VERSION = '0.1.0';

export interface ExtensionBridgeOptions {
    port?: number;
    maxPayloadBytes?: number;
    /** If false, skip the token check (`--insecure-no-token`, tests). The Origin check stays on either way. */
    requireSessionToken?: boolean;
    /** The token the extension must send. Default: a random one for this process (main.ts passes the shared one from bridgeToken.ts). */
    sessionToken?: string;
    /**
     * Finds the other helpers on this computer (their ports), so the extension can connect to them without scanning.
     * Default: look at the helper port range (peers.ts). Tests pass their own.
     */
    discoverPeers?: (selfPort: number) => Promise<number[]>;
    /** How often the peer list is refreshed (default 20 s). */
    peerRefreshMs?: number;
    /** How often a ping, which carries the peer list, is sent to the extension (default 25 s). */
    pingIntervalMs?: number;
}

/**
 * Origins that may open a bridge connection: the extension's own (`chrome-extension://<id>`, `moz-extension://<id>`).
 * A browser always sends an Origin header on a WebSocket handshake and a web page cannot change or drop it, so this is
 * what stops a page open in the same browser from connecting to 127.0.0.1 and posing as the extension.
 * A handshake with no Origin at all comes from a program, not a page (the test suite, a script); the session token is
 * what guards that case.
 */
const EXTENSION_ORIGIN = /^(?:chrome|moz)-extension:\/\/[A-Za-z0-9-]{8,64}$/;

export function isAllowedOrigin(origin: string | undefined): boolean {
    return origin === undefined || EXTENSION_ORIGIN.test(origin);
}

type ExtConn = {
    socket: WebSocket;
    instanceId: string;
    label: string;
    sessionId: string;
    connectedAt: number;
    lastActiveAt: number;
    /** Last time a window of this Chrome profile got focus (0 = never reported). */
    lastFocusedAt: number;
};

type Pending = {
    instanceId: string;
    resolve: (value: unknown) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
};

/**
 * WebSocket server that accepts a single authenticated extension connection
 * and exchanges request/response frames (docs/MESSAGES.md).
 */
export class ExtensionBridge implements ExtensionBackend {
    readonly mode = 'extension' as const;
    readonly sessionSecret: string;
    readonly port: number;
    /** Actual listening port (equals `port` unless `port` was `0`). */
    boundPort: number;
    private readonly maxPayloadBytes: number;
    private readonly requireSessionToken: boolean;
    private wss: WebSocketServer | null = null;
    /** One connection per extension install (Chrome profile), keyed by instanceId. */
    private exts = new Map<string, ExtConn>();
    /** Explicit profile choice; otherwise the earliest connected extension receives requests. */
    private selected: string | null = null;
    /** profile instanceId -> tab id used when a call names none (set with browser_use_tab / browser_tab_open use:true). */
    private defaultTabs = new Map<string, number>();
    private pending = new Map<string, Pending>();
    private pingTimer: ReturnType<typeof setInterval> | null = null;
    /** Other helpers found on this computer (ports), told to the extension in session.opened and in every ping. */
    private peers: number[] = [];
    private peerTimer: ReturnType<typeof setInterval> | null = null;
    private readonly discoverPeers: (selfPort: number) => Promise<number[]>;
    private readonly peerRefreshMs: number;
    private readonly pingIntervalMs: number;

    constructor(options: ExtensionBridgeOptions = {}) {
        this.port = options.port ?? DEFAULT_WS_PORT;
        this.maxPayloadBytes = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
        this.requireSessionToken = options.requireSessionToken ?? true;
        this.sessionSecret = options.sessionToken ?? randomBytes(32).toString('base64url');
        this.boundPort = this.port;
        this.discoverPeers = options.discoverPeers ?? ((selfPort) => findPeerPorts({ selfPort }));
        this.peerRefreshMs = options.peerRefreshMs ?? 20_000;
        this.pingIntervalMs = options.pingIntervalMs ?? 25_000;
    }

    /** Look for other helpers now. A failure keeps the last list: the list is a convenience, never a reason to fail. */
    private async refreshPeers(): Promise<void> {
        try {
            const found = await this.discoverPeers(this.boundPort);
            this.peers = found.filter((p) => Number.isInteger(p) && p !== this.boundPort).sort((a, b) => a - b);
        } catch {
            /* keep the last list */
        }
    }

    /** The ports of the other helpers found so far. */
    getPeerPorts(): number[] {
        return [...this.peers];
    }

    /** Refused origins already logged, so a page that retries in a loop cannot flood the log. */
    private readonly refusedOrigins = new Set<string>();

    private verifyClient(
        info: { origin: string; secure: boolean; req: IncomingMessage },
        done: (allow: boolean, code?: number, message?: string) => void
    ): void {
        const origin = info.req.headers.origin;
        if (isAllowedOrigin(origin)) {
            done(true);
            return;
        }
        const shown = JSON.stringify(String(origin).slice(0, 80));
        if (!this.refusedOrigins.has(shown) && this.refusedOrigins.size < 20) {
            this.refusedOrigins.add(shown);
            console.warn(`[bridge] refused a connection from origin ${shown}: only the browser extension may connect`);
        }
        done(false, 403, 'Forbidden: origin not allowed');
    }

    private tokenMatches(given: unknown): boolean {
        if (typeof given !== 'string') {
            return false;
        }
        const a = Buffer.from(given);
        const b = Buffer.from(this.sessionSecret);
        return a.length === b.length && timingSafeEqual(a, b);
    }

    requiresSessionToken(): boolean {
        return this.requireSessionToken;
    }

    /** Base64url token printed for the operator (stderr). */
    getSessionToken(): string {
        return this.sessionSecret;
    }

    isExtensionConnected(): boolean {
        return this.pickConn() !== null;
    }

    private openConns(): ExtConn[] {
        return [...this.exts.values()].filter((c) => c.socket.readyState === 1).sort((a, b) => a.connectedAt - b.connectedAt);
    }

    private pickConn(): ExtConn | null {
        if (this.selected) {
            const c = this.exts.get(this.selected);
            if (c && c.socket.readyState === 1) {
                return c;
            }
        }
        // Default: the profile the user focused most recently, else the one that connected first.
        const open = this.openConns();
        const focused = open.filter((c) => c.lastFocusedAt > 0).sort((a, b) => b.lastFocusedAt - a.lastFocusedAt);
        return focused[0] ?? open[0] ?? null;
    }

    getDefaultTab(): number | null {
        const c = this.pickConn();
        return c ? (this.defaultTabs.get(c.instanceId) ?? null) : null;
    }

    setDefaultTab(tabId: number | null): void {
        const c = this.pickConn();
        if (!c) {
            return;
        }
        if (tabId === null) {
            this.defaultTabs.delete(c.instanceId);
        } else {
            this.defaultTabs.set(c.instanceId, tabId);
        }
    }

    listProfiles(): ProfileInfo[] {
        const active = this.pickConn()?.instanceId;
        return this.openConns().map((c) => ({
            instanceId: c.instanceId,
            label: c.label,
            connectedAt: c.connectedAt,
            lastActiveAt: c.lastActiveAt,
            lastFocusedAt: c.lastFocusedAt,
            selected: this.selected === c.instanceId,
            active: active === c.instanceId
        }));
    }

    selectProfile(query: string | null): ProfileInfo | null {
        if (query === null || query.trim() === '') {
            this.selected = null;
            return null;
        }
        const q = query.trim().toLowerCase();
        const conns = this.openConns();
        let hits = conns.filter((c) => c.label.toLowerCase() === q);
        if (hits.length === 0) {
            hits = conns.filter((c) => c.instanceId.toLowerCase().startsWith(q) || c.label.toLowerCase().includes(q));
        }
        if (hits.length === 0) {
            throw new ProtocolError(
                `No connected Chrome profile matches "${query}". Connected: ${conns.map((c) => c.label).join(', ') || 'none'}.`,
                'invalid_params'
            );
        }
        if (hits.length > 1) {
            throw new ProtocolError(
                `"${query}" matches several profiles (${hits.map((c) => c.label).join(', ')}). Use the full label or id.`,
                'invalid_params'
            );
        }
        this.selected = hits[0]!.instanceId;
        return this.listProfiles().find((p) => p.instanceId === this.selected) ?? null;
    }

    isReady(): boolean {
        return this.isExtensionConnected();
    }

    async start(): Promise<void> {
        if (this.wss) {
            return;
        }

        const listen = (port: number): Promise<WebSocketServer> =>
            new Promise((resolve, reject) => {
                const wss = new WebSocketServer({
                    host: '127.0.0.1',
                    port,
                    verifyClient: (info, done) => this.verifyClient(info, done)
                });
                wss.once('listening', () => resolve(wss));
                wss.once('error', (err: NodeJS.ErrnoException) => {
                    try {
                        wss.close();
                    } catch {
                        /* ignore */
                    }
                    reject(err);
                });
            });

        let wss: WebSocketServer | undefined;
        if (this.port === 0) {
            wss = await listen(0);
        } else {
            const attempts = Math.max(1, WS_PORT_FALLBACK_ATTEMPTS);
            for (let i = 0; i < attempts; i++) {
                const candidate = this.port + i;
                if (candidate >= 65536) {
                    break;
                }
                try {
                    wss = await listen(candidate);
                    if (i > 0) {
                        console.error(
                            `[browser-automation] WebSocket 127.0.0.1:${this.port} in use (EADDRINUSE); bound ${candidate} instead. Set extension port to ${candidate} or free ${this.port}.`
                        );
                    }
                    break;
                } catch (err) {
                    const e = err as NodeJS.ErrnoException;
                    if (e.code !== 'EADDRINUSE') {
                        throw err;
                    }
                }
            }
            if (!wss) {
                throw new Error(
                    `Could not bind WebSocket on 127.0.0.1:${this.port}–${this.port + attempts - 1} (all in use). Set BROWSER_AGENT_WS_PORT or free a port.`
                );
            }
        }

        this.wss = wss;
        this.wss.on('connection', (socket: WebSocket, req) => {
            void this.onConnection(socket, req.socket.remoteAddress ?? '');
        });

        const addr = this.wss.address();
        if (typeof addr === 'object' && addr !== null) {
            this.boundPort = (addr as AddressInfo).port;
        }

        // Look for other helpers now and then, off the connection path: nothing here can slow a connection or make it fail.
        void this.refreshPeers();
        this.peerTimer = setInterval(() => void this.refreshPeers(), this.peerRefreshMs);
        this.peerTimer.unref();
    }

    async stop(): Promise<void> {
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
        if (this.peerTimer) {
            clearInterval(this.peerTimer);
            this.peerTimer = null;
        }
        for (const [, p] of this.pending) {
            clearTimeout(p.timer);
            p.reject(new Error('bridge stopped'));
        }
        this.pending.clear();
        for (const c of this.exts.values()) {
            c.socket.close();
        }
        this.exts.clear();
        await new Promise<void>((resolve) => {
            if (!this.wss) {
                resolve();
                return;
            }
            this.wss.close(() => resolve());
            this.wss = null;
        });
    }

    /**
     * Send a `request` frame and wait for matching `response` from the extension.
     */
    async sendRequest(
        method: string,
        params: Record<string, unknown>,
        meta?: BridgeRequestPayload['meta'],
        deadlineMs = 30_000
    ): Promise<unknown> {
        const conn = this.pickConn();
        if (!conn) {
            throw new ProtocolError('Extension not connected', 'not_connected');
        }
        conn.lastActiveAt = Date.now();
        const id = randomUUID();
        const payload: BridgeRequestPayload = {
            method,
            params,
            meta: { ...meta, deadlineMs }
        };
        const frame: WireEnvelope = {
            proto: PROTO_VERSION,
            type: 'request',
            id,
            payload
        };

        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new ProtocolError(`Request timeout: ${method}`, 'timeout'));
            }, deadlineMs);
            this.pending.set(id, {
                instanceId: conn.instanceId,
                resolve: (v) => {
                    clearTimeout(timer);
                    resolve(v);
                },
                reject: (e) => {
                    clearTimeout(timer);
                    reject(e);
                },
                timer
            });
            conn.socket.send(JSON.stringify(frame));
        });
    }

    private onConnection(socket: WebSocket, remoteAddr: string): void {
        let opened = false;
        let myInstance: string | null = null;

        socket.on('message', (data: RawData) => {
            try {
                const raw = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
                const parsed = parseJsonFrame(raw, this.maxPayloadBytes);
                const env = assertWireEnvelope(parsed);

                if (env.type === 'ping' && env.id) {
                    socket.send(
                        JSON.stringify({ proto: PROTO_VERSION, type: 'pong', id: env.id, payload: {} })
                    );
                    return;
                }
                if (env.type === 'pong') {
                    return;
                }

                if (!opened) {
                    if (env.type !== 'session.open') {
                        socket.send(
                            JSON.stringify({
                                proto: PROTO_VERSION,
                                type: 'error',
                                id: env.id,
                                payload: {
                                    code: 'unauthorized',
                                    message: 'Expected session.open first'
                                }
                            })
                        );
                        socket.close(4001, 'session_required');
                        return;
                    }
                    const ok = this.trySessionOpen(socket, env);
                    if (ok) {
                        opened = true;
                        const pl = env.payload as SessionOpenPayload;
                        const instanceId =
                            typeof pl.instanceId === 'string' && pl.instanceId.length >= 8 ? pl.instanceId : randomUUID();
                        const label =
                            typeof pl.label === 'string' && pl.label.trim() ? pl.label.trim().slice(0, 60) : `profile-${instanceId.slice(0, 4)}`;
                        const old = this.exts.get(instanceId);
                        if (old && old.socket !== socket) {
                            // Same install reconnecting (e.g. its worker restarted): the new socket replaces the stale one.
                            old.socket.close(4010, 'replaced');
                        }
                        myInstance = instanceId;
                        const sessionId = randomUUID();
                        this.exts.set(instanceId, {
                            socket,
                            instanceId,
                            label,
                            sessionId,
                            connectedAt: old?.connectedAt ?? Date.now(),
                            lastActiveAt: Date.now(),
                            lastFocusedAt: old?.lastFocusedAt ?? 0
                        });
                        this.ensurePing();

                        socket.send(
                            JSON.stringify({
                                proto: PROTO_VERSION,
                                type: 'session.opened',
                                id: env.id,
                                payload: {
                                    sessionId,
                                    instanceId,
                                    label,
                                    profileCount: this.exts.size,
                                    serverVersion: SERVER_VERSION,
                                    bridgePort: this.boundPort,
                                    peers: this.peers,
                                    limits: {
                                        maxPayloadBytes: this.maxPayloadBytes,
                                        maxNodes: 5000
                                    }
                                }
                            })
                        );
                        // The list in session.opened can be empty or old (the first look may still be running). Tell the
                        // extension the fresh list as soon as it is ready, so it does not wait for the next regular ping.
                        void this.refreshPeers().then(() => {
                            if (socket.readyState === 1) {
                                socket.send(
                                    JSON.stringify({ proto: PROTO_VERSION, type: 'ping', id: randomUUID(), payload: { peers: this.peers } })
                                );
                            }
                        });
                    }
                    return;
                }

                if (env.type === 'response' && env.id) {
                    this.handleResponseFromExtension(env.id, env.payload);
                    return;
                }
                if (env.type === 'event') {
                    const pl = env.payload as { kind?: string } | null;
                    if (pl && pl.kind === 'focus' && myInstance) {
                        const c = this.exts.get(myInstance);
                        if (c && c.socket === socket) {
                            c.lastFocusedAt = Date.now();
                        }
                        return;
                    }
                    console.error('[extension:event]', JSON.stringify(env.payload));
                    return;
                }
            } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                console.error('[bridge] message error', msg);
                socket.close(4002, 'protocol_error');
            }
        });

        socket.on('close', () => {
            if (myInstance && this.exts.get(myInstance)?.socket === socket) {
                this.exts.delete(myInstance);
                this.defaultTabs.delete(myInstance);
                for (const [id, p] of this.pending) {
                    if (p.instanceId === myInstance) {
                        clearTimeout(p.timer);
                        p.reject(new ProtocolError('Extension disconnected', 'not_connected'));
                        this.pending.delete(id);
                    }
                }
            }
        });
    }

    private trySessionOpen(socket: WebSocket, env: WireEnvelope): boolean {
        const p = env.payload;
        if (p === null || typeof p !== 'object' || Array.isArray(p)) {
            this.sendWireError(socket, env.id, 'invalid_params', 'session.open payload invalid');
            socket.close(4003, 'bad_session');
            return false;
        }
        const pl = p as SessionOpenPayload;
        if (this.requireSessionToken) {
            if (!this.tokenMatches(pl.token)) {
                console.warn('[bridge] bad session token');
                this.sendWireError(socket, env.id, 'unauthorized', 'Invalid session token');
                socket.close(4001, 'unauthorized');
                return false;
            }
        }
        return true;
    }

    private sendWireError(socket: WebSocket, id: string | null, code: string, message: string): void {
        socket.send(
            JSON.stringify({
                proto: PROTO_VERSION,
                type: 'error',
                id,
                payload: { code, message }
            })
        );
    }

    private ensurePing(): void {
        if (this.pingTimer) {
            return;
        }
        this.pingTimer = setInterval(() => {
            for (const c of this.exts.values()) {
                if (c.socket.readyState === 1) {
                    c.socket.send(
                        JSON.stringify({ proto: PROTO_VERSION, type: 'ping', id: randomUUID(), payload: { peers: this.peers } })
                    );
                }
            }
        }, this.pingIntervalMs);
    }

    private handleResponseFromExtension(id: string, payload: unknown): void {
        const pending = this.pending.get(id);
        if (!pending) {
            console.warn('[bridge] orphan response id', id);
            return;
        }
        this.pending.delete(id);
        clearTimeout(pending.timer);

        if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
            pending.reject(new ProtocolError('Invalid response payload', 'internal'));
            return;
        }
        const pl = payload as BridgeResponsePayload | BridgeResponseErrorPayload;
        if ('ok' in pl && pl.ok === true) {
            pending.resolve(pl.result);
            return;
        }
        if ('ok' in pl && pl.ok === false && pl.error) {
            const e = pl.error;
            pending.reject(
                new ProtocolError(e.message ?? 'Extension error', e.code ?? 'internal')
            );
            return;
        }
        pending.reject(new ProtocolError('Malformed response', 'internal'));
    }
}

export function getDefaultPortFromEnv(): number {
    const n = parseInt(process.env['BROWSER_AGENT_WS_PORT'] ?? '', 10);
    return Number.isFinite(n) && n > 0 && n < 65536 ? n : DEFAULT_WS_PORT;
}
