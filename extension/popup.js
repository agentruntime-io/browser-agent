// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_WS_PORT } from './constants.js';

const $ = (id) => document.getElementById(id);
let statusTimer = null;
/** After the user presses Connect: show "Connecting..." (not the install message) until connected or this time passes. */
let connectingUntil = 0;
let firstRender = true;
/** The Advanced section is opened once when the helper asks for the pairing token. */
let pairingShown = false;

function setStatus(text, cls) {
    const el = $('status');
    el.textContent = text;
    el.className = cls || '';
    clearTimeout(statusTimer);
    if (text) {
        statusTimer = setTimeout(() => {
            el.textContent = '';
            el.className = '';
        }, 6000);
    }
}

function ago(ms) {
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    return `${Math.round(s / 3600)} h ago`;
}

const MODE_HELP = {
    freeform: 'Agents can use any tab: open tabs, switch between them, open windows and close tabs.',
    follow: 'Agents can only use the tab you are on. When you switch tabs, they move with you. They cannot open or touch other tabs.',
    pinned: 'Agents can only use the tabs you pin below (one or several). They cannot open or touch any other tab.'
};

async function tabInfo(id) {
    try {
        const t = await chrome.tabs.get(id);
        return `${(t.title || t.url || '').slice(0, 44)} (#${id})`;
    } catch {
        return null;
    }
}

// ---- connection: ONE state, ONE message, the matching action ------------------------------------------------
// This block is the first thing in the popup. Anyone who has not installed the helper must see, at once, that it
// is needed and exactly what to run; nobody should have to scroll or wait to learn that.
//   connected   agents can use this browser                  [Disconnect]
//   paused      you pressed Disconnect                        [Connect]
//   notfound    nothing to connect to: show the install step  [Copy] [Setup guide] [Connect now]
//   pairing     a helper is running but refused our token     [Connect now] [Copy command]
const INSTALL_CMD = 'npx @agentruntime-labs/browser-agent install';
const START_CMD = 'browser-agent daemon';
// npx, because most people installed with `npx ... install` and have no `browser-agent` command on their PATH.
const TOKEN_CMD = 'npx @agentruntime-labs/browser-agent token';

function connState(st) {
    if (st.connected) return 'connected';
    if (Date.now() < connectingUntil) return 'connecting';
    if (st.autoConnectOff) return 'paused';
    if (st.tokenRejected) return 'pairing';
    // Seen a helper before: it is installed but not running. Never seen one: it probably is not installed yet.
    return st.everConnected ? 'stopped' : 'notfound';
}

function mkButton(label, cls, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = onClick;
    return b;
}

