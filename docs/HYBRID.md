# Hybrid browser + desktop

browser-agent works inside the browser page: it sees the page structure and uses refs. Some things are outside a page's reach: native applications, operating-system dialogs (file pickers, permission prompts), and canvas or widget content that ignores the synthetic events a page script can send.

For those, pair it with **[desktop-agent](https://github.com/agentruntime-io/desktop-agent)**, which sends real mouse and keyboard input on Windows and does not see the DOM:

1. `browser_get_element_screen_rect` (browser-agent) returns the element's `centerX` / `centerY` on the screen.
2. `desktop_probe_click`, then `desktop_click` (desktop-agent) act at that point.

Install both MCP servers in your AI app. Only one agent should drive the mouse and keyboard at a time.
