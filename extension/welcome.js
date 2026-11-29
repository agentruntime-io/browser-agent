// SPDX-License-Identifier: Apache-2.0
for (const b of document.querySelectorAll('button[data-copy]')) {
    b.addEventListener('click', async () => {
        const text = document.getElementById(b.dataset.copy)?.textContent ?? '';
        try {
            await navigator.clipboard.writeText(text);
            b.textContent = 'Copied';
        } catch {
            b.textContent = 'Select and copy';
        }
        setTimeout(() => (b.textContent = 'Copy'), 1800);
    });
}
