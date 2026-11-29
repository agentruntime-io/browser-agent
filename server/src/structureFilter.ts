// SPDX-License-Identifier: Apache-2.0
/**
 * Filter interactive nodes from browser_get_page_structure for browser_find_nodes.
 */
export type StructureNodeLike = {
    ref: string;
    role: string;
    name?: string;
    tag?: string;
    inputType?: string;
    hint?: string;
    disabled?: boolean;
};

export type NodeFilters = {
    roleContains?: string;
    nameContains?: string;
    tag?: string;
    inputType?: string;
    disabled?: boolean;
};

export function filterStructureNodes(nodes: StructureNodeLike[], filters: NodeFilters): StructureNodeLike[] {
    const rc = filters.roleContains?.trim().toLowerCase();
    const nc = filters.nameContains?.trim().toLowerCase();
    const tg = filters.tag?.trim().toLowerCase();
    const it = filters.inputType?.trim().toLowerCase();
    const dis = filters.disabled;

    return nodes.filter((n) => {
        if (rc && !n.role.toLowerCase().includes(rc)) return false;
        const nameHay = `${n.name ?? ''} ${n.hint ?? ''}`.toLowerCase();
        if (nc && !nameHay.includes(nc)) return false;
        if (tg && (n.tag ?? '').toLowerCase() !== tg) return false;
        if (it && (n.inputType ?? '').toLowerCase() !== it) return false;
        if (dis !== undefined && !!n.disabled !== dis) return false;
        return true;
    });
}
