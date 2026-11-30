import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, chromium, type BrowserContext } from '@playwright/test';
import { ExtensionBridge } from '../dist/bridge.js';

/**
 * Real Chromium, real extension code: the bridge accepts the extension's origin, refuses a web page, and the popup walks the
 * user through pairing. Headed Chromium is required (MV3 extensions do not load headless).
 */
test.skip(
    process.env['PW_HEADLESS'] === '1',
    'Do not set PW_HEADLESS=1 for this suite — MV3 extensions need headed Chromium. Run: npm run test:e2e'
);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extensionPath = path.resolve(__dirname, '../../extension');
const TOKEN = 'e2e-pairing-token-0123456789abcdefghijklmnopqrstuv';

/**
 * A copy of the extension that only talks to the port typed in its popup. The real one also tries the standard ports
 * (18791, 18792, 18795, 18791 to 18800), where a developer's own helpers may be listening; a test must not register
 * a throwaway browser profile with them. Only the port constants change.
 */
function isolatedExtensionCopy(): string {
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-pw-ext-'));
    fs.cpSync(extensionPath, dest, { recursive: true });
    const patch = (file: string, from: string, to: string): void => {
        const p = path.join(dest, file);
        const src = fs.readFileSync(p, 'utf8');
        if (!src.includes(from)) {
            throw new Error(`pairing.spec.ts: ${file} no longer contains "${from}"; update isolatedExtensionCopy()`);
        }
        fs.writeFileSync(p, src.replace(from, to));
    };
    patch('background.js', 'const STANDARD_PORTS = [18791, 18792, 18795];', 'const STANDARD_PORTS = [];');
    patch('background.js', 'const WIDE_SCAN_END = 18800;', 'const WIDE_SCAN_END = 0;');
    patch('constants.js', 'export const DEFAULT_WS_PORT = 18791;', 'export const DEFAULT_WS_PORT = 1;');
    // A helper may announce other helpers only within the helper port range; the test helpers sit on random ports.
    patch('background.js', 'const PEER_PORT_MAX = DEFAULT_WS_PORT + WS_PORT_FALLBACK_ATTEMPTS - 1;', 'const PEER_PORT_MAX = 65535;');
    return dest;
}

async function extensionIdOf(context: BrowserContext): Promise<string> {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
        for (const sw of context.serviceWorkers()) {
            if (sw.url().startsWith('chrome-extension://')) {
                return new URL(sw.url()).hostname;
            }
        }
        await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error('No extension service worker found');
}

