# Security policy

browser-agent lets an AI agent act in your real, signed-in browser, so security reports matter.

## Reporting a vulnerability

Please do **not** open a public issue for a security problem.

- Use **GitHub private vulnerability reporting**: the **Security** tab of this repository, then **Report a vulnerability**.
- Or email **security@agentruntime.io**. Send what you found, how to reproduce it, and the version
  (the package version from `npm ls -g @agentruntime-labs/browser-agent`, and the extension version in the popup).

We aim to acknowledge a report within 5 working days. We will tell you when it is fixed, and credit you if you want.

## What is in scope

- The helper (`server/`, `cli/`) and the extension (`extension/`): for example a web page or another program on the
  computer gaining control of the browser, the pairing token (when turned on) leaking, or a tool acting outside the tab
  mode the user set.
- The packages published on npm as `@agentruntime-labs/browser-agent`.

## Known design limits (not vulnerabilities)

- An agent you connect can do what you can do on the tabs its tab mode allows. Use the tab modes and the opt-in
  confirmations described in [docs/SAFETY.md](docs/SAFETY.md).
- A program running as you on your computer can act as the extension: without the pairing token it can simply connect,
  and with `--require-token` it can read `~/.ar_browser/bridge-token`. The token is there for other extensions and other
  users' programs, not for malware running as you.

## Supported versions

Only the latest release on npm receives fixes.
