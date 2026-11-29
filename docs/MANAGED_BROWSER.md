# Managed browser (Playwright) — optional driver

**Default unchanged:** `BROWSER_AGENT_DRIVER` unset → MV3 extension + WebSocket bridge (your real Chrome).

**Opt-in:** spawn **Chromium via Playwright** (headless by default, or headed) — Vercel-like “spin up a browser” without the extension.

## MCP / CLI

```bash
# Headless managed Chromium
BROWSER_AGENT_DRIVER=managed node server/dist/main.js

# Visible window (debugging)
BROWSER_AGENT_DRIVER=managed BROWSER_AGENT_HEADED=1 node server/dist/main.js

# CLI flag
node server/dist/main.js --managed
```

Cursor `mcp.json` example:

```json
"browser-agent-managed": {
  "command": "node",
  "args": [".../server/dist/main.js", "--managed"],
  "env": {
    "BROWSER_AGENT_DRIVER": "managed",
    "BROWSER_AGENT_HEADED": "1"
  }
}
```

## One-time setup

```bash
cd server
npm install
npx playwright install chromium
```

## Supported tools

Verified by live runs (headless **and** headed) via `server/scripts/live-managed-test.mjs`.

| Tool | Managed |
|------|---------|
| `navigate`, `get_current_tab`, `get_tabs`, `tab_open` / `tab_close` / `tab_activate`, `go_back`, `reload` | Yes (multi-tab; `tabId` routing; popups auto-become the active tab) |
| `snapshot` (**preferred**) | Yes — compact text `@e3 button "Submit"`, ~3-5x fewer tokens than the JSON structure; flags captchas |
| `get_page_structure`, `get_page_text`, `find_nodes`, `get_selected_text` | Yes (DOM walk + refs `e1`…; labels from `<label>`, aria, button text). **Pierces open shadow DOM and iframes** (frame refs `f2.e1`) |
| `downloads` | Yes — files from clicked download links are saved to `BROWSER_AGENT_DOWNLOAD_DIR` |
| `click_element`, `fill_input`, `select_option`, `hover`, `scroll`, `press_key` (with modifiers / `ref`), `set_file_input` | Yes |
| `wait`, `wait_for` | Yes (same semantics as extension; follows popup tab) |
| `screenshot_visible` (png/jpeg), `screenshot_element` | Yes |
| `console_recent`, `network_recent`, `evaluate` (needs `BROWSER_AGENT_ALLOW_EVAL=1`) | Yes |
| `get_element_screen_rect` (hybrid desktop click) | **Headed only** (needs a real window; headless returns a clear `unsupported` error). Verified with a real OS click |
| `ask_confirmation` | Extension driver only (readable `unsupported` error) |

Alert/confirm/prompt dialogs are auto-accepted (and logged to `console_recent`) so pages never freeze.
The "one navigate until evidence" gate is **off by default** in managed mode (Playwright `goto` is awaited, so there is no race);
set `BROWSER_AGENT_ENFORCE_NAV_DISCIPLINE=1` to re-enable.

Check `browser_extension_status` → `driver: "managed"`, `managedReady: true`.

## Options (env)

| Variable | Effect |
|----------|--------|
| `BROWSER_AGENT_HEADED=1` | Visible window |
| `BROWSER_AGENT_USER_DATA_DIR=<dir>` | Persistent profile: cookies / logins survive restarts (log in once headed, reuse headless) |
| `BROWSER_AGENT_CHANNEL=chrome\|msedge` | Use installed Chrome/Edge instead of bundled Chromium (no `playwright install` needed) |
| `BROWSER_AGENT_VIEWPORT=1440x900` | Viewport size (default `1280x720`) |
| `BROWSER_AGENT_DOWNLOAD_DIR=<dir>` | Where downloads are saved (default `~/.ar_browser/downloads`) |
| `BROWSER_AGENT_BLOCK_RESOURCES=image,media,font` | Abort these resource types for faster page loads |

Headless uses Playwright's *new headless* mode (`channel: chromium`), which runs the full browser (the old headless shell has no extensions and no browser UI). The browser reports its own User-Agent and shows its normal automation indicators; nothing is changed or hidden.

`browser_navigate` accepts `waitUntil: commit | domcontentloaded | load` (managed). Most slow navigations are network/DNS latency (e.g. httpbin.org spends ~7s in DNS), not driver overhead; use `commit` + `browser_wait_for` or `BLOCK_RESOURCES` when speed matters.

### Iframes, shadow DOM, captchas

- Controls inside iframes (including cross-origin and nested) and **open** shadow roots get refs; iframe refs are `f<N>.e<M>`. Refs are only valid until the next snapshot.
- Closed shadow roots are invisible to the managed driver (the extension driver can pierce them).
- Captcha widgets (reCAPTCHA, hCaptcha, Turnstile, Arkose, GeeTest) are *detected and flagged* (`captcha` + `humanRequired`), never solved. Use headed mode so a human can complete them.

## Live test

```bash
cd server && npm run build
node scripts/live-managed-test.mjs            # headless
node scripts/live-managed-test.mjs --headed   # visible

# shadow DOM, iframes, downloads, login + persistent profile, captcha flagging (+ real OS click when --headed)
node scripts/live-advanced-test.mjs [--headed] [--no-network]

# every remaining tool (sessions, hover, keys, file input, tabs, screenshots...); fails if a tool is untested
node scripts/live-coverage-test.mjs [--headed]
```

**Screenshots** (`browser_screenshot_visible`, `browser_screenshot_element`, `browser_debug_snapshot`) return a real MCP `image` content block plus a small text block (base64 replaced by a marker). `structuredContent` still carries `dataBase64` for programmatic consumers.

Drives the real MCP server over stdio with a strict MCP client (validates every result against its outputSchema). Needs network access.
Artifacts (screenshots, JSON results) go to `.live-test/` (gitignored).
## When to use which

| Driver | Use |
|--------|-----|
| **extension** | User logins, SSO, existing Chrome profile, production dogfooding |
| **managed** | CI, agents, clean sessions, headless loops, no “Connect extension” step |

Refs use the same `e1` pattern, but **snapshots are not interchangeable** across drivers or browser instances.

