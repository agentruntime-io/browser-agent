// SPDX-License-Identifier: Apache-2.0
/**
 * Compact text rendering of a page-structure result — the token-efficient "snapshot" format:
 *
 *   url: https://example.com/login  title: Sign in
 *   @e1 textbox "Username" type=text
 *   @e2 textbox "Password" type=password
 *   @e3 button "Login"
 *   [frame f2 https://www.google.com/recaptcha/…]
 *   @f2.e1 checkbox "I'm not a robot"
 *
 * Refs (`@e1`) are accepted verbatim by click/fill/etc. (the leading "@" is stripped server-side).
 */

export type SnapshotNode = {
    ref: string;
    role: string;
    name: string;
    tag?: string;
    inputType?: string;
    disabled?: boolean;
    hint?: string;
    frameUrl?: string;
};

export type SnapshotStructure = {
    url?: string;
    viewport?: { width: number; height: number; scrollX: number; scrollY: number };
    truncated?: boolean;
    nodes: SnapshotNode[];
    captcha?: { provider: string; frameUrl?: string } | null;
    hint?: string;
    emptyHint?: string | null;
};

const INPUT_ROLE: Record<string, string> = {
    checkbox: 'checkbox',
    radio: 'radio',
    submit: 'button',
    button: 'button',
    reset: 'button',
    image: 'button',
    search: 'searchbox',
    range: 'slider',
    file: 'file-input'
};

/** Normalise tag/role/inputType into one short ARIA-ish role word. */
export function snapshotRole(n: SnapshotNode): string {
    const role = (n.role || '').toLowerCase();
    const tag = (n.tag || '').toLowerCase();
    if (role && role !== tag) return role; // explicit ARIA role wins
    if (tag === 'a') return 'link';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'summary') return 'disclosure';
    if (tag === 'iframe') return 'frame';
    if (tag === 'input') return INPUT_ROLE[(n.inputType || 'text').toLowerCase()] ?? 'textbox';
    return role || tag || 'element';
}

function clip(s: string, max: number): string {
    const one = s.replace(/\s+/g, ' ').trim();
    return one.length > max ? one.slice(0, max - 1) + '…' : one;
}

function frameKey(ref: string): string {
    const m = /^(f\d+)\./.exec(ref);
    return m ? m[1]! : '';
}

export function renderSnapshot(
    s: SnapshotStructure,
    opts: { title?: string; maxNameChars?: number; pageText?: string } = {}
): string {
    const maxName = opts.maxNameChars ?? 80;
    const lines: string[] = [];
    const head = [`url: ${s.url ?? ''}`];
    if (opts.title) head.push(`title: ${clip(opts.title, 100)}`);
    lines.push(head.join('  '));
    if (s.viewport) {
        lines.push(
            `viewport: ${s.viewport.width}x${s.viewport.height} scroll=(${Math.round(s.viewport.scrollX)},${Math.round(s.viewport.scrollY)})`
        );
    }
    if (s.captcha) {
        lines.push(
            `⚠ captcha detected (${s.captcha.provider}) — cannot be solved automatically; hand off to a human (headed browser) or abort`
        );
    }
    if (s.hint) lines.push(`note: ${s.hint}`);

    let currentFrame = '';
    for (const n of s.nodes) {
        const fk = frameKey(n.ref);
        if (fk !== currentFrame) {
            currentFrame = fk;
            lines.push(fk ? `[frame ${fk}${n.frameUrl ? ' ' + clip(n.frameUrl, 80) : ''}]` : '[main]');
        }
        const role = snapshotRole(n);
        const name = clip(n.name || n.hint || '', maxName);
        const flags: string[] = [];
        if (n.tag === 'input' && n.inputType && !['button', 'submit', 'checkbox', 'radio', 'reset'].includes(n.inputType)) {
            flags.push(`type=${n.inputType}`);
        }
        if (n.disabled) flags.push('disabled');
        if (n.hint && /off-viewport/.test(n.hint)) flags.push('offscreen');
        if (n.hint && /hidden file input/.test(n.hint)) flags.push('hidden-file-input');
        lines.push(`@${n.ref} ${role}${name ? ` "${name}"` : ''}${flags.length ? ' ' + flags.join(' ') : ''}`);
    }
    if (s.nodes.length === 0 && s.emptyHint) lines.push(`(no interactive elements: ${s.emptyHint})`);
    if (s.truncated) lines.push('… truncated (raise maxNodes or scroll)');
    if (opts.pageText) {
        lines.push('--- text ---');
        lines.push(opts.pageText);
    }
    return lines.join('\n');
}
