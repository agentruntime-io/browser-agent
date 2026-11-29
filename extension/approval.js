// SPDX-License-Identifier: Apache-2.0
const params = new URLSearchParams(location.search);
const rid = params.get('rid');
const titleEl = document.getElementById('title');
const riskEl = document.getElementById('risk');
const summaryEl = document.getElementById('summary');
const suggestedEl = document.getElementById('suggested');

async function main() {
    if (!rid) {
        titleEl.textContent = 'Missing request id';
        return;
    }
    const key = `confirm:${rid}`;
    const data = (await chrome.storage.session.get(key))[key];
    if (!data) {
        titleEl.textContent = 'Request expired or unknown';
        return;
    }
    titleEl.textContent = data.title || 'Confirm';
    riskEl.textContent = data.risk || 'unknown';
    summaryEl.textContent = data.summary || '';
    if (data.suggestedAction) {
        suggestedEl.style.display = 'block';
        suggestedEl.textContent = 'Suggested: ' + data.suggestedAction;
    }
}

function finish(decision) {
    if (!rid) {
        return;
    }
    if (decision === 'approved') {
        chrome.runtime.sendMessage({
            type: 'approval-done',
            rid,
            decision: 'approved',
            approvalToken: crypto.randomUUID(),
            approvedAt: new Date().toISOString()
        });
    } else {
        chrome.runtime.sendMessage({
            type: 'approval-done',
            rid,
            decision: 'denied',
            reason: 'user_rejected'
        });
    }
    window.close();
}

document.getElementById('approve').onclick = () => finish('approved');
document.getElementById('deny').onclick = () => finish('denied');

void main();
