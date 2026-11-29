import { defineConfig, devices } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

const serverDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
    testDir: path.join(serverDir, 'e2e'),
    fullyParallel: false,
    forbidOnly: !!process.env['CI'],
    retries: process.env['CI'] ? 1 : 0,
    workers: 1,
    timeout: 120_000,
    expect: { timeout: 30_000 },
    use: {
        ...devices['Desktop Chrome'],
        trace: 'on-first-retry'
    },
    projects: [
        {
            name: 'extension-chromium',
            testMatch: /.*\.spec\.ts/
        }
    ]
});
