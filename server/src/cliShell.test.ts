// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

// @ts-expect-error plain ESM without types
const cli = await import('../../cli/control.mjs');

describe('cli splitLine (interactive shell)', () => {
    it('keeps & ? % = in a URL as one word', () => {
        expect(cli.splitLine('open https://example.com/a?x=1&y=2%203#frag')).toEqual(['open', 'https://example.com/a?x=1&y=2%203#frag']);
    });
    it('groups quoted words and drops the quotes', () => {
        expect(cli.splitLine(`fill @e3 "hello world" --profile 'account B'`)).toEqual(['fill', '@e3', 'hello world', '--profile', 'account B']);
    });
    it('a backslash escapes a space or quote, and leaves Windows paths alone', () => {
        expect(cli.splitLine('fill @e1 hello\\ world')).toEqual(['fill', '@e1', 'hello world']);
        expect(cli.splitLine('fill @e1 say\\"hi\\"')).toEqual(['fill', '@e1', 'say"hi"']);
        expect(cli.splitLine(String.raw`shot --out C:\temp\x.jpg`)).toEqual(['shot', '--out', String.raw`C:\temp\x.jpg`]);
        expect(cli.splitLine(String.raw`shot --out \\server\share\a.jpg`)).toEqual(['shot', '--out', String.raw`\\server\share\a.jpg`]);
    });
    it('keeps an empty quoted word and ignores extra spaces', () => {
        expect(cli.splitLine('use ""   ')).toEqual(['use', '']);
        expect(cli.splitLine('   ')).toEqual([]);
    });
});

describe('cli arg parsing', () => {
    it('parseArgs reads --flag value, --flag=value and booleans', () => {
        const { pos, flags } = cli.parseArgs(['shot', '--tab', '12', '--out=a.jpg', '--full']);
        expect(pos).toEqual(['shot']);
        expect(flags).toEqual({ tab: 12, out: 'a.jpg', full: true });
    });
    it('argsFrom accepts a JSON object or key=value pairs with JSON values', () => {
        expect(cli.argsFrom(['{"a":1}'])).toEqual({ a: 1 });
        expect(cli.argsFrom(['url=https://x.test/?a=1&b=2', 'full=true', 'n=3'])).toEqual({ url: 'https://x.test/?a=1&b=2', full: true, n: 3 });
    });
});
