# Changelog

## 0.2.3 (unreleased)

The pairing token is optional again, so an install needs no extra step. Extension 0.9.4.

### Changed
- **No pairing step by default.** 0.2.2 made the helper ask the extension for a pairing token, which meant every new install had to run `browser-agent token` and paste the result into the popup. That step is now opt-in. The Origin check from 0.2.2 stays on and is what keeps web pages out: a page cannot change its `Origin`, and the bridge refuses every handshake that is not from the extension's own origin (HTTP 403).
  - What is given up by default: another installed browser extension, or another user's program on the computer, could connect and act as your extension. A program running as you could always do this, with or without a token (it can read the token file). If you want the token, turn it on: `browser-agent install --require-token`, or start the helper with `--require-token`, or set `BROWSER_AGENT_REQUIRE_TOKEN=1`. Then run `npx @agentruntime-labs/browser-agent token` and paste the result into the popup once (Advanced, Pairing token, Connect).
  - `browser-agent install` writes no flag by default. The old `--insecure-no-token` flag is accepted and does nothing (it names the new default); `npm run start:insecure` is replaced by `npm run start:require-token`.
  - `~/.ar_browser/bridge-token` is now only created when the token is required or when you run `browser-agent token`.
  - Code: `tokenRequired()` in `server/src/bridgeToken.ts`; `serverEntry()` and `applyBrowserServer()` in `cli/mcp.mjs` take `requireToken`.
- **Popup and messages name a command that works.** The "Pairing token needed" state (shown only when a helper that requires the token refuses the connection) now says `npx @agentruntime-labs/browser-agent token`. 0.2.2 said `browser-agent token`, which does not exist on the PATH of anyone who installed with `npx`.
- Tests: `bridgeToken.test.ts` (when the token is required), `cliMcp.test.ts` (install writes no flag by default, `--require-token` when asked), and `server/e2e/pairing.spec.ts` (the extension connects with no token when none is required, and is asked for one when it is).

## 0.2.2 (2026-11-29)

A security fix for the local connection, renames, an installer fix, a Firefox build and a popup button. Extension 0.9.3.

### Security
- **A web page could pose as the extension.** The helper listens on `127.0.0.1` for the extension's WebSocket, but it did not check where a connection came from, and `browser-agent install`, the command-line daemon and the committed `.cursor/mcp.json` started it with `--insecure-no-token`. Any web page open in the same browser could connect to it from page script, say it was the extension, and receive the agent's tool calls (text it was told to type, page content it asked for) and answer them with made-up results. Present in 0.2.0 and 0.2.1 (the versions checked). Found in a code review.
  - The bridge now refuses every WebSocket handshake whose `Origin` is not the extension's own (`chrome-extension://…`, `moz-extension://…`); a handshake with no `Origin` (a program, not a page) goes on to the token check. This holds with the token on or off. A page cannot change its `Origin`.
  - The pairing token is now on by default. It is one secret per computer, created on first start in `~/.ar_browser/bridge-token` (new file) and shared by every helper process, so the extension is paired once, not per server start. `browser-agent token` prints it (`server/src/bridgeToken.ts`, `cli/main.mjs`). The token is compared in constant time and is no longer printed to stderr, where host log files could keep it.
  - `browser-agent install`, `browser-agent daemon` and `.cursor/mcp.json` no longer pass `--insecure-no-token`. The flag still works for development (`npm run start:insecure`); the helper then prints a warning.
  - Extension: when a helper refuses the token, the popup shows "Pairing token needed" with the command to run and opens the Advanced section, instead of retrying every few seconds. The field is now called "Pairing token".
  - Tests: `bridge.test.ts` (web-page origins get 403 with the token off and on; the extension origin with the right token is accepted, with a wrong or missing token it is refused; Firefox form too), `bridgeToken.test.ts`, `cliMcp.test.ts`.
- **Upgrading.** A config written by an older `browser-agent install` still has `--insecure-no-token` and keeps working (web pages are refused either way, but any program on the computer can still act as the extension). To turn the token on, run `browser-agent install` again, restart Cursor or Claude Desktop, then run `browser-agent token` and paste the result into the extension popup (Advanced, Pairing token, Connect), once.

### Renamed
- MCP server key in Cursor and Claude Desktop: `browser-automation` is now `browser-agent`. `browser-agent install` and `uninstall` also remove the old key, so a host never lists the server twice. The server reports itself as `browser-agent`.
- Settings: every `BROWSER_AUTOMATION_*` is now `BROWSER_AGENT_*` (server, command line, extension popup snippet, docs). The old names still work: `server/src/envCompat.ts` (first import in `main.ts`) copies an old name to the new one when the new one is unset and prints one warning; `cli/daemon.mjs` does the same for the data folder. This keeps saved safety settings such as `BROWSER_AUTOMATION_ALLOW_EVAL` and `..._CONFIRM_CROSS_ORIGIN` from silently stopping.
- Skill: the bundled skill is now `browser-agent` (it was `browser-automation`). The server copies the folders under `skills/` into `~/.ar_browser/skills/` on first start; an old `browser-automation` folder there is unused and can be deleted.
- Pacing: `BROWSER_AGENT_HUMAN_LIKE`, `..._MIN_MS` and `..._MAX_MS` are now `BROWSER_AGENT_PACING`, `..._MIN_MS` and `..._MAX_MS` (the old names still work with a warning). Pages that ask for human verification are now always flagged `humanRequired`, no longer only when pacing is on; the Amazon-specific patterns were dropped.
- Not renamed: the `~/.ar_browser` folder.

