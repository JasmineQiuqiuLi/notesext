# AI Chat Notes & Highlights

A Manifest V3 Chrome extension for local notes, highlights, and collapsible messages on AI chat conversations.

## Current support

- ChatGPT conversation pages at `https://chatgpt.com/c/...`
- Local persistence through `chrome.storage.local`
- Manual JSON export/import
- Optional folder backup from the extension options page when the browser grants File System Access permission

Claude and Gemini are intended as future adapters behind the same provider interface.

## Load in Chrome

1. Open `chrome://extensions`.
2. Enable Developer mode.
3. Select **Load unpacked**.
4. Choose this folder: `C:\Users\yl73\notesext`.
5. Open a ChatGPT conversation and hover over a message.

## Use

- `H`: save a highlight for selected text inside the message.
- `N`: add a note to the whole message.
- `...`: collapse or unfold the message.

The extension stores only annotation metadata: notes, selected highlight snippets, collapse state, provider, conversation ID, and timestamps.
