---
name: browser-agent
description: Control the user's real Chrome (their signed-in profiles and tabs) through the browser-agent CLI or MCP tools. Use when a task needs a logged-in browser, several Chrome profiles, screenshots, clicking or typing in web pages, canvas apps and games, phone or tablet width checks, recordings, or UX testing of a web app. Not for headless scraping or a clean-slate browser.
---

# browser-agent

Drives the user's real Chrome through an extension. Works from a shell (`browser-agent ...`, no MCP host needed) or as MCP tools (`browser_*`). Same capabilities in both.

## Before anything

1. `browser-agent status`. It starts the background daemon if needed and says whether the Chrome extension is connected. If not: ask the user to open the extension popup and press **Connect** (or reload the extension). Do not try to fix Chrome yourself.
2. **First call: `browser-agent call get_current_tab`** (MCP: `browser_get_current_tab`). It returns the tab you will act on, the Chrome profile, the tab mode and what that mode allows. Read `tabRule` before acting.
3. `browser-agent profiles` if there is more than one Chrome profile. Pick with `use <name>` or `--profile <name>` (a piece of the name is enough). With no choice, commands go to the profile whose window the user focused last.

## What the user controls (never change these yourself)

- **Tab mode**, set only in the extension popup: **Freeform** (any tab; you may open, switch and close tabs and open windows), **Follow** (only the tab the user is on), **Pinned** (only the tabs the user pinned). In Follow and Pinned, calls outside the allowed tabs fail with `tab_not_allowed`: work on the allowed tab, or ask the user to change the mode. Do not retry other tabs.
- **DevTools access** (shows Chrome's debugging bar). Needed only for dark-mode emulation, full-page screenshots, trusted mouse or wheel input (`--engine cdp`) and true phone emulation. The first such call opens an **Allow** window for the user. Prefer the default methods; ask before relying on DevTools.
- **Script evaluation** (`browser_evaluate`) is off unless the user turned it on.

## Working loop

Observe, act, verify. Prefer text over pictures.

1. `snapshot` lists clickable elements as `@e3 button "Submit"`. Use those refs: `click @e3`, `fill @e5 "text"`, `press Enter`.
2. `text` returns the page text when you need content.
3. After an action, verify with `get_current_tab`, `wait-for "text"`, or `snapshot` again. Refs go stale after navigation or when another agent took a snapshot: take a new one.
4. Use `shot` only when you need to see layout or a canvas. Crop and enlarge instead of full pictures: `shot --region x,y,w,h --scale 3`.

## Tabs and windows

- Name a tab explicitly with `--tab <id>` or `--on <text found in its URL or title>` (always works if the mode allows that tab).
- `open <url>` opens a tab and makes it your default; `use-tab <text|id>` sets the default tab; `tabs` and `windows` list what the mode lets you see.
- A tab in a **minimized** window cannot be captured: use `shot --restore` (flashes the window briefly) or `window open <url>` for a window you own. Never touch tabs you did not open unless the user told you to.

## Canvas apps and games (no elements to click)

`shot` first, then `click --x N --y N --on-shot` (coordinates read off the picture; works after cropped or enlarged shots), `wheel --x --y --dy`, `wait-change` (waits until the screen settles, or `--change` until it changes), `click --audit` (saves before and after pictures under `~/.ar_browser/audit/`). Default clicks are untrusted page events; if the app ignores them, `--engine cdp` needs the user's DevTools permission. Never click anything that spends money or in-game currency. Respect a site's terms; the user decides about account risk.

## DevTools access: a suggestion to offer, not a rule

DevTools access gives more power but makes Chrome show a "started debugging this browser" bar while a call runs. For everyday browsing the default methods are usually the better fit, so start there. Debugging and testing work is where DevTools access often helps, and it is worth suggesting to the user in those cases:

| When this comes up | Why DevTools access helps |
|---|---|
| Checking real phone or tablet behaviour: touch events, mobile user agent, pixel ratio, mobile-only code | Zoom-based phone width only changes the layout width. |
| Dark mode or other media-feature checks (`scheme dark`) | There is no other way to override the page's colour scheme. |
| Full-page or clipped screenshots, screenshots of hidden tabs | Normal capture needs a visible, painted window. |
| Apps that ignore ordinary clicks or wheel input (some canvases and games) | DevTools sends trusted input (`--engine cdp`). |
| Smooth screen recordings | Default recording is about 2 frames per second. |

How you might put it to the user: "To check the real phone behaviour I can use Chrome DevTools access. Chrome will show its debugging bar while I run those calls, you click Allow once, and you can switch it off again in the extension popup afterwards. Want me to use it?"

Some things that help:
- The choice is the user's. They give access in the Allow window (for 10 minutes, or until they turn it off) or with the popup switch. Calls that need it fail with `cdp_not_enabled` until then, and you should not try to get around that.
- Once they have allowed it for a debugging session, use it freely for that work.
- When the debugging part is finished, mention that they can turn **DevTools access** off again so it is not left on for everyday browsing.
- If something simpler does the job (a smaller window, `--restore`, `window open`, the site's own theme or device settings, a text `snapshot`), that is often easier, and there is no need to ask.

## Phone, tablet, dark mode, recording

- For a real 375 px wide page without DevTools, open a popup-type window: `window open <url> --phone` (a normal Chrome window cannot go narrower than about 516 px). `viewport mobile|tablet|WxH` zooms the current tab instead (layout responds like a phone; no touch, no mobile user agent); `reset` afterwards. `--engine cdp` gives real emulation: offer it as described above.
- `scheme dark|light` needs DevTools access (offer it as above). A site with its own theme setting ignores the emulation; change the site's own setting instead.
- `record start`, `record stop name --gif` write an MP4 under `~/.ar_browser/recordings/`. Without DevTools it is about 2 frames per second of the visible tab.

## Safety rules

- Never type passwords, one-time codes or card numbers into pages. Stop and ask the user to do it.
- Do not submit forms, send messages, buy, delete or publish unless the user clearly asked for that exact action.
- Do not read or print tabs unrelated to the task. Filter lists before showing them.
- Test only on pages the user pointed you at. Close windows you opened.

## Quoting URLs and text

`&`, `?`, `%`, `#`, quotes and spaces break in shells. PowerShell: single quotes. cmd: double quotes. bash and zsh: single quotes. Or use `browser-agent shell` (a prompt that needs no quoting), `open --clip` (URL from the clipboard) or `open -` (URL from stdin). Details: `docs/SHELL_QUOTING.md`.

## When it fails

| Symptom | Do this |
|---|---|
| `extension: NOT connected` | Ask the user to press Connect in the popup (check "Auto-connect" line), reload the extension, or start Claude Desktop so its server runs. |
| `tab_not_allowed` | Read `tabRule` from `get_current_tab`; ask the user to change the tab mode or pin the tab. |
| `cdp_not_enabled` | The user must allow DevTools access (Allow window or popup switch). |
| `tab_not_painting` | The tab is in a minimized or hidden window: `--restore` or `window open`. |
| `stale_ref` | Take a new `snapshot`. |
| `No connected Chrome profile matches` | `browser-agent profiles` to see names. |

Full command list: `browser-agent help-control`. Tool tables: `docs/MCP_TOOLS.md`. Safety notes: `docs/SAFETY.md`.
