# Architecture

## High-level diagram

```mermaid
flowchart LR
  subgraph client
    Agent[MCP client e.g. Cursor / AgentRuntime]
  end
  subgraph local
    MCP[Local MCP server stdio]
    BR[Session / policy / logs]
    WS[WebSocket server 127.0.0.1]
    MCP --- BR
    MCP --- WS
  end
  subgraph browser
    SW[MV3 service worker]
    CS[Isolated content scripts]
    Page[Web page DOM]
    SW <--> WS
    SW --> CS
    CS --> Page
  end
  Agent <-- stdio --> MCP
```

## Components

### 1. Browser extension (MV3)

| Piece | Responsibility |
|-------|------------------|
| **Service worker** | WebSocket client to localhost; message routing; `tabs` / `scripting` orchestration; optional “connected tab” state. |
| **Content script(s)** | Read structured access to the **active** document: visible text bounds, interactive elements, selected text; perform **user-consented** UI actions. |
| **UI** | Minimal: connect/disconnect, show linked port/session, optional action log—can grow later (side panel). |

**Isolation:** Prefer **isolated** content scripts; avoid MAIN-world injection as a default (see [Safety](./SAFETY.md)).

### 2. Localhost bridge

| Option | Pros | Cons |
|--------|------|------|
| **WebSocket (`ws://127.0.0.1`)** | Fast iteration; simple framing (JSON-RPC / envelope). | Must authenticate/session-bind the socket so random local processes cannot drive the extension. |
| **Native messaging** | Stronger process boundary vs random localhost peers. | More packaging friction; host app install. |

**MVP default:** WebSocket with a **session token** established when the user clicks “Connect” in the extension and/or server prints a one-time secret.

**Spec:** Wire format, pairing, and error codes are defined in [MESSAGES](./MESSAGES.md). MCP-facing tool schemas and bridge method names are in [MCP_TOOLS](./MCP_TOOLS.md).

### 3. MCP server (local)

- Implements **stdio MCP** for the host agent.  
- Holds **policy**: allowed origins, connected tab id, confirmation rules.  
- Logs requests/responses **locally** (redact secrets; configurable verbosity).  
- Maps MCP tools → bridge messages → extension responses.

Language choice (Go, Rust, Node, etc.) is an implementation detail; the **contract** is MCP in, WebSocket out.

## Message flow (typical)

1. User connects extension to server (explicit action).  
2. Agent calls MCP tool, e.g. `browser_get_page_structure` / `browser_click_element`.  
3. Server validates policy (tab, origin, sensitivity).  
4. Server sends bridge message to extension.  
5. Content script executes action **in-page**; returns structured result + optional screenshot metadata.  
6. Server returns MCP result to agent.

## What we deliberately do *not* depend on

- Remote debugging port open on the user’s daily browser  
- Launching a second browser binary as the “real” session  
- CDP as the **primary** control plane for v0 (optional future for **debug** tools only, gated)
