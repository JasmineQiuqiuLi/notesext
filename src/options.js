const DB_NAME = "aicn-file-handles";
const STORE_NAME = "handles";
const HANDLE_KEY = "backup-directory";
const DEFAULT_SHORTCUTS = {
  highlight: "Ctrl+Shift+H",
  note: "Ctrl+Shift+Y",
  fold: "Ctrl+Shift+F"
};
const RESERVED_SHORTCUTS = new Set([
  "Ctrl+N",
  "Ctrl+T",
  "Ctrl+W",
  "Ctrl+F",
  "Ctrl+H",
  "Ctrl+L",
  "Ctrl+R"
]);

let directoryHandle = null;
let shortcutCaptureAction = null;

function setStatus(message) {
  document.getElementById("status").textContent = message;
}

function openHandleDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function idbGet(key) {
  const db = await openHandleDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const request = tx.objectStore(STORE_NAME).get(key);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result || null);
  });
}

async function idbSet(key, value) {
  const db = await openHandleDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(value, key);
    tx.onerror = () => reject(tx.error);
    tx.oncomplete = () => resolve();
  });
}

async function verifyPermission(handle, readWrite) {
  const options = { mode: readWrite ? "readwrite" : "read" };
  if ((await handle.queryPermission(options)) === "granted") {
    return true;
  }
  return (await handle.requestPermission(options)) === "granted";
}

async function refreshStats() {
  const data = await aicnGetAllData();
  const bytes = await chrome.storage.local.getBytesInUse(null);
  document.getElementById("conversationCount").textContent = String(
    Object.keys(data.conversations || {}).length
  );
  document.getElementById("storageUsage").textContent = `${Math.ceil(bytes / 1024)} KB`;

  const settings = await aicnGetSettings();
  document.getElementById("autoFileBackup").checked = Boolean(settings.autoFileBackup);
  renderShortcuts(settings.shortcuts || DEFAULT_SHORTCUTS);
}

async function refreshFolder() {
  directoryHandle = await idbGet(HANDLE_KEY);
  document.getElementById("folderStatus").textContent = directoryHandle
    ? `Backup folder selected: ${directoryHandle.name}`
    : "No backup folder selected.";
}

async function writeFolderBackup() {
  if (!directoryHandle) {
    throw new Error("Choose a backup folder first.");
  }

  const allowed = await verifyPermission(directoryHandle, true);
  if (!allowed) {
    throw new Error("Folder permission was not granted.");
  }

  const data = await aicnGetAllData();
  const file = await directoryHandle.getFileHandle("ai-chat-notes-export.json", {
    create: true
  });
  const writable = await file.createWritable();
  await writable.write(JSON.stringify(data, null, 2));
  await writable.close();

  await aicnSetSettings({
    ...(await aicnGetSettings()),
    lastBackupAt: new Date().toISOString()
  });
}

document.getElementById("exportAll").addEventListener("click", async () => {
  setStatus("Preparing export...");
  const response = await chrome.runtime.sendMessage({ scope: "aicn", type: "export-all" });
  setStatus(response?.ok ? "Export started." : `Export failed: ${response?.error || "unknown error"}`);
});

document.getElementById("importFile").addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) {
    return;
  }

  try {
    const data = JSON.parse(await file.text());
    if (!data || typeof data !== "object" || !data.conversations) {
      throw new Error("This does not look like an AI Chat Notes export.");
    }
    await aicnSetAllData(data);
    await refreshStats();
    setStatus("Import complete.");
  } catch (error) {
    setStatus(`Import failed: ${error.message}`);
  } finally {
    event.target.value = "";
  }
});

document.getElementById("chooseFolder").addEventListener("click", async () => {
  if (!window.showDirectoryPicker) {
    setStatus("Folder backup is not available in this browser. Use Export JSON instead.");
    return;
  }

  try {
    directoryHandle = await window.showDirectoryPicker({ mode: "readwrite" });
    await verifyPermission(directoryHandle, true);
    await idbSet(HANDLE_KEY, directoryHandle);
    await refreshFolder();
    setStatus("Backup folder saved.");
  } catch (error) {
    setStatus(`Folder selection canceled or failed: ${error.message}`);
  }
});

document.getElementById("writeFolderBackup").addEventListener("click", async () => {
  try {
    await writeFolderBackup();
    await refreshStats();
    setStatus("Folder backup written.");
  } catch (error) {
    setStatus(`Folder backup failed: ${error.message}`);
  }
});

