document.getElementById("openOptions").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

document.getElementById("exportAll").addEventListener("click", async () => {
  const status = document.getElementById("status");
  status.textContent = "Preparing export...";
  const response = await chrome.runtime.sendMessage({ scope: "aicn", type: "export-all" });
  status.textContent = response?.ok ? "Export started." : `Export failed: ${response?.error || "unknown error"}`;
});

chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
  const status = document.getElementById("status");
  const url = tab?.url || "";
  if (/^https:\/\/chatgpt\.com\/c\//.test(url)) {
    status.textContent = "Notes and highlights are active on this ChatGPT conversation.";
  } else if (/^https:\/\/chatgpt\.com\//.test(url)) {
    status.textContent = "Open a ChatGPT conversation to use notes and highlights.";
  } else {
    status.textContent = "This version supports ChatGPT conversations.";
  }
});
