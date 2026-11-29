// SPDX-License-Identifier: Apache-2.0
/** Task-tier policy appended to MCP server instructions (~/.ar_browser/skills mirror this). */
export function policyTiersAppendix(): string {
    return (
        ' First call: browser_get_current_tab. It returns the tab you will act on, the Chrome profile, the tab mode (follow, pinned or freeform) and what that mode lets you do. ' +
        'Task tiers: LIGHT (default) — Google search, open URL, single click/fill. ' +
        'Observe–act–verify loop: browser_get_current_tab → browser_find_nodes → act (fill/click/navigate) → verify with browser_get_current_tab or browser_wait_for (timeoutMs 3000–5000) → browser_get_page_text only if the user needs page content. ' +
        'Enter then submit button if URL unchanged. Minimal tools; no debug_snapshot. ' +
        'HEAVY — several sites in one task: full navigate discipline, quoted evidence per URL, debug_snapshot on failure. ' +
        'Navigate discipline applies between navigates only, not between fill/click on the same page. '
    );
}