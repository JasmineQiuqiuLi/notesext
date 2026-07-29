const AICN_STORAGE_KEY = "aicn:data:v1";
const AICN_SETTINGS_KEY = "aicn:settings:v1";

const AICN_DEFAULT_DATA = {
  version: 1,
  conversations: {}
};

const AICN_OLD_DEFAULT_SHORTCUTS = {
  highlight: "Alt+Shift+H",
  note: "Alt+Shift+N",
  fold: "Alt+Shift+F"
};

const AICN_DEFAULT_SETTINGS = {
  autoFileBackup: false,
  lastBackupAt: null,
  shortcuts: {
    highlight: "Ctrl+Shift+H",
    note: "Ctrl+Shift+Y",
    fold: "Ctrl+Shift+F"
  }
};

function aicnClone(value) {
  return JSON.parse(JSON.stringify(value));
}

async function aicnStorageGet(keys) {
  return chrome.storage.local.get(keys);
}

async function aicnStorageSet(items) {
  return chrome.storage.local.set(items);
}

async function aicnGetAllData() {
  const result = await aicnStorageGet(AICN_STORAGE_KEY);
  return result[AICN_STORAGE_KEY] || aicnClone(AICN_DEFAULT_DATA);
}

async function aicnSetAllData(data) {
  const next = {
    ...aicnClone(AICN_DEFAULT_DATA),
    ...data,
    version: 1
  };
  await aicnStorageSet({ [AICN_STORAGE_KEY]: next });
  return next;
}

function aicnConversationKey(provider, conversationId) {
  return `${provider}:${conversationId}`;
}

function aicnEnsureConversation(data, provider, conversationId, url) {
  const key = aicnConversationKey(provider, conversationId);
  const title = typeof document === "undefined" ? "" : document.title;
  if (!data.conversations[key]) {
    data.conversations[key] = {
      provider,
      conversationId,
      url,
      title,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: {},
      cheatsheets: []
    };
  }

  if (!Array.isArray(data.conversations[key].cheatsheets)) {
    data.conversations[key].cheatsheets = [];
  }
  data.conversations[key].url = url || data.conversations[key].url;
  data.conversations[key].title = title || data.conversations[key].title || "";
  data.conversations[key].updatedAt = new Date().toISOString();
  return data.conversations[key];
}

async function aicnGetConversation(provider, conversationId) {
  const data = await aicnGetAllData();
  return data.conversations[aicnConversationKey(provider, conversationId)] || null;
}

async function aicnUpdateConversation(provider, conversationId, url, updater) {
  const data = await aicnGetAllData();
  const conversation = aicnEnsureConversation(data, provider, conversationId, url);
  await updater(conversation);
  conversation.updatedAt = new Date().toISOString();
  await aicnSetAllData(data);
  return conversation;
}

async function aicnGetSettings() {
  const result = await aicnStorageGet(AICN_SETTINGS_KEY);
  const settings = {
    ...aicnClone(AICN_DEFAULT_SETTINGS),
    ...(result[AICN_SETTINGS_KEY] || {})
  };
  settings.shortcuts = {
    ...aicnClone(AICN_DEFAULT_SETTINGS.shortcuts),
    ...(result[AICN_SETTINGS_KEY]?.shortcuts || {})
  };
  if (aicnIsOldDefaultShortcuts(settings.shortcuts)) {
    settings.shortcuts = aicnClone(AICN_DEFAULT_SETTINGS.shortcuts);
  }
  return settings;
}

function aicnIsOldDefaultShortcuts(shortcuts) {
  return Object.keys(AICN_OLD_DEFAULT_SHORTCUTS).every(
    (key) => shortcuts?.[key] === AICN_OLD_DEFAULT_SHORTCUTS[key]
  );
}

async function aicnSetSettings(settings) {
  const next = {
    ...aicnClone(AICN_DEFAULT_SETTINGS),
    ...settings,
    shortcuts: {
      ...aicnClone(AICN_DEFAULT_SETTINGS.shortcuts),
      ...(settings.shortcuts || {})
    }
  };
  await aicnStorageSet({ [AICN_SETTINGS_KEY]: next });
  return next;
}

if (typeof self !== "undefined") {
  self.AICN_STORAGE_KEY = AICN_STORAGE_KEY;
  self.AICN_SETTINGS_KEY = AICN_SETTINGS_KEY;
  self.aicnGetAllData = aicnGetAllData;
  self.aicnSetAllData = aicnSetAllData;
  self.aicnGetConversation = aicnGetConversation;
  self.aicnUpdateConversation = aicnUpdateConversation;
  self.aicnGetSettings = aicnGetSettings;
  self.aicnSetSettings = aicnSetSettings;
}
