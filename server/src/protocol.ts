// SPDX-License-Identifier: Apache-2.0
/**
 * Wire protocol v1 — see docs/MESSAGES.md
 */

export const PROTO_VERSION = 1;
export const DEFAULT_MAX_PAYLOAD_BYTES = 10 * 1024 * 1024;
/** Uncommon loopback port — extension and MCP default here; server tries N+1… on EADDRINUSE. */
export const DEFAULT_WS_PORT = 18_791;
/** How many consecutive ports to try starting at the preferred port (inclusive). */
export const WS_PORT_FALLBACK_ATTEMPTS = 32;

export type WireType =
    | 'session.open'
    | 'session.opened'
    | 'request'
    | 'response'
    | 'event'
    | 'ping'
    | 'pong'
    | 'error';

export interface WireEnvelope {
    proto: number;
    type: WireType;
    id: string | null;
    payload?: unknown;
}

export interface SessionOpenPayload {
    token: string;
    extensionId: string;
    client: string;
    clientVersion: string;
    /** Stable id of this extension install (one per Chrome profile). */
    instanceId?: string;
    /** Human label of the Chrome profile (set in the extension popup). */
    label?: string;
}

export interface SessionOpenedPayload {
    sessionId: string;
    serverVersion: string;
    /** Loopback WebSocket port the bridge is listening on (same as BRIDGE_PORT on stderr). */
    bridgePort?: number;
    /** Ports of the other helpers this one found on the computer (see peers.ts). The extension connects to them. */
    peers?: number[];
    limits: { maxPayloadBytes: number; maxNodes: number };
}

/** Payload of a `ping` the helper sends every 25 s. `peers` is refreshed about every 20 s. */
export interface PingPayload {
    peers?: number[];
}

export interface BridgeRequestPayload {
    method: string;
    params: Record<string, unknown>;
    meta?: {
        deadlineMs?: number;
        mcpTool?: string;
        mcpRequestId?: string;
    };
}

export interface BridgeErrorBody {
    code: string;
    message: string;
    details?: Record<string, unknown>;
}

export interface BridgeResponsePayload {
    ok: true;
    result: unknown;
}

export interface BridgeResponseErrorPayload {
    ok: false;
    error: BridgeErrorBody;
}

export class ProtocolError extends Error {
    constructor(
        message: string,
        readonly code: string
    ) {
        super(message);
        this.name = 'ProtocolError';
    }
}

export function parseJsonFrame(
    raw: string,
    maxBytes: number = DEFAULT_MAX_PAYLOAD_BYTES
): unknown {
    const byteLength = Buffer.byteLength(raw, 'utf8');
    if (byteLength > maxBytes) {
        throw new ProtocolError('Frame exceeds maxPayloadBytes', 'payload_too_large');
    }
    try {
        return JSON.parse(raw) as unknown;
    } catch {
        throw new ProtocolError('Invalid JSON', 'invalid_json');
    }
}

export function assertWireEnvelope(parsed: unknown): WireEnvelope {
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new ProtocolError('Message must be a JSON object', 'invalid_envelope');
    }
    const o = parsed as Record<string, unknown>;
    if (o['proto'] !== PROTO_VERSION) {
        throw new ProtocolError(`Unsupported proto: ${String(o['proto'])}`, 'unsupported_proto');
    }
    if (typeof o['type'] !== 'string') {
        throw new ProtocolError('Missing type', 'invalid_envelope');
    }
    const id = o['id'];
    if (id !== null && id !== undefined && typeof id !== 'string') {
        throw new ProtocolError('id must be string or null', 'invalid_envelope');
    }
    return {
        proto: PROTO_VERSION,
        type: o['type'] as WireType,
        id: id === undefined ? null : (id as string | null),
        payload: o['payload']
    };
}

export function isRecord(x: unknown): x is Record<string, unknown> {
    return x !== null && typeof x === 'object' && !Array.isArray(x);
}
