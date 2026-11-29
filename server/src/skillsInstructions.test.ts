// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bootstrapArBrowserAssets } from './arBrowserPaths.js';
import { skillsInstructionsAppendix } from './skillsInstructions.js';

describe('skillsInstructions', () => {
    let home: string;
    let previousHome: string | undefined;

    beforeEach(() => {
        // A throwaway data folder, so the test does not depend on what an earlier run left in ~/.ar_browser.
        previousHome = process.env.BROWSER_AGENT_HOME;
        home = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-agent-test-'));
        process.env.BROWSER_AGENT_HOME = home;
    });

    afterEach(() => {
        if (previousHome === undefined) delete process.env.BROWSER_AGENT_HOME;
        else process.env.BROWSER_AGENT_HOME = previousHome;
        fs.rmSync(home, { recursive: true, force: true });
    });

    it('includes LIGHT tier once the bundled browser-agent skill is copied in', () => {
        bootstrapArBrowserAssets();
        expect(fs.existsSync(path.join(home, 'skills', 'browser-agent', 'SKILL.md'))).toBe(true);
        expect(skillsInstructionsAppendix()).toMatch(/LIGHT|light/i);
    });

    it('points at the browser-agent skill file when it is not copied yet', () => {
        expect(skillsInstructionsAppendix()).toContain('skills/browser-agent/SKILL.md');
    });
});