function renderConnection(st, ports) {
    const state = connState(st);
    const view = {
        connected: { pill: 'Connected', title: 'Connected', text: 'Agents can use this browser.' },
        connecting: { pill: 'Connecting...', title: 'Connecting...', text: 'Looking for the helper on this computer. This takes a few seconds.' },
        paused: { pill: 'Paused', title: 'Paused', text: 'You pressed Disconnect, so agents cannot use this browser until you connect again.' },
        pairing: {
            pill: 'Needs token',
            title: 'Pairing token needed',
            text: 'The helper is running and asks for a pairing token (it was started with --require-token). Run the command below in a terminal, paste the result under Advanced, Pairing token, then press Connect. You only do this once.'
        },
        stopped: {
            pill: 'Not connected',
            title: 'Helper not running',
            text: 'The helper stopped, or your AI app is closed. Start Claude Desktop or Cursor, or run the command below. This connects by itself as soon as it is running.'
        },
        notfound: {
            pill: 'Not connected',
            title: 'Install the helper to start',
            text: 'This extension needs a small free helper on your computer (Node.js 18 or newer). Run this once in a terminal, then restart Claude Desktop or Cursor. Already installed? It connects by itself in a few seconds.'
        }
    }[state];
    $('pill').className = 'pill' + (state === 'connected' ? ' on' : '');
    $('pillText').textContent = view.pill;
    $('connTitle').textContent = view.title;
    $('connText').textContent = view.text;

    const cmd = $('cmdBox');
    cmd.hidden = state !== 'notfound' && state !== 'stopped' && state !== 'pairing';
    cmd.textContent = state === 'pairing' ? TOKEN_CMD : state === 'stopped' ? START_CMD : INSTALL_CMD;
    if (state === 'pairing' && !pairingShown) {
        // The token field is under Advanced: open it once so the user sees where to paste.
        pairingShown = true;
        document.querySelector('details')?.setAttribute('open', '');
    }

    const agents = $('agents');
    agents.textContent = '';
    if (state === 'connected') {
        for (const p of ports) {
            const row = document.createElement('div');
            row.className = 'agent';
            const a = document.createElement('span');
            a.textContent = `Helper on port ${p}`;
            const b = document.createElement('span');
            b.textContent = st.lastRequest && st.lastRequest.port === p ? `${st.lastRequest.method}, ${ago(st.lastRequest.at)}` : 'idle';
            row.append(a, b);
            agents.appendChild(row);
        }
    }

    const actions = $('connActions');
    actions.textContent = '';
    const more = $('connMore');
    more.textContent = '';
    if (state === 'connecting') {
        const b = mkButton('Connecting...', '', () => {});
        b.disabled = true;
        actions.append(b);
    } else if (state === 'connected') {
        actions.append(mkButton('Disconnect', 'small', () => $('disconnect').click()));
    } else if (state === 'paused') {
        actions.append(mkButton('Connect', 'primary', () => $('connect').click()));
    } else if (state === 'pairing') {
        actions.append(
            mkButton('Connect now', 'primary', () => $('connect').click()),
            mkButton('Copy command', '', async () => {
                try {
                    await navigator.clipboard.writeText(TOKEN_CMD);
                    setStatus('Copied. Paste it in a terminal.', 'ok');
                } catch {
                    setStatus('Could not copy. Select the command above.', 'err');
                }
            })
        );
    } else if (state === 'stopped') {
        actions.append(
            mkButton('Connect now', 'primary', () => $('connect').click()),
            mkButton('Copy command', '', async () => {
                try {
                    await navigator.clipboard.writeText(START_CMD);
                    setStatus('Copied. Paste it in a terminal.', 'ok');
                } catch {
                    setStatus('Could not copy. Select the command above.', 'err');
                }
            }),
            mkButton('Setup guide', 'small', () => $('openGuide').click())
        );
        more.textContent = 'Reinstalling or setting up again? Run: ' + INSTALL_CMD;
    } else {
        actions.append(
            mkButton('Copy command', 'primary', async () => {
                try {
                    await navigator.clipboard.writeText(INSTALL_CMD);
                    setStatus('Copied. Paste it in a terminal.', 'ok');
                } catch {
                    setStatus('Could not copy. Select the command above and copy it.', 'err');
                }
            }),
            mkButton('Setup guide', '', () => $('openGuide').click()),
            mkButton('Connect now', 'small', () => $('connect').click())
        );
        more.textContent = 'Helper installed but not running? Start Claude Desktop or Cursor, or run: browser-agent daemon';
    }
}

async function render() {
    $('ver').textContent = ' v' + chrome.runtime.getManifest().version;
    const stored = await chrome.storage.local.get(['wsPort', 'sessionToken', 'connectedTabId', 'profileLabel']);
    if (firstRender && location.hash.length > 1) {
        const q = new URLSearchParams(location.hash.slice(1));
        if (q.get('port')) $('port').value = q.get('port');
        if (q.get('token') !== null) $('token').value = q.get('token');
    }
    if (firstRender) {
        if (stored.wsPort && !location.hash) $('port').value = String(stored.wsPort);
        if (stored.sessionToken && !location.hash) $('token').value = String(stored.sessionToken);
        firstRender = false;
    }

    const st = await chrome.runtime.sendMessage({ type: 'get-ws-status' }).catch(() => ({ connected: false }));

    // Profile name: show the name agents actually see, including the automatic one.
    if (document.activeElement !== $('label')) {
        $('label').value = stored.profileLabel || st.label || '';
    }
    $('labelHint').textContent = stored.profileLabel
        ? 'Agents see this name when they choose a browser profile.'
        : 'Automatic name. Rename it so agents can tell your profiles apart.';
    $('instanceId').textContent = st.instanceId ? `profile id ${st.instanceId.slice(0, 8)}` : '';

    const ports = st.ports ?? [];
    renderConnection(st, ports);

    const mode = st.tabMode || 'freeform';
    for (const [id, m] of [['modeFreeform', 'freeform'], ['modeFollow', 'follow'], ['modePinned', 'pinned']]) {
        $(id).classList.toggle('active', mode === m);
    }
    $('modeHelp').textContent = MODE_HELP[mode];
    $('pinBox').hidden = mode !== 'pinned';
    if (mode === 'pinned') {
        const list = $('pinList');
        list.textContent = '';
        const ids = st.pinned ?? [];
        if (!ids.length) {
            const d = document.createElement('div');
            d.className = 'hint';
            d.textContent = 'No tab pinned yet. Go to the tab you want and click Pin this tab.';
            list.appendChild(d);
        }
        for (const id of ids) {
            const row = document.createElement('div');
            row.className = 'agent';
            const name = document.createElement('span');
            name.textContent = (await tabInfo(id)) ?? `#${id}`;
            const x = document.createElement('button');
            x.className = 'small';
            x.type = 'button';
            x.textContent = 'Unpin';
            x.onclick = () => unpin(id);
            row.append(name, x);
            list.appendChild(row);
        }
    }
    const live = st.lastRequest?.tabId != null ? await tabInfo(st.lastRequest.tabId) : null;
    $('tabLive').textContent = live ? `Last acted on: ${live}` : '';
}

