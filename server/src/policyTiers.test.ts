// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { policyTiersAppendix } from './policyTiers.js';

describe('policyTiers', () => {
    it('documents LIGHT and HEAVY tiers', () => {
        const text = policyTiersAppendix();
        expect(text).toContain('LIGHT');
        expect(text).toContain('HEAVY');
    });
});
