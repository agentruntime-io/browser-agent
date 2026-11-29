# Extension manifest (MV3)

This document records **Chrome Manifest V3** choices for the connector extension: required **permissions**, **host access**, and **content scripts**. It should stay aligned with [SAFETY](./SAFETY.md) (minimize scope).

**References:**

- [Declare permissions](https://developer.chrome.com/docs/extensions/develop/concepts/declare-permissions)  
- [Match patterns](https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns)  
- [Content scripts](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts)  
- [chrome.scripting](https://developer.chrome.com/docs/extensions/reference/api/scripting)  
- [chrome.tabs](https://developer.chrome.com/docs/extensions/reference/api/tabs)

---

## Principles

1. **Default least privilege** — Prefer `activeTab` + explicit user gestures over `<all_urls>`.  
2. **Connected tab** — Automation targets **one** tab id at a time; reject bridge requests for other tabs until user reconnects.  
3. **MAIN-world injection** — Isolated content scripts are the default. **`browser_console_recent`** and **`browser_evaluate`** inject short MAIN-world hooks only for diagnostics / opt-in eval; keep eval off unless `BROWSER_AGENT_ALLOW_EVAL=1`.  
4. **Justify every permission** — If you add one, append a row here.

---

## Baseline `manifest.json` (template)

> **Note:** Version numbers and asset paths are placeholders until code exists.

```json
{
  "manifest_version": 3,
  "name": "AgentRuntime Browser Agent",
  "version": "0.1.0",
  "description": "Local MCP bridge for the active browser tab (user-connected).",
  "minimum_chrome_version": "114",
  "action": {
    "default_title": "AgentRuntime Browser Agent",
    "default_popup": "popup.html"
  },
  "background": {
    "service_worker": "background.js",
    "type": "module"
  },
  "permissions": [
    "storage",
    "scripting",
    "tabs",
    "activeTab"
  ],
  "host_permissions": [],
  "content_scripts": []
}
```

**Why `activeTab` *and* `tabs`:**  

- **`activeTab`** grants **temporary** host access for the **current tab** when the user invokes the extension (toolbar). Useful for “Connect this tab” flows.  
- **`tabs`** lets the service worker read **`tabId`**, `url`, `title` for the **connected** tab and inject programmatically without repeated user clicks—still subject to your **host_permissions** / origin policy.

If you can make “connect” always originate from a user action and only ever touch that tab’s origin via `activeTab`, you may **try** to ship with only `activeTab` + `scripting` + `storage`—but programmatic injection on an arbitrary **user-picked** tab id usually expects **`tabs`** in practice.

---

## Permissions table (v0)

| Permission | Required | Rationale |
|------------|----------|-----------|
| `storage` | Yes | Persist WebSocket port, session prefs, last connected `tabId`, pairing token fingerprint (not the secret itself). |
| `scripting` | Yes | Inject isolated content scripts; `chrome.scripting.executeScript` / registered CS. |
| `tabs` | Yes (recommended) | Resolve connected tab metadata; coordinate injections by `tabId`. |
| `activeTab` | Yes (recommended) | Minimize broad host access; pair with user-invoked “Connect”. |
| `notifications` | No | Optional for confirmation prompts; prefer **popup/side panel** for trust UX. |
| `offscreen` | Maybe | Only if you need offscreen document APIs for capture—prefer `chrome.tabs.captureVisibleTab` first. |
| `debugger` | **No (v0)** | CDP power; violates “boring, strict” safety posture unless separately gated and audited. |
| `webRequest` | Yes (current) | Capture **completed** request metadata only (URL, status, method) into a small ring buffer for `browser_network_recent` — **no bodies**. |
| `history` / `bookmarks` | **No** | Unrelated to connector MVP. |
| `nativeMessaging` | Optional alt | If you replace WebSocket with native host—different deployment. |

---

## Host permissions (`host_permissions`)

### Option A — Tightest (recommended first)

Start with **empty** `host_permissions: []` and rely on **`activeTab`** for host access **when the user invokes** the extension (e.g. clicks Connect on the current tab).

**Limitation:** Long-lived “connected tab” automation across navigations may require **re-invoking** user gesture policies depending on navigation and API use—validate in implementation.

### Option B — Explicit schemes

Grant only what you need, e.g. internal tooling:

```json
"host_permissions": [
  "https://*.company.test/*",
  "http://localhost/*"
]
```

### Option C — Broad access (discouraged for v0)

```json
"host_permissions": [
  "<all_urls>"
]
```

Use only if you **cannot** ship otherwise—and pair with **strict** origin allowlists in the **MCP server** + extension (double gate). Document the business reason here before merging.

---

## Content scripts

**Isolated world (default):** Register static content scripts only for origins you explicitly support, or inject **dynamically** with `chrome.scripting.executeScript` on the connected tab.

Example **dynamic** injection (conceptual):

- Service worker receives bridge `request`.  
- Calls `chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] })` **or** `func` injection with **no** user secrets passed from the page.

**Do not** expose `postMessage` bridges to the page that carry MCP commands.

**`web_accessible_resources`:** Avoid unless required for explicitly trusted UI assets; **never** expose internals to arbitrary pages in v0.

---

## Content Security Policy / MV3 caveats

- Service worker has **no DOM**; keep WebSocket + message routing thin.  
- Avoid `eval`, remote code, or remotely loaded logic in extension pages.

---

## WebSocket / network

The extension **initiates** outbound connections to `ws://127.0.0.1:*`. This is generally allowed; **do not** add **broad** `host_permissions` “for WebSocket”—loopback is not a match-pattern host permission in the same way; validate during implementation on Chrome/Brave.

If a browser build blocks loopback from extensions, document the workaround (flag / enterprise policy) — rare for `127.0.0.1`.

---

## `externally_connectable`

**Default:** Omit (not externally connectable).  

You do **not** want random websites to message your extension. Pairing via **HTTP localhost** pages messaging the extension is a **later** hardening topic.

---

## Update / packaging

- **Unpacked dev:** Document `chrome://extensions` → Load unpacked.  
- **Store:** Requires privacy policy if you collect anything; **this design** should collect **nothing** remote.

---

## Change log (manifest)

| Date | Change | Author |
|------|--------|--------|
| 2026-05-18 | Initial MVP manifest template + permission rationale | docs |
| 2026-05-18 | Ship `host_permissions: ["<all_urls>"]` so `captureVisibleTab` / element screenshots work on **loopback and non‑matching** URLs during automation (E2E + real use). Tighten later if product requires a narrower allowlist. | docs |

When you change permissions in code, **update this file in the same PR**.

## Firefox

This file describes the Chrome manifest (`extension/manifest.json`). The Firefox copy is generated from it with a different background entry, a Firefox add-on id and no `debugger` permission: see [FIREFOX.md](./FIREFOX.md).