// ---- connection -------------------------------------------------------------------------------
$('connect').onclick = async () => {
    const port = parseInt($('port').value, 10);
    const token = $('token').value.trim();
    if (!Number.isFinite(port) || port <= 0) {
        setStatus('Invalid port', 'err');
        return;
    }
    connectingUntil = Date.now() + 8000;
    void render();
    const poll = setInterval(() => void render(), 600);
    await chrome.storage.local.set({ wsPort: port, sessionToken: token });
    const r = await chrome.runtime.sendMessage({ type: 'connect', port, token });
    connectingUntil = 0;
    clearInterval(poll);
    const st = r?.ok ? {} : await chrome.runtime.sendMessage({ type: 'get-ws-status' }).catch(() => ({}));
    setStatus(
        r?.ok
            ? 'Connected.'
            : st.tokenRejected
              ? `The helper did not accept that token. Run ${TOKEN_CMD} and paste the result.`
              : 'No helper found yet. It will connect by itself when it is running.',
        r?.ok ? 'ok' : 'err'
    );
    await render();
};

$('disconnect').onclick = async () => {
    await chrome.runtime.sendMessage({ type: 'disconnect' });
    setStatus('Disconnected. Auto-connect is off until you press Connect.');
    await render();
};

// ---- which tabs agents can use ---------------------------------------------------------------------
// Only this popup changes the mode or the pins: no agent tool or CLI command can, so the pin really is a lock.
async function pinnedIds() {
    const o = await chrome.storage.local.get(['pinnedTabs', 'connectedTabId']);
    if (Array.isArray(o.pinnedTabs)) return o.pinnedTabs;
    return o.connectedTabId != null ? [o.connectedTabId] : [];
}
async function setMode(mode) {
    await chrome.storage.local.set({ tabMode: mode });
    await render();
}
async function pinCurrent() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) {
        setStatus('No tab to pin', 'err');
        return;
    }
    const ids = await pinnedIds();
    if (!ids.includes(tab.id)) ids.push(tab.id);
    await chrome.storage.local.set({ pinnedTabs: ids, tabMode: 'pinned' });
    setStatus(`Pinned: ${(tab.title || '').slice(0, 40)}`, 'ok');
    await render();
}
async function unpin(id) {
    await chrome.storage.local.set({ pinnedTabs: (await pinnedIds()).filter((x) => x !== id) });
    await render();
}
$('modeFreeform').onclick = () => setMode('freeform');
$('modeFollow').onclick = () => setMode('follow');
$('modePinned').onclick = () => setMode('pinned');
$('pinThis').onclick = pinCurrent;

// ---- profile name -----------------------------------------------------------------------------
$('saveLabel').onclick = async () => {
    const r = await chrome.runtime.sendMessage({ type: 'set-label', label: $('label').value });
    setStatus(r?.ok ? `Saved as "${r.label}". Reconnecting...` : 'Could not save the name.', r?.ok ? 'ok' : 'err');
    $('label').blur();
    setTimeout(render, 800);
};
$('label').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('saveLabel').click();
});

