# Documentation

Docs for **browser-agent**: a small, auditable stack that connects your **real** browser profile to the AI agents you run locally, over MCP. It does not spoof identity and does not start a parallel “automation browser” unless you ask for the optional managed browser.

**Run / build / test:** see the repository [README.md](../README.md).

## How to read this

1. [Vision](./VISION.md) — what we are building and what “legit” means here  
2. [Architecture](./ARCHITECTURE.md) — components and data flow  
3. [Safety](./SAFETY.md) — threat model, gates, and non-goals  
4. [MESSAGES](./MESSAGES.md) — WebSocket wire protocol (pairing, envelopes, errors)  
5. [MCP tools](./MCP_TOOLS.md) — MCP tool names + JSON Schemas + bridge mapping  
6. [Extension manifest](./EXTENSION_MANIFEST.md) — MV3 permissions and host access  
7. [Hybrid flows](./HYBRID.md) — using browser-agent with desktop-agent
8. [Firefox](./FIREFOX.md) — build and load the Firefox copy; what differs and what does not work

## Glossary

| Term | Meaning |
|------|--------|
| **Legit browser (this repo)** | Legitimate, user-trustworthy control of **your existing** Chrome/Brave (etc.) session—not a new browser engine and not a spoofed automation profile. |
| **Connector** | The extension + localhost bridge + MCP server that exposes a **minimal** tool surface. |
| **Connected tab** | The tab (or explicit tab id) the user/agent has scoped for the current session. |