test.describe('Bridge origin and pairing (Chromium)', () => {
    test.describe.configure({ mode: 'serial' });

    let userDataDir: string;
    let extCopy: string;
    let context: BrowserContext;
    let extensionId: string;
    /** Token on. */
    let paired: ExtensionBridge;
    /** Token off, the default: only the Origin check protects it. */
    let open: ExtensionBridge;
    /** Serves the "web page" that tries to connect. */
    let pageServer: Server;
    let pagePort: number;

    test.beforeAll(async () => {
        userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-pw-profile-'));
        extCopy = isolatedExtensionCopy();
        paired = new ExtensionBridge({ port: 0, requireSessionToken: true, sessionToken: TOKEN });
        await paired.start();
        open = new ExtensionBridge({ port: 0, requireSessionToken: false });
        await open.start();
        pageServer = createServer((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<!doctype html><title>page</title><h1>an ordinary web page</h1>');
        });
        await new Promise<void>((resolve) => pageServer.listen(0, '127.0.0.1', resolve));
        pagePort = (pageServer.address() as AddressInfo).port;
        context = await chromium.launchPersistentContext(userDataDir, {
            headless: false,
            args: [
                `--disable-extensions-except=${extCopy}`,
                `--load-extension=${extCopy}`,
                '--no-sandbox',
                '--window-size=900,700',
                '--window-position=80,48'
            ]
        });
        extensionId = await extensionIdOf(context);
    });

    test.afterAll(async () => {
        await context?.close().catch(() => {});
        await paired?.stop();
        await open?.stop();
        await new Promise<void>((resolve) => (pageServer ? pageServer.close(() => resolve()) : resolve()));
        fs.rmSync(userDataDir, { recursive: true, force: true });
        fs.rmSync(extCopy, { recursive: true, force: true });
    });

    test('a web page cannot connect, even to a helper with the token off', async () => {
        // The page is served from loopback on purpose. Recent Chrome versions block a page on another site from reaching
        // 127.0.0.1 (Local Network Access) before the request leaves the browser, which would hide what is tested here:
        // the helper's own check. That check is what protects older Chrome, Firefox and other browsers, and a user who
        // clicked Allow on that prompt. The page's Origin is http://127.0.0.1:<port>, which it cannot change.
        const page = await context.newPage();
        await page.goto(`http://127.0.0.1:${pagePort}/`);
        // Prove the helper refused it (and the browser did not block the page first): the bridge logs the origin it saw.
        const warnings: string[] = [];
        const realWarn = console.warn;
        console.warn = (...args: unknown[]) => {
            warnings.push(args.join(' '));
        };
        const outcome = await page.evaluate(
            (port) =>
                new Promise<string>((resolve) => {
                    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
                    ws.onopen = () => {
                        // If the handshake were accepted, this is how a page would pose as the extension.
                        ws.send(
                            JSON.stringify({
                                proto: 1,
                                type: 'session.open',
                                id: 'x',
                                payload: { token: '', extensionId: 'page', client: 'page', clientVersion: '0', instanceId: 'page-instance-1', label: 'evil' }
                            })
                        );
                        setTimeout(() => resolve('open'), 1500);
                    };
                    ws.onerror = () => resolve('refused');
                    setTimeout(() => resolve('timeout'), 8000);
                }),
            open.boundPort
        );
        console.warn = realWarn;
        expect(outcome).toBe('refused');
        expect(warnings.join('\n')).toContain(`"http://127.0.0.1:${pagePort}"`);
        expect(open.isExtensionConnected()).toBe(false);
        expect(open.listProfiles()).toEqual([]);
        await page.close();
    });

    test('the extension is asked for the pairing token, then connects with it', async () => {
        const popup = await context.newPage();
        await popup.goto(`chrome-extension://${extensionId}/popup.html`);

        // The port and token fields sit under Advanced; #connect is a hidden button the visible ones forward to.
        await popup.locator('summary', { hasText: 'Advanced' }).click();

        // No token: the helper refuses it and the popup says what to do.
        await popup.locator('#port').fill(String(paired.boundPort));
        await popup.locator('#token').fill('');
        await popup.locator('#connect').dispatchEvent('click');
        await expect(popup.locator('#connTitle')).toHaveText('Pairing token needed', { timeout: 20_000 });
        await expect(popup.locator('#cmdBox')).toHaveText('npx @agentruntime-labs/browser-agent token');
        expect(paired.isExtensionConnected()).toBe(false);

        // A wrong token is refused the same way.
        await popup.locator('#token').fill('not-the-token');
        await popup.locator('#connect').dispatchEvent('click');
        await expect(popup.locator('#connTitle')).toHaveText('Pairing token needed', { timeout: 20_000 });
        expect(paired.isExtensionConnected()).toBe(false);

        // The right token: the extension's own origin and the token are both accepted.
        await popup.locator('#token').fill(TOKEN);
        await popup.locator('#connect').dispatchEvent('click');
        await expect.poll(() => paired.isExtensionConnected(), { timeout: 30_000 }).toBe(true);
        await expect(popup.locator('#connTitle')).toHaveText('Connected', { timeout: 20_000 });
        expect(paired.listProfiles()).toHaveLength(1);
        await popup.close();
    });

    test('the extension connects with no token at all when the helper does not ask for one (the default)', async () => {
        const popup = await context.newPage();
        await popup.goto(`chrome-extension://${extensionId}/popup.html`);
        await popup.locator('summary', { hasText: 'Advanced' }).click();
        await popup.locator('#port').fill(String(open.boundPort));
        await popup.locator('#token').fill(''); // the popup pre-fills the token saved in the previous test
        await popup.locator('#connect').dispatchEvent('click');
        await expect.poll(() => open.isExtensionConnected(), { timeout: 30_000 }).toBe(true);
        expect(open.listProfiles()).toHaveLength(1);
        await popup.close();
    });

    test('the extension finds a second helper that the first one announces, with no scan and nothing typed', async () => {
        // Two helpers on random ports. The extension is told about only the first; the first announces the second.
        const second = new ExtensionBridge({ port: 0, requireSessionToken: false, discoverPeers: async () => [] });
        await second.start();
        const first = new ExtensionBridge({
            port: 0,
            requireSessionToken: false,
            discoverPeers: async () => [second.boundPort],
            pingIntervalMs: 500,
            peerRefreshMs: 200
        });
        await first.start();
        try {
            const popup = await context.newPage();
            await popup.goto(`chrome-extension://${extensionId}/popup.html`);
            await popup.locator('summary', { hasText: 'Advanced' }).click();
            await popup.locator('#port').fill(String(first.boundPort));
            await popup.locator('#token').fill('');
            await popup.locator('#connect').dispatchEvent('click');
            await expect.poll(() => first.isExtensionConnected(), { timeout: 30_000 }).toBe(true);
            // Nobody typed the second port and nobody pressed Connect again: the first helper's announcement did it.
            await expect.poll(() => second.isExtensionConnected(), { timeout: 20_000 }).toBe(true);
            expect(second.listProfiles()).toHaveLength(1);
            await popup.close();
        } finally {
            await first.stop();
            await second.stop();
        }
    });
});
