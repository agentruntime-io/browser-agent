# Privacy policy: AgentRuntime Browser Agent

The public privacy policy for the Chrome extension and the `@agentruntime-labs/browser-agent` helper lives on the
AgentRuntime website, so that it has a URL anyone can open:

**https://www.agentruntime.io/legal/browser-agent-privacy**

That URL is the one given to the Chrome Web Store. It is kept with the AgentRuntime website. Do not keep a second copy of the text here: two copies drift apart.

## When you change the extension or the helper, check the policy

The policy must say what the code does. Re-read it, and the Web Store permission and data-use answers, when you:

- add or remove a permission or a host permission in `extension/manifest.json`;
- read a new kind of page data, or send anything anywhere other than `127.0.0.1`;
- change what is stored in `chrome.storage` (the keys are listed in section 4 of the policy);
- change what the helper writes to `~/.ar_browser` (the session log, recordings, state files);
- add any network call, telemetry, or remote code. The policy promises there is none.

The facts the policy rests on were taken from the code on 2026-11-21 (extension 0.9.x, package 0.2.x):
the extension opens only `ws://127.0.0.1:<port>` connections; `webRequest` notes every http and https request in memory
(last 80); the helper writes a session log by default (`BROWSER_AGENT_SESSION_LOG=0` turns it off).
