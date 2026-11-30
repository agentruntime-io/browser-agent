# Safety and threat model

## Assets we protect

- **User browser session** — cookies, tokens, logged-in state.  
- **Page content** — PII, email, health/financial data visible in DOM or screenshots.  
- **Action integrity** — no silent submits, purchases, or message sends.

## Actors

| Actor | Capability | Concern |
|--------|------------|---------|
| **Local agent (LLM + MCP client)** | Calls tools with high autonomy | Constrained by the tab mode, opt-in confirmations, and the navigate discipline the helper applies. |
| **Local MCP server** | Sees tool args and results | Must not phone home; logs controllable. |
| **Other local processes, other extensions** | May try `127.0.0.1` | By default the bridge accepts any extension origin or a client with no `Origin`. Start the helper with `--require-token` (`browser-agent install --require-token`) to also require the pairing token in `~/.ar_browser/bridge-token`: it stops other extensions and other users' programs, not malware running as you (it can read that file). |
| **Web pages** | Cannot call MCP directly; can open a WebSocket to `127.0.0.1` from page script | The bridge refuses every handshake whose `Origin` is not the extension's (`chrome-extension://`, `moz-extension://`) or absent, with the token on or off. Extension must not expose a page-invokable automation API. |

## Tool tiers (as shipped)

### Tier A — Default (read + low-risk act)

- Tab metadata; connected-tab scope.  
- Visible / accessibility-oriented **structure** (interactables + refs).  
- Read visible text / selected text.  
- Screenshot (viewport or element crop).  
- Click / fill on **explicit** refs from snapshot.  
- **browser_wait** / **browser_wait_for**.  
- **browser_find_nodes**, **browser_debug_snapshot** (read-heavy bundles).

### Tier B — Bounded diagnostics (shipped)

- **browser_console_recent** — ring buffer, capped entries.  
- **browser_network_recent** — recent requests (extension `webRequest`; documented in manifest).  
- **browser_set_file_input** — explicit path + ref; user chose file on disk.  
- **browser_assert_*** — read-only gates for agent workflows.

### Tier C — Gated / avoid by default

- **browser_evaluate** — MAIN-world `eval`; requires `BROWSER_AGENT_ALLOW_EVAL=1` on server.  
- Header/cookie/storage **modification** (not exposed).  
- Request interception / MITM.  
- Dialog override without user visibility.  
- **Stealth / anti-bot / fingerprint tweaks** — explicitly out of product scope.

## Sensitive actions (require confirmation)

Examples: submit application, send message/email, checkout/pay, delete data, change security settings, OAuth consent.

**Server env (optional):**

- `BROWSER_AGENT_CONFIRM_CROSS_ORIGIN=1` — in-browser prompt before cross-origin navigate.  
- `BROWSER_AGENT_CONFIRM_TAB_CLOSE=1` — prompt before tab close.

**What the code does today:** these confirmations are opt-in (the two environment variables above, and `browser_ask_confirmation` for agents that choose to use it). By default an agent may act without asking, inside the tab mode you set. Turn the confirmations on if the agent works near accounts or payments.

## MCP server guardrails (all clients)

| Mechanism | Purpose |
|-----------|---------|
| **~/.ar_browser/** | Logs, session state, skills (override: `BROWSER_AGENT_HOME`). |
| **`browser_session_open` / `browser_session_resume`** | `automationSessionId` for navigate guard + resume across runs. |
| **Navigate discipline** (`BROWSER_AGENT_ENFORCE_NAV_DISCIPLINE`, default on) | Evidence before next navigate; blocks batched navigates within a session. |
| **Pacing** (`BROWSER_AGENT_PACING=1`, default off) | A short, varying wait between act tools; the extension hovers before a click and types step by step. Separately and always on: pages that ask for human verification (captcha, "verify you are a human") are flagged as `humanRequired`, so the agent stops and asks you. Captchas are never solved. |
| **Session JSONL** (`BROWSER_AGENT_SESSION_LOG`, default on) | Audit tool sequence under `~/.ar_browser/logs/`; set `0` to disable. |
| **Skills** (`~/.ar_browser/skills/`) | Workflow guides copied from `skills/` on first start. |

## Permission minimization (extension)

MVP uses broad `http(s)://*/*` host permission so one target tab works across sites. **webRequest** is used for bounded network_recent. Justify tightening in [EXTENSION_MANIFEST](./EXTENSION_MANIFEST.md) when adding optional host-scoped permissions.

## Identity

browser-agent does not change what a page sees about your browser: no user-agent, `navigator` or fingerprint changes, in the extension or in the managed browser. A page or a third-party service may still tell that a tool is driving the browser; that is expected and is not something this project tries to hide.

## “Full source audit” bar (third-party)

If you integrate external packages that touch the bridge or extension, trace every path from tool call to network/browser API.
