// SPDX-License-Identifier: Apache-2.0
/** Hints for rich-text / contenteditable fills where submit stays disabled. */

export type DisabledSubmitButton = {
    name?: string;
    disabled?: boolean;
};

export function fillSubmitHintLines(j: Record<string, unknown>): string[] {
    const hints: string[] = [];
    if (j['filled'] !== true) {
        return hints;
    }
    if (j['fillMismatch'] === true) {
        hints.push(
            'Fill mismatch: DOM value did not match requested text — retry with a fresh ref or typingMode char.'
        );
    }
    if (j['submitStillDisabled'] === true) {
        const buttons = j['disabledSubmitButtons'] as DisabledSubmitButton[] | undefined;
        const names =
            buttons
                ?.map((b) => b.name)
                .filter(Boolean)
                .join(', ') || 'submit';
        hints.push(
            `Rich editor: text may be visible but submit still disabled (${names}). ` +
                'Open desktop_session_open, click the field (browser_click_element), then desktop_type_text with exact copy. ' +
                'If leftover synthetic text: desktop_press_key ctrl+a, Backspace, then desktop_type_text again. ' +
                'Alternatively retry browser_fill_input with typingMode char. ' +
                'Verify with browser_find_nodes disabled:false on the submit button before click.'
        );
    } else if (j['typingMode'] === 'char' || j['typingMode'] === 'bulk') {
        hints.push(
            'Contenteditable fill complete — verify submit enabled (browser_find_nodes disabled:false) before click.'
        );
    }
    return hints;
}
