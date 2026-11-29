# Vision

## What we are building

A **thin, local-first browser connector**:

- **Chrome extension (MV3)** — runs in your normal browser with your real cookies, SSO, and logins.  
- **Localhost transport** — extension talks only to a process on your machine (default: WebSocket to `127.0.0.1`).  
- **MCP server** — stdio MCP that your editor/agent (e.g. Cursor, AgentRuntime) calls; it forwards actions to the extension and returns structured results.

This is **not**:

- a custom Chromium fork  
- Playwright/Puppeteer driving a **separate** profile as your “daily driver”  
- stealth, anti-bot, fingerprint spoofing, or navigator/canvas patching  
- an opaque third-party binary you must trust without reading code

## What “legit” means

**Legitimate** for this project means:

1. **Honest browser identity** — Sites see the same signals they would if you were clicking yourself (within the limits of “an extension is installed,” which is already visible to pages in various ways). We do **not** add hidden automation identity tricks.  
2. **Explicit scope** — The agent acts on a **defined** tab/session; no “roam all tabs” without user intent.  
3. **Explicit risk** — Destructive or sensitive operations require **confirmation** (see [Safety](./SAFETY.md)).  
4. **Auditable** — Source is small enough to review; behavior is logged locally; permissions are minimal and justified.

## Success criteria (v1)

- You can **read** the active page (text + structured interactables) and **act** (click, fill, navigate where allowed) **only** under the agreed policy.  
- You can explain **in one diagram** where data goes: MCP → server → localhost → extension → page.  
- A skeptical user can run an **identity/safety smoke test** (see [Safety](./SAFETY.md)) and see **no intentional** spoofing layer.

## Non-goals (initial)

- Defeating CAPTCHAs, bot checks, or site terms-of-use restrictions.  
- Headless farm-scale automation.  
- “Make automation undetectable.”  
- Replacing full CDP/DevTools MCP for **deep** debugging—that’s a different product; we may **borrow tool semantics**, not their trust model.
