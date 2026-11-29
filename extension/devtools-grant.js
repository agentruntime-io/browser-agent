// SPDX-License-Identifier: Apache-2.0
// One-click grant page: a click here is the user gesture Chrome requires for an optional permission.
async function finish(granted) {
    try {
        await chrome.runtime.sendMessage({ type: 'devtools-grant-result', granted });
    } catch {
        /* background may already have closed this window */
    }
    window.close();
}

// Chrome cannot grant `debugger` at run time, so this extension keeps its own switch (see cdp.js enabled()).
document.getElementById('allow').onclick = async () => {
    await chrome.storage.local.set({ devtoolsUntil: Date.now() + 10 * 60 * 1000 });
    await finish(true);
};
document.getElementById('allowAlways').onclick = async () => {
    await chrome.storage.local.set({ devtoolsMode: 'always' });
    await finish(true);
};
document.getElementById('deny').onclick = () => finish(false);

// Enter allows, Escape denies; the Allow button gets focus so a keypress is enough.
document.getElementById('allow').focus();
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        void finish(false);
    }
});
