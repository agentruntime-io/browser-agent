// SPDX-License-Identifier: Apache-2.0
import type { AutomationBackend } from './automationBackend.js';
import { filterStructureNodes, type StructureNodeLike } from './structureFilter.js';
import { callExt, tf } from './toolHelpers.js';

export type FillAndSubmitArgs = {
    ref: string;
    value: string;
    tabId?: number;
    frameId?: number;
    clearFirst?: boolean;
    submitNameContains?: string;
    timeoutMs?: number;
};

export async function fillAndSubmit(
    bridge: AutomationBackend,
    args: FillAndSubmitArgs
): Promise<Record<string, unknown>> {
    const before = (await callExt(
        bridge,
        'get_current_tab',
        tf(args, {}),
        'browser_fill_and_submit',
        30_000
    )) as Record<string, unknown>;
    const urlBefore = String(before['url'] ?? '');

    await callExt(
        bridge,
        'fill_input',
        tf(args, { ref: args.ref, value: args.value, clearFirst: args.clearFirst ?? true }),
        'browser_fill_and_submit'
    );
    await callExt(
        bridge,
        'press_key',
        tf(args, { ref: args.ref, key: 'Enter' }),
        'browser_fill_and_submit'
    );

    const timeoutMs = args.timeoutMs ?? 5000;
    await callExt(
        bridge,
        'wait_for',
        tf(args, { timeoutMs, pollMs: 300 }),
        'browser_fill_and_submit',
        timeoutMs + 5000
    ).catch(() => null);

    let after = (await callExt(
        bridge,
        'get_current_tab',
        tf(args, {}),
        'browser_fill_and_submit'
    )) as Record<string, unknown>;
    let urlAfter = String(after['url'] ?? '');
    let submitMethod: 'enter' | 'click' | 'none' = urlAfter !== urlBefore ? 'enter' : 'none';

    if (submitMethod === 'none') {
        const nameNeedle = args.submitNameContains ?? 'submit';
        const structure = (await callExt(
            bridge,
            'get_page_structure',
            tf(args, { maxNodes: 500, includeRects: true, viewportOnly: true }),
            'browser_fill_and_submit'
        )) as Record<string, unknown>;
        const nodes = structure['nodes'] as StructureNodeLike[] | undefined;
        const matches = Array.isArray(nodes)
            ? filterStructureNodes(nodes, {
                  nameContains: nameNeedle,
                  roleContains: 'button'
              })
            : [];
        const submit =
            matches.find((n) => /submit|search/i.test(n.name ?? '')) ??
            matches[0];
        if (submit?.ref) {
            await callExt(
                bridge,
                'click_element',
                tf(args, { ref: submit.ref }),
                'browser_fill_and_submit'
            );
            await callExt(
                bridge,
                'wait_for',
                tf(args, { timeoutMs, pollMs: 300 }),
                'browser_fill_and_submit',
                timeoutMs + 5000
            ).catch(() => null);
            after = (await callExt(
                bridge,
                'get_current_tab',
                tf(args, {}),
                'browser_fill_and_submit'
            )) as Record<string, unknown>;
            urlAfter = String(after['url'] ?? '');
            submitMethod = urlAfter !== urlBefore ? 'click' : 'none';
        }
    }

    return {
        filled: true,
        submitted: urlAfter !== urlBefore,
        submitMethod,
        urlBefore,
        url: urlAfter,
        tabId: after['tabId'],
        ref: args.ref
    };
}
