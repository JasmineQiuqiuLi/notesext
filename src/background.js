importScripts("shared/storage.js");

function downloadJson(filename, payload) {
  const json = JSON.stringify(payload, null, 2);
  const url = `data:application/json;charset=utf-8,${encodeURIComponent(json)}`;

  return chrome.downloads.download({
    url,
    filename,
    saveAs: true,
    conflictAction: "uniquify"
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.scope !== "aicn") {
    return false;
  }

  if (message.type === "export-all") {
    aicnGetAllData()
      .then((data) => downloadJson("ai-chat-notes-export.json", data))
      .then((downloadId) => sendResponse({ ok: true, downloadId }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === "get-tab-context") {
    sendResponse({
      ok: true,
      tabId: sender.tab?.id || null,
      url: sender.tab?.url || null
    });
    return false;
  }

  return false;
});
