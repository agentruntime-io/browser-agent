// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
    assertWireEnvelope,
    parseJsonFrame,
    PROTO_VERSION,
    ProtocolError
} from './protocol.js';

describe('protocol', () => {
    it('parseJsonFrame rejects oversized', () => {
        expect(() => parseJsonFrame('x'.repeat(20), 10)).toThrow(ProtocolError);
    });

    it('assertWireEnvelope validates proto', () => {
        expect(() =>
            assertWireEnvelope({ proto: 99, type: 'ping', id: null })
        ).toThrow(ProtocolError);
    });

    it('assertWireEnvelope accepts v1', () => {
        const env = assertWireEnvelope({
            proto: PROTO_VERSION,
            type: 'request',
            id: 'abc',
            payload: { method: 'wait', params: {} }
        });
        expect(env.type).toBe('request');
    });
});
