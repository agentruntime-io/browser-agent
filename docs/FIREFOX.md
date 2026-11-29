# Firefox

The extension is written for Chrome. Firefox runs most of the same code, but it needs a different manifest. A script builds the Firefox copy from the Chrome files, so there is one code base and nothing to keep in step by hand.

**Status (2026-11-24):** the Firefox copy passes Mozilla's linter (`web-ext lint`, 0 errors, 8 warnings, listed below). It was run in a separate, throwaway Firefox 160 profile started with `web-ext run`: it connected to the helper, listed tabs, opened https://example.com and read its text. Not yet used day to day in a normal Firefox profile. Treat it as experimental.

**Testing without touching your own Firefox:** `npx web-ext@8.3.0 run --source-dir extension-firefox` starts a separate Firefox with a temporary profile and the extension installed (add `--args=-headless` for no window). Then `browser-agent profiles` should list a second profile.

## Build and load it

1. From the repository root, run:
   ```
   node scripts/build-firefox.mjs
   ```
   (or `npm run build:firefox`). This writes `extension-firefox/`. The folder is ignored by git.
2. In Firefox open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on…** and pick `extension-firefox/manifest.json`. Do not pick `extension/manifest.json`: Firefox rejects it with "background.service_worker is currently disabled".
3. Firefox leaves site access off for Manifest V3 extensions. Open `about:addons`, select the extension, open **Permissions** and turn on "Access your data for all websites". Without it the extension cannot act on pages.
4. Click the extension icon, check the port in the popup, and press Connect. The helper side is the same as for Chrome (`browser-agent install`, then restart the AI app).

A temporary add-on is removed when Firefox restarts. A permanent install needs the extension to be signed by Mozilla, or Firefox Developer Edition or Nightly with signature checking turned off.

## What the Firefox manifest changes

`scripts/build-firefox.mjs` copies `extension/` and rewrites only `manifest.json`:

| Chrome manifest | Firefox manifest | Why |
|---|---|---|
| `background.service_worker` | `background.scripts` (same file, `type: module`) | Firefox does not run extension service workers; it runs an event page. |
| (none) | `browser_specific_settings.gecko.id` = `browser-agent@agentruntime.io`, `strict_min_version` 128.0 | Firefox wants an add-on id for Manifest V3. 128 is the first version with `scripting` in the page's own world. Change the id before publishing if you own a different one. |
| (default policy) | `content_security_policy.extension_pages` = `script-src 'self'; object-src 'self'` | Firefox's default Manifest V3 policy includes `upgrade-insecure-requests`, which turns `ws://127.0.0.1:<port>` into `wss://`. The helper speaks plain `ws`, so the TLS handshake fails and the extension never connects ("Not connected" even though the helper runs). Measured with a plain TCP listener: before the change Firefox sent a TLS ClientHello, after it a normal WebSocket upgrade. |
| `debugger` permission | removed | Firefox has no `chrome.debugger`. `cdp.js` already skips it when it is missing. |
| `minimum_chrome_version` | removed | Chrome-only key. |
| `web_accessible_resources` for `chrome-extension://` pages | removed | The approval and DevTools-grant pages are opened by the extension itself and need no page access. |

## What does not work in Firefox

- Everything that needs the DevTools protocol: dark-mode emulation, full-page and clipped screenshots, and `engine: 'cdp'` calls. These need `chrome.debugger`.
- The linter's remaining warnings are the `chrome.debugger` calls in `cdp.js` (guarded), the opt-in `evaluate_expression` (`eval`, off unless the user turns it on), and a shadow-DOM helper in `content.js`.

Checked in the throwaway profile: connecting, listing tabs, opening a page, reading page text. Not checked in Firefox: screenshots, downloads, window tools, the approval window, and site access granted through `about:addons` in a normal profile.

## Publishing (not done)

- Firefox listings are on addons.mozilla.org, not the Chrome Web Store. Submit the zip of `extension-firefox/` (manifest at the zip root). Mozilla signs it. An unlisted submission gives a signed file for your own use.
- Check Mozilla's current rules at submission time. New extensions may need to declare data collection (`data_collection_permissions` under `browser_specific_settings.gecko`), and the store privacy answers must match `docs/PRIVACY_POLICY.md`.
- The npm package does not ship `extension-firefox/`; users build it from a clone for now.

See also: [EXTENSION_MANIFEST.md](./EXTENSION_MANIFEST.md) for the permissions in the Chrome manifest.
