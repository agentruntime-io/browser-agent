# WebSocket bridge protocol

This document defines the **localhost WebSocket** contract between the **MCP server’s bridge** (server side) and the **browser extension** (client side). It is **project-specific**—intentionally stricter than ad hoc bridges (e.g. no wire versioning and weak origin checks in some reference projects).

**Goals:**

- **Versioned** envelopes so extension and server can evolve.  
- **Session-bound** connections: not every local process may drive the browser.  
- **Bounded** payloads (anti-footgun for huge DOM / screenshots).  
- **JSON** text frames only (MVP).

**Non-goals:** Binary frames, multiplexed streams, remote peers.

---

## Transport

| Item | Value |
|------|--------|
| URL | `ws://127.0.0.1:{port}/` (default port TBD; configurable) |
| Bind | Listen on **loopback only** (`127.0.0.1`), never `0.0.0.0` |
| Frame | Text frames, UTF-8 JSON, **one object per frame** |

---

## Prior art (research note)

[ofershap/real-browser-mcp](https://github.com/ofershap/real-browser-mcp) uses JSON with `id`, `tool`, `params` from server → extension, and `{ id, success, result|error }` back; **ping/pong** keepalives; **no** wire protocol version or app-level token. **This spec adds** `proto`, `type`, **`session` pairing**, and structured **`error`** codes—recommended for a **trusted** daily-driver connector.

---

## Pairing & session

### Startup (MCP / bridge)

1. The WebSocket handshake is checked first: an `Origin` header that is not `chrome-extension://<id>` or `moz-extension://<id>` is refused with HTTP 403 (a handshake with no `Origin` comes from a program, not a page, and goes on). This is always on.  
2. By default the bridge asks for nothing more: the extension connects by itself.  
3. With `--require-token` (or `BROWSER_AGENT_REQUIRE_TOKEN=1`) the bridge also reads a **pairing token** (256 bits, base64url) from `~/.ar_browser/bridge-token`, creating the file on first start: one token per computer, shared by every helper process. `browser-agent token` prints it. The user pastes it into the popup once; the extension keeps it and sends it in `session.open`.

### First message after connect (extension → bridge)

**Required:** extension sends `session.open` **before** any `request` (except optional `session.open` retry).

```json
{
  "proto": 1,
  "type": "session.open",
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "payload": {
    "token": "<sessionSecret, or empty when the bridge does not require one>",
    "extensionId": "<chrome.runtime.id>",
    "client": "browser_agent_ext",
    "clientVersion": "0.1.0"
  }
}
```

**Bridge → extension:**

```json
{
  "proto": 1,
  "type": "session.opened",
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "payload": {
    "sessionId": "opaque-session-handle",
    "serverVersion": "0.1.0",
    "bridgePort": 18791,
    "peers": [18793, 18795],
    "limits": { "maxPayloadBytes": 10485760, "maxNodes": 5000 }
  }
}
```

`peers` (optional) lists the ports of the **other** helpers the bridge found on this computer. Every AI app starts its own helper and a helper whose port is taken moves to the next free one, so the extension cannot know where they are. The bridge looks at its own port range (18791 to 18822) from Node, which logs nothing for a refused connection, and a port counts only if it answers a `ping` with a `pong` (the bridge answers that before any login). The extension connects to exactly those ports and ignores any other. The list is repeated in every `ping` (see Keepalive).

**Errors:** wrong or missing token (when one is required) → close socket with code 4001 (see errors below). Max failed opens → optional rate limit.

**Why:** Without any check, **any local process** that can speak WebSocket to loopback may be able to drive the extension, and so can any web page open in the browser. The Origin check keeps web pages out: a page cannot change its `Origin`. It does not keep out a program that sends no `Origin` or another installed extension (`Origin` checks are [inconsistent or absent for some clients](https://github.com/ofershap/real-browser-mcp/blob/main/mcp-server/src/bridge.ts)). The optional token covers those two: an extension or another user's program cannot read `~/.ar_browser/bridge-token`. A program running as you can read it, so it is not a defence against malware running as you.

---

## Envelope (all messages)

| Field | Type | Required | Notes |
|-------|------|----------|--------|
| `proto` | integer | Yes | **Wire protocol version.** Only `1` in this document. |
| `type` | string | Yes | `session.open`, `session.opened`, `request`, `response`, `event`, `ping`, `pong`, `error` |
| `id` | string | Usually | Correlation id: UUID v4 **recommended**; required for `request`/`response`. |
| `payload` | object | Sometimes | Type-specific body (preferred). |
| | | | Legacy fields may exist during migration—**avoid** top-level `tool` without `type`. |

**Max frame size:** enforce `maxPayloadBytes` (default **10 MiB**) **before** `JSON.parse`; reject with `payload_too_large`.

---

## Request (bridge → extension)

Sent after `session.opened`. Maps 1:1 to MCP tool handler invoking extension.

```json
{
  "proto": 1,
  "type": "request",
  "id": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  "payload": {
    "method": "get_page_structure",
    "params": {
      "tabId": 123,
      "maxNodes": 500,
      "includeRects": true
    },
    "meta": {
      "deadlineMs": 30000,
      "mcpTool": "browser_get_page_structure",
      "mcpRequestId": "opaque"
    }
  }
}
```

| Field | Meaning |
|-------|--------|
| `method` | Short bridge method name; see [MCP_TOOLS](./MCP_TOOLS.md). |
| `params` | Method arguments; must be a JSON object. |
| `meta` | Optional tracing; **must not** include secrets or page credentials. |

---

## Response (extension → bridge)

### Success

```json
{
  "proto": 1,
  "type": "response",
  "id": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  "payload": {
    "ok": true,
    "result": { }
  }
}
```

### Application error (handled)

```json
{
  "proto": 1,
  "type": "response",
  "id": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  "payload": {
    "ok": false,
    "error": {
      "code": "stale_ref",
      "message": "Element ref e12 not found after navigation",
      "details": { "ref": "e12" }
    }
  }
}
```

**Bridge behavior:** map `error.code` to MCP `isError` / `-32602` style messages as your SDK requires.

---

## Events (extension → bridge, optional)

Use for **navigation**, tab closed, user denied confirmation—so MCP server can cancel waits.

```json
{
  "proto": 1,
  "type": "event",
  "id": "b4b7b5c3-2a0e-4c8f-9d2a-7f1e12345678",
  "payload": {
    "name": "tab.navigated",
    "tabId": 123,
    "url": "https://example.com/next"
  }
}
```

**Ordering:** events are **not** guaranteed ordered with responses unless documented; consumers must tolerate interleaving.

---

## Keepalive

Optional but recommended (timeouts configurable).

**Bridge → extension:**

```json
{ "proto": 1, "type": "ping", "id": "018f4624-d3a8-7f3a-9b2c-111122223333", "payload": { "peers": [18793, 18795] } }
```

The `payload.peers` list is optional and is refreshed about every 20 seconds (a ping goes out every 25 seconds, and one right after `session.opened`). An extension that does not know it ignores it.

**Extension → bridge:**

```json
{ "proto": 1, "type": "pong", "id": "018f4624-d3a8-7f3a-9b2c-111122223333" }
```

Implementations may use **null `id`** for heartbeat-only pings if both sides agree—prefer explicit ids to simplify logs.

---

## Error codes (application `error.code`)

| Code | Meaning |
|------|--------|
| `unauthorized` | Bad/missing session token. |
| `unknown_method` | `method` not implemented. |
| `invalid_params` | Params failed validation. |
| `tab_not_found` | `tabId` invalid or closed. |
| `not_connected` | No user-connected tab for this session. |
| `policy_denied` | Origin/action blocked by allowlist or sensitivity gate. |
| `stale_ref` | Element `ref` missing or outdated. |
| `timeout` | Exceeded `deadlineMs`. |
| `internal` | Unclassified failure; log stack in server only. |

---

## Wire protocol negotiation

- If **bridge** receives `proto` **unsupported**, reply once with `type: "error"` and close.  
- If **extension** receives `proto` > supported, close and show UI “update server”.

Example **fatal wire error (bridge → extension):**

```json
{
  "proto": 1,
  "type": "error",
  "id": null,
  "payload": {
    "code": "unsupported_proto",
    "message": "server max proto is 1, client sent 9"
  }
}
```

---

## Size & abuse limits

| Limit | Suggested default |
|--------|-------------------|
| Max JSON frame | 10 MiB |
| Max `get_page_text` chars | Enforced server-side per [MCP_TOOLS](./MCP_TOOLS.md) |
| Max structure nodes | 5000 (reject or trim with `truncated: true`) |
| Concurrent requests | 1–2 per tab (avoid re-entrancy bugs); queue rest |

---

## Mapping to MCP

1. MCP `tools/call` hits tool handler in server.  
2. Handler validates policy + **tabId**.  
3. Sends WebSocket `request` with `meta.mcpTool` for logs.  
4. Awaits matching `response` by `id`.  
5. Converts `result` / `error` to MCP tool result.

---

## Change log

| Date | Change |
|------|--------|
| 2026-05-18 | Initial protocol v1 (stricter than reference OSS bridge) |

When `proto` increments, append a **new section** to this doc (do not overwrite v1).