// ---- DevTools permission ----------------------------------------------------------------------
async function refreshDevtools() {
    const o = await chrome.storage.local.get(['devtoolsMode', 'devtoolsUntil']);
    const always = o.devtoolsMode === 'always';
    const left = typeof o.devtoolsUntil === 'number' ? Math.ceil((o.devtoolsUntil - Date.now()) / 60000) : 0;
    $('devtools').checked = always || left > 0;
    // A timed grant (the 10-minute choice in the Allow window) can be made permanent here without switching off and on.
    $('devtoolsKeep').hidden = always || left <= 0;
    $('devtoolsNote').textContent = always
        ? 'Allowed until you turn it off (use the switch). Chrome shows its debugging bar only during calls that need it.'
        : left > 0
          ? `Allowed for about ${left} more minute${left === 1 ? '' : 's'}. Chrome shows its debugging bar only during calls that need it.`
          : 'Off. No Chrome debugging bar. Needed only for dark-mode emulation and full-page screenshots.';
}
$('devtools').onchange = async (e) => {
    if (e.target.checked) {
        await chrome.storage.local.set({ devtoolsMode: 'always' });
    } else {
        await chrome.storage.local.remove(['devtoolsMode', 'devtoolsUntil']);
    }
    await refreshDevtools();
};
$('devtoolsKeep').onclick = async () => {
    await chrome.storage.local.set({ devtoolsMode: 'always' });
    await refreshDevtools();
};
chrome.storage.local.get('autoDevtools').then(({ autoDevtools }) => {
    $('autoDevtools').checked = autoDevtools !== false;
});
$('autoDevtools').onchange = (e) => {
    void chrome.storage.local.set({ autoDevtools: e.target.checked });
};

// ---- copy helpers -----------------------------------------------------------------------------
async function bridgePort() {
    const { serverBridgePort } = await chrome.storage.local.get('serverBridgePort');
    const field = parseInt($('port').value, 10);
    if (typeof serverBridgePort === 'number' && serverBridgePort > 0) return serverBridgePort;
    return Number.isFinite(field) ? field : DEFAULT_WS_PORT;
}

$('copyMcpSnippet').onclick = async () => {
    const port = await bridgePort();
    const obj = {
        mcpServers: {
            'browser-agent': {
                command: 'node',
                args: ['REPLACE_WITH_ABSOLUTE_PATH_TO_REPO/server/dist/main.js'],
                env: {
                    BROWSER_AGENT_WS_PORT: String(port),
                    BROWSER_AGENT_CONFIRM_CROSS_ORIGIN: '0',
                    BROWSER_AGENT_CONFIRM_TAB_CLOSE: '0',
                    BROWSER_AGENT_ALLOW_EVAL: '0'
                }
            }
        }
    };
    try {
        await navigator.clipboard.writeText(JSON.stringify(obj, null, 2));
        setStatus('Copied. Replace REPLACE_WITH_ABSOLUTE_PATH_TO_REPO in args[0].', 'ok');
    } catch {
        setStatus('Clipboard failed.', 'err');
    }
};

$('copyPairing').onclick = async () => {
    const port = await bridgePort();
    const token = $('token').value.trim();
    const block = [
        `WebSocket port: ${port}`,
        `Pairing token: ${token ? `(set in the popup; show it with: ${TOKEN_CMD})` : '(empty: only needed if the helper runs with --require-token)'}`,
        '',
        'Deep link: ' + chrome.runtime.getURL(`popup.html#port=${encodeURIComponent(String(port))}`)
    ].join('\n');
    try {
        await navigator.clipboard.writeText(block);
        setStatus('Copied pairing info.', 'ok');
    } catch {
        setStatus('Clipboard failed.', 'err');
    }
};

chrome.storage.local.get('allowEval').then(({ allowEval }) => {
    $('allowEval').checked = allowEval === true;
});
$('allowEval').onchange = (e) => {
    void chrome.storage.local.set({ allowEval: e.target.checked });
    setStatus(e.target.checked ? 'Script evaluation allowed for agents.' : 'Script evaluation switched off.', e.target.checked ? 'err' : 'ok');
};

$('openGuide').onclick = (e) => {
    e.preventDefault();
    void chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
};

void render();
void refreshDevtools();
setInterval(() => void render(), 3000);
setInterval(() => void refreshDevtools(), 15000); // keeps the "N more minutes" text and the Keep button current