document.getElementById("autoFileBackup").addEventListener("change", async (event) => {
  await aicnSetSettings({
    ...(await aicnGetSettings()),
    autoFileBackup: event.target.checked
  });
  setStatus("Settings saved.");
});

document.querySelectorAll(".shortcutCapture").forEach((button) => {
  button.addEventListener("click", () => {
    shortcutCaptureAction = button.dataset.action;
    button.textContent = "Press shortcut...";
    button.classList.add("shortcutCaptureActive");
    button.focus();
    setShortcutWarning("");
  });
  button.addEventListener("keydown", captureShortcutKeydown, true);
});

document.querySelectorAll(".shortcutClear").forEach((button) => {
  button.addEventListener("click", async () => {
    const action = button.dataset.action;
    const settings = await aicnGetSettings();
    const shortcuts = {
      ...(settings.shortcuts || DEFAULT_SHORTCUTS),
      [action]: ""
    };
    await aicnSetSettings({ ...settings, shortcuts });
    renderShortcuts(shortcuts);
    setStatus("Shortcut cleared.");
  });
});

document.getElementById("resetShortcuts").addEventListener("click", async () => {
  const settings = await aicnGetSettings();
  const shortcuts = { ...DEFAULT_SHORTCUTS };
  await aicnSetSettings({ ...settings, shortcuts });
  renderShortcuts(shortcuts);
  setShortcutWarning("");
  setStatus("Shortcuts reset.");
});

window.addEventListener("keydown", captureShortcutKeydown, true);

async function captureShortcutKeydown(event) {
  if (!shortcutCaptureAction) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();

  if (event.key === "Escape") {
    shortcutCaptureAction = null;
    renderShortcuts((await aicnGetSettings()).shortcuts || DEFAULT_SHORTCUTS);
    return;
  }

  const shortcut = shortcutFromEvent(event);
  if (!shortcut) {
    return;
  }

  const settings = await aicnGetSettings();
  const shortcuts = {
    ...(settings.shortcuts || DEFAULT_SHORTCUTS),
    [shortcutCaptureAction]: shortcut
  };
  await aicnSetSettings({ ...settings, shortcuts });
  renderShortcuts(shortcuts);
  warnIfReserved(shortcut);
  setStatus("Shortcut saved.");
  shortcutCaptureAction = null;
}

function renderShortcuts(shortcuts) {
  const merged = { ...DEFAULT_SHORTCUTS, ...(shortcuts || {}) };
  setShortcutButton("highlight", merged.highlight);
  setShortcutButton("note", merged.note);
  setShortcutButton("fold", merged.fold);
  document.querySelectorAll(".shortcutCapture").forEach((button) => {
    button.classList.remove("shortcutCaptureActive");
  });
}

function setShortcutButton(action, shortcut) {
  const button = document.querySelector(`.shortcutCapture[data-action="${action}"]`);
  if (button) {
    button.textContent = shortcut || "Disabled";
    button.classList.toggle("shortcutDisabled", !shortcut);
  }
}

function shortcutFromEvent(event) {
  const key = normalizeShortcutKey(event.key);
  if (!key || ["Control", "Alt", "Shift", "Meta"].includes(key)) {
    return "";
  }

  const parts = [];
  if (event.ctrlKey) {
    parts.push("Ctrl");
  }
  if (event.altKey) {
    parts.push("Alt");
  }
  if (event.shiftKey) {
    parts.push("Shift");
  }
  if (event.metaKey) {
    parts.push("Meta");
  }
  parts.push(key);
  return parts.join("+");
}

function normalizeShortcutKey(key) {
  if (key === " ") {
    return "Space";
  }
  if (key.length === 1) {
    return key.toUpperCase();
  }
  return key;
}

function warnIfReserved(shortcut) {
  if (RESERVED_SHORTCUTS.has(shortcut)) {
    setShortcutWarning(`${shortcut} is commonly reserved by Chrome and may be overridden by the browser.`);
  } else {
    setShortcutWarning("");
  }
}

function setShortcutWarning(message) {
  document.getElementById("shortcutWarning").textContent = message;
}

refreshStats().catch((error) => setStatus(`Could not read storage: ${error.message}`));
refreshFolder().catch((error) => setStatus(`Could not read folder handle: ${error.message}`));
