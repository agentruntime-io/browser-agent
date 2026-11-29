// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { filterStructureNodes, type StructureNodeLike } from './structureFilter.js';

const sample: StructureNodeLike[] = [
    { ref: 'e1', role: 'button', name: 'Submit', tag: 'button', disabled: false },
    { ref: 'e2', role: 'textbox', name: 'Email', tag: 'input', inputType: 'email', disabled: false },
    { ref: 'e3', role: 'checkbox', name: 'Remember', tag: 'input', inputType: 'checkbox', disabled: true }
];

describe('filterStructureNodes', () => {
    it('filters by roleContains', () => {
        const r = filterStructureNodes(sample, { roleContains: 'text' });
        expect(r.map((n) => n.ref)).toEqual(['e2']);
    });

    it('filters by nameContains across hint', () => {
        const nodes: StructureNodeLike[] = [
            { ref: 'a', role: 'button', name: '', hint: 'Save draft', tag: 'button' }
        ];
        const r = filterStructureNodes(nodes, { nameContains: 'draft' });
        expect(r).toHaveLength(1);
    });

    it('filters by tag and inputType', () => {
        const r = filterStructureNodes(sample, { tag: 'input', inputType: 'checkbox' });
        expect(r.map((n) => n.ref)).toEqual(['e3']);
    });

    it('filters by disabled', () => {
        expect(filterStructureNodes(sample, { disabled: true }).map((n) => n.ref)).toEqual(['e3']);
        expect(filterStructureNodes(sample, { disabled: false }).map((n) => n.ref)).toEqual([
            'e1',
            'e2'
        ]);
    });
});