### Removed
- The bot-detector survey: the tools `browser_get_bot_detector_catalog`, `browser_survey_start` and `browser_survey_next`, the catalog file, and the verdict fields (`verdictExcerpt`, `verdictMatched`) on page text.
- The managed browser no longer changes the headless user agent or hides Chromium's automation indicators. It reports its own user agent and shows the normal indicators.
- The `openai-test-client` test harness and the maintainer runbooks. They were never part of the product.

### Fixed
- `browser-agent install` and `uninstall` used to rewrite the host config with only the `mcpServers` list and delete every other top-level key. In Claude Desktop that removed `preferences` and `coworkUserFilesPath`. They now keep every other key (`cli/mcp.mjs`). Anyone who ran an earlier version of install on Claude Desktop should check that file; the installer left a `.bak-<time>` copy next to it.

### Added
- Firefox build: `node scripts/build-firefox.mjs` (also `npm run build:firefox`) writes `extension-firefox/` with a Firefox manifest. See `docs/FIREFOX.md`. The Firefox manifest overrides the default Manifest V3 policy, because Firefox's default (`upgrade-insecure-requests`) turned `ws://127.0.0.1` into `wss://` and the extension never connected. Experimental: it passes `web-ext lint` and works in a throwaway Firefox profile (connect, list tabs, open a page, read text), and the DevTools-protocol features do not work there.
- Popup: when DevTools access was allowed for a limited time (the "Allow for 10 minutes" choice), a **Keep on until I turn it off** button now appears under the countdown, so a timed grant can be made permanent without switching off and on again. Once permanent, the note says so and the switch turns it off. The countdown text refreshes every 15 seconds while the popup is open.
- Tests: `envCompat.test.ts`; `skillsInstructions.test.ts` now uses a throwaway data folder instead of depending on what an earlier run left in `~/.ar_browser`.

## 0.2.1 (2026-11-25)

Links and store readiness only; no behaviour change. Extension 0.9.2.

### Changed
- The extension welcome page, popup, README and docs link to the npm package pages, and the welcome page also links to the
  public privacy policy (https://www.agentruntime.io/legal/browser-agent-privacy).
- `package.json` `homepage` points at https://www.agentruntime.io/labs/browser-agent.
- `docs/PRIVACY_POLICY.md` is now a pointer to the public policy; the old draft (`docs/privacy-policy.html`) is removed because
  it said less than the extension does (it left out the helper's session log and that every http and https request is noted
  in memory).

## 0.2.0 (2026-11-20)

Licence changed to Apache-2.0 (`LICENSE`, `NOTICE`, SPDX headers, `docs/THIRD_PARTY_LICENSES.md`).

### Added
- **Shell CLI** that drives the browser without an MCP host: `daemon`, `stop`, `status`, `wait`, `tools`, `call`, an
  interactive `shell`, and shortcuts (`tabs`, `windows`, `snapshot`, `nav`, `open`, `use-tab`, `click`, `fill`, `shot`,
  `viewport`, `scheme`, `record`, `window`, `clip`, ...). `--profile`, `--tab`, `--on`, `--json` on any command.
- **Several Chrome profiles** connect at once; each is named in the popup. `profiles`, `use <name>`, `--profile`.
  Commands that name no profile go to the profile whose window was focused last.
- **Tab modes** set only in the popup: Freeform (default), Follow, Pinned (one or several tabs). Pinned and Follow
  refuse tabs outside the allowed set. `browser_get_current_tab` reports the tab, profile, mode and rule.
- **Screenshots that work without a visible window** (DevTools capture), full-page, `--region` and `--scale`,
  `--restore` for minimized windows, `imageScale` and viewport info to map a picture back to page pixels.
- **Canvas and game tools:** `click --x --y` (`--on-shot`, `--audit`), `wheel`, `wait-change`, double-click, right-click,
  drag, mouse move with hold.
- **Emulation:** phone and tablet widths by page zoom (no debugger bar), dark mode and trusted input through DevTools.
- **Recording** to MP4 and GIF, clipboard read and write, window tools, downloads from the extension.
- Extension: auto-connect and reconnect, redesigned black-and-white popup, optional DevTools permission with a
  one-click Allow window, script evaluation switched off until the user turns it on.

### Changed
- DevTools features (dark-mode emulation, full-page screenshots, trusted mouse input) need the `debugger` permission, which Chrome
  does not allow as optional. The extension therefore declares it but gates it itself: it never attaches the debugger unless the
  user allowed DevTools (for 10 minutes or until they switch it off), and Chrome shows its debugging bar only during those calls.
- Extension name is **AgentRuntime Browser Agent** (extension 0.9.1); the command line tool is still `browser-agent`.
- The popup shows one connection state at a time (Connected, Paused, Connecting, Helper not running, Install the helper) and
  opens a setup guide on first install. Fewer failed port attempts: three standard ports, ports that worked before, and a back-off.
- Real phone-width pages without DevTools: `window open <url> --phone` (a popup-type window can be narrower than a normal one).

### Notes
- Trusted mouse and wheel input, dark-mode emulation and full-page screenshots need the user to allow DevTools access.
- A tab in a minimized window cannot be captured unless `--restore` is used.
