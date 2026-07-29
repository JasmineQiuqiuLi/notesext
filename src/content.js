(() => {
  const PROVIDER = "chatgpt";
  const DECORATED = "aicnDecorated";
  const MESSAGE_SELECTOR = [
    "[data-message-author-role]",
    "[data-testid^='conversation-turn-']"
  ].join(",");
  const TEXT_EXCLUDE_SELECTOR = ".aicn-toolbar,.aicn-note-list,.aicn-mark,.aicn-note-mark,.aicn-selection-menu,.aicn-note-editor,.aicn-inline-note";
  const EXTENSION_UI_SELECTOR = ".aicn-toolbar,.aicn-note-list,.aicn-selection-menu,.aicn-note-editor,.aicn-inline-note,.aicn-collapse-preview";

  let currentConversationId = null;
  let currentConversation = null;
  let decorateTimer = null;
  let selectionMenu = null;
  let noteEditor = null;
  let cheatsheetPanel = null;
  let activeSelectionTarget = null;
  let activeMessageTarget = null;
  let shortcutSettings = null;
  let currentCheatsheet = null;
  let currentCheatsheetTemplate = "blue-table";

  function getConversationId() {
    const match = location.pathname.match(/\/c\/([^/?#]+)/);
    return match?.[1] || null;
  }

  function normalizeText(text) {
    return (text || "").replace(/\s+/g, " ").trim();
  }

  function hashText(text) {
    let hash = 5381;
    for (let index = 0; index < text.length; index += 1) {
      hash = ((hash << 5) + hash) ^ text.charCodeAt(index);
    }
    return (hash >>> 0).toString(36);
  }

  function getRole(element) {
    return element.getAttribute("data-message-author-role") || "message";
  }

  function getMessageId(element, index) {
    const existing =
      element.getAttribute("data-message-id") ||
      element.querySelector("[data-message-id]")?.getAttribute("data-message-id") ||
      element.getAttribute("data-testid");

    if (existing) {
      return existing;
    }

    const text = normalizeText(element.innerText).slice(0, 220);
    return `${getRole(element)}-${index}-${hashText(text)}`;
  }

  function getMessages() {
    const elements = Array.from(document.querySelectorAll(MESSAGE_SELECTOR));
    const unique = [];
    const seen = new Set();

    for (const element of elements) {
      const roleChild = element.matches("[data-message-author-role]")
        ? element
        : element.querySelector("[data-message-author-role]");
      const message = roleChild || element;
      if (!seen.has(message)) {
        seen.add(message);
        unique.push(message);
      }
    }

    return unique.filter((message) => {
      if (message.querySelector("[data-message-author-role]")) {
        return false;
      }
      return normalizeText(message.innerText).length > 0;
    });
  }

  function getAssistantMessages() {
    return getMessages().filter((message) => getRole(message) === "assistant");
  }

  async function loadConversation() {
    currentConversationId = getConversationId();
    if (!currentConversationId) {
      currentConversation = null;
      return null;
    }

    currentConversation = await aicnGetConversation(PROVIDER, currentConversationId);
    return currentConversation;
  }

  async function mutateMessageRecord(messageId, updater) {
    if (!currentConversationId) {
      return null;
    }

    currentConversation = await aicnUpdateConversation(
      PROVIDER,
      currentConversationId,
      location.href,
      async (conversation) => {
        if (!conversation.messages[messageId]) {
          conversation.messages[messageId] = {
            notes: [],
            highlights: [],
            collapsed: false,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };
        }
        await updater(conversation.messages[messageId]);
        conversation.messages[messageId].updatedAt = new Date().toISOString();
      }
    );

    return currentConversation.messages[messageId];
  }

  function selectedTextInside(element) {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      return "";
    }

    const range = selection.getRangeAt(0);
    if (!element.contains(range.commonAncestorContainer)) {
      return "";
    }

    return normalizeText(selection.toString());
  }

  function getTextNodes(root) {
    const nodes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !normalizeText(node.nodeValue)) {
          return NodeFilter.FILTER_REJECT;
        }
        if (node.parentElement?.closest(TEXT_EXCLUDE_SELECTOR)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });

    while (walker.nextNode()) {
      nodes.push(walker.currentNode);
    }
    return nodes;
  }

  function findTextSegments(root, needle) {
    const target = normalizeText(needle).toLowerCase();
    if (!target) {
      return [];
    }

    const nodes = getTextNodes(root);
    let compact = "";
    const map = [];
    let previousBlock = null;

    for (const node of nodes) {
      const currentBlock = getTextBlock(node);
      if (previousBlock && currentBlock && previousBlock !== currentBlock && !compact.endsWith(" ")) {
        compact += " ";
        map.push(null);
      }
      previousBlock = currentBlock || previousBlock;

      const value = node.nodeValue || "";
      for (let index = 0; index < value.length; index += 1) {
        const char = value[index];
        if (/\s/.test(char)) {
          if (compact.endsWith(" ")) {
            continue;
          }
          compact += " ";
        } else {
          compact += char.toLowerCase();
        }
        map.push({ node, offset: index });
      }
    }

    const startIndex = compact.indexOf(target);
    if (startIndex < 0) {
      return [];
    }

    const endIndex = startIndex + target.length - 1;
    const segments = [];
    let current = null;

    for (let index = startIndex; index <= endIndex; index += 1) {
      const point = map[index];
      if (!point) {
        continue;
      }

      if (!current || current.node !== point.node) {
        current = {
          node: point.node,
          startOffset: point.offset,
          endOffset: point.offset + 1
        };
        segments.push(current);
      } else {
        current.endOffset = point.offset + 1;
      }
    }

    return segments.filter((segment) => segment.endOffset > segment.startOffset);
  }

  function getTextBlock(node) {
    return node.parentElement?.closest(
      "p,li,blockquote,pre,code,h1,h2,h3,h4,h5,h6,td,th,div"
    );
  }

  function createInlineNoteBadge(highlight) {
    const note = document.createElement("span");
    note.className = "aicn-inline-note";
    note.textContent = "Note";
    note.title = highlight.note;
    note.setAttribute("aria-label", `Highlight note: ${highlight.note}`);
    return note;
  }

  function wrapTextSegment(segment, highlight, showBadge) {
    const isNote = highlight.kind === "note" || Boolean(highlight.note);
    const { node } = segment;
    if (!node.parentNode || !node.nodeValue) {
      return false;
    }

    const startOffset = Math.max(0, Math.min(segment.startOffset, node.nodeValue.length));
    const endOffset = Math.max(startOffset, Math.min(segment.endOffset, node.nodeValue.length));
    if (endOffset <= startOffset) {
      return false;
    }

    const after = node.splitText(endOffset);
    const selected = node.splitText(startOffset);
    const wrapper = document.createElement(isNote ? "span" : "mark");
    wrapper.className = isNote ? "aicn-note-mark" : "aicn-mark";
    wrapper.title = isNote ? `Note: ${highlight.note}` : "Saved highlight";
    wrapper.append(selected);

    if (isNote && showBadge) {
      wrapper.append(createInlineNoteBadge(highlight));
    }

    after.parentNode.insertBefore(wrapper, after);
    return true;
  }

  function applyHighlight(element, highlight) {
    const segments = findTextSegments(element, highlight.text);
    if (segments.length === 0) {
      return false;
    }

    let didRender = false;
    segments
      .map((segment, index) => ({
        ...segment,
        showBadge: index === segments.length - 1
      }))
      .reverse()
      .forEach((segment) => {
        didRender = wrapTextSegment(segment, highlight, segment.showBadge) || didRender;
      });
    return didRender;
  }

  function renderNotes(element, record) {
    element.querySelector(":scope > .aicn-note-list")?.remove();
    const notes = (record?.notes || []).filter((note) => !note.highlightText);
    if (notes.length === 0) {
      return;
    }

    const list = document.createElement("div");
    list.className = "aicn-note-list";

    for (const note of notes) {
      const item = document.createElement("div");
      item.className = "aicn-note";
      item.textContent = note.text;
      list.append(item);
    }

    element.append(list);
  }

  function getMessagePreviewText(element) {
    const clone = element.cloneNode(true);
    clone.querySelectorAll(EXTENSION_UI_SELECTOR).forEach((node) => node.remove());
    return normalizeText(clone.textContent).slice(0, 280);
  }

  function renderCollapsePreview(element, collapsed) {
    element.querySelector(":scope > .aicn-collapse-preview")?.remove();
    if (!collapsed) {
      return;
    }

    const preview = document.createElement("div");
    preview.className = "aicn-collapse-preview";
    preview.textContent = getMessagePreviewText(element) || "Collapsed message";
    element.prepend(preview);
  }

  function renderState(element, record) {
    const cleanText = getMessagePreviewText(element);
    const stateSignature = hashText(
      JSON.stringify(record || {}) + cleanText.slice(0, 500)
    );
    if (element.dataset.aicnStateHash === stateSignature) {
      return;
    }
    element.dataset.aicnStateHash = stateSignature;

    element.classList.toggle("aicn-collapsed", Boolean(record?.collapsed));
    element.querySelector(":scope > .aicn-collapse-preview")?.remove();
    element.querySelectorAll(".aicn-mark,.aicn-note-mark").forEach((mark) => {
      mark.querySelectorAll(".aicn-inline-note").forEach((note) => note.remove());
      mark.replaceWith(document.createTextNode(mark.textContent || ""));
    });
    element.normalize();

    for (const highlight of record?.highlights || []) {
      applyHighlight(element, highlight);
    }

    renderNotes(element, record);
    renderCollapsePreview(element, Boolean(record?.collapsed));
  }

  async function addNote(element, messageId) {
    const text = prompt("Add a note for this message");
    if (!text?.trim()) {
      return;
    }

    const record = await mutateMessageRecord(messageId, (message) => {
      message.notes.push({
        id: crypto.randomUUID(),
        text: text.trim(),
        createdAt: new Date().toISOString()
      });
    });
    renderState(element, record);
  }

  async function addHighlight(element, messageId) {
    const text = selectedTextInside(element);
    if (!text) {
      alert("Select text inside this message first, then click Highlight.");
      return;
    }

    const record = await mutateMessageRecord(messageId, (message) => {
      message.highlights.push({
        id: crypto.randomUUID(),
        kind: "highlight",
        text,
        note: "",
        createdAt: new Date().toISOString()
      });
    });

    window.getSelection()?.removeAllRanges();
    renderState(element, record);
  }

  async function addSelectionNote(element, messageId) {
    const text = selectedTextInside(element);
    if (!text) {
      return addNote(element, messageId);
    }

    return openSelectionNoteEditor(element, messageId, text);
  }

  async function saveSelectionNote(element, messageId, selectedText, noteText) {
    const record = await mutateMessageRecord(messageId, (message) => {
      message.highlights.push({
        id: crypto.randomUUID(),
        kind: "note",
        text: selectedText,
        note: noteText.trim(),
        createdAt: new Date().toISOString()
      });
    });

    window.getSelection()?.removeAllRanges();
    renderState(element, record);
    return record;
  }

  function ensureNoteEditor() {
    if (noteEditor) {
      return noteEditor;
    }

    noteEditor = document.createElement("form");
    noteEditor.className = "aicn-note-editor";
    noteEditor.innerHTML = `
      <textarea class="aicn-note-editor-input" rows="3" placeholder="Add note"></textarea>
      <div class="aicn-note-editor-actions">
        <button class="aicn-note-editor-save" type="submit">Save</button>
        <button class="aicn-note-editor-cancel" type="button">Cancel</button>
      </div>
    `;
    noteEditor.querySelector(".aicn-note-editor-cancel").addEventListener("click", () => {
      hideNoteEditor();
    });
    noteEditor.addEventListener("submit", async (event) => {
      event.preventDefault();
      const target = noteEditor._aicnTarget;
      const input = noteEditor.querySelector(".aicn-note-editor-input");
      if (!target || !input.value.trim()) {
        hideNoteEditor();
        return;
      }
      await saveSelectionNote(target.element, target.messageId, target.selectedText, input.value);
      hideNoteEditor();
    });
    noteEditor.querySelector(".aicn-note-editor-input").addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        hideNoteEditor();
      }
      if (event.key === "Enter" && event.ctrlKey) {
        event.preventDefault();
        noteEditor.requestSubmit();
      }
    });
    document.documentElement.append(noteEditor);
    return noteEditor;
  }

  function hideNoteEditor() {
    if (noteEditor) {
      noteEditor.classList.remove("aicn-note-editor-visible");
      noteEditor._aicnTarget = null;
    }
  }

  function openSelectionNoteEditor(element, messageId, selectedText = selectedTextInside(element)) {
    if (!selectedText) {
      return addNote(element, messageId);
    }

    const selection = window.getSelection();
    const rangeRect = selection && selection.rangeCount > 0
      ? selection.getRangeAt(0).getBoundingClientRect()
      : activeSelectionTarget?.selectionRect;
    const editor = ensureNoteEditor();
    const input = editor.querySelector(".aicn-note-editor-input");
    editor._aicnTarget = {
      element,
      messageId,
      selectedText
    };
    input.value = "";
    positionFloatingPanel(editor, rangeRect || element.getBoundingClientRect(), {
      width: 260,
      height: 124,
      preferHorizontal: true
    });
    editor.classList.add("aicn-note-editor-visible");
    hideSelectionMenu({ keepTarget: true });
    window.setTimeout(() => input.focus(), 0);
    return null;
  }

  async function toggleCollapse(element, messageId) {
    const record = await mutateMessageRecord(messageId, (message) => {
      message.collapsed = !message.collapsed;
    });
    renderState(element, record);
  }

  function createButton(label, title, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "aicn-btn";
    button.textContent = label;
    button.title = title;
    button.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
      button.blur();
    });
    return button;
  }

  function ensureSelectionMenu() {
    if (selectionMenu) {
      return selectionMenu;
    }

    selectionMenu = document.createElement("div");
    selectionMenu.className = "aicn-selection-menu";
    selectionMenu.append(
      createButton("H", "Save highlight for selected text", () => {
        if (activeSelectionTarget) {
          addHighlight(activeSelectionTarget.element, activeSelectionTarget.messageId);
        }
        hideSelectionMenu();
      }),
      createButton("N", "Add note to selected text", () => {
        if (activeSelectionTarget) {
          addSelectionNote(activeSelectionTarget.element, activeSelectionTarget.messageId);
        }
        hideSelectionMenu();
      })
    );
    document.documentElement.append(selectionMenu);
    return selectionMenu;
  }

  function hideSelectionMenu(options = {}) {
    if (selectionMenu) {
      selectionMenu.classList.remove("aicn-selection-menu-visible");
      selectionMenu.classList.remove("aicn-selection-menu-measuring");
    }
    if (!options.keepTarget) {
      activeSelectionTarget = null;
    }
  }

  function showSelectionMenu(element, messageId) {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      hideSelectionMenu();
      return;
    }

    const range = selection.getRangeAt(0);
    if (!element.contains(range.commonAncestorContainer)) {
      hideSelectionMenu();
      return;
    }

    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) {
      hideSelectionMenu();
      return;
    }

    const menu = ensureSelectionMenu();
    activeSelectionTarget = {
      element,
      messageId,
      selectionRect: rect,
      selectedText: normalizeText(selection.toString())
    };
    menu.classList.remove("aicn-selection-menu-visible");
    menu.classList.add("aicn-selection-menu-measuring");
    const revealIndex = 2;
    [80, 180, 300].forEach((delay, index) => {
      window.setTimeout(() => {
        if (selectionMenu && activeSelectionTarget?.messageId === messageId) {
          positionSelectionMenu(selectionMenu, rect, { reveal: index === revealIndex });
        }
      }, delay);
    });
  }

  function rectsOverlap(a, b, margin = 8) {
    return !(
      a.right + margin < b.left ||
      a.left - margin > b.right ||
      a.bottom + margin < b.top ||
      a.top - margin > b.bottom
    );
  }

  function getChatGptPopoverRects() {
    const nodes = [
      ...document.querySelectorAll(
        "[role='menu'],[role='dialog'],[data-radix-popper-content-wrapper],[data-testid*='selection']"
      ),
      ...getChatGptPopoverTextNodes()
    ];
    const uniqueNodes = Array.from(new Set(nodes));

    return uniqueNodes
      .filter((node) => !node.closest(".aicn-selection-menu"))
      .map((node) => getVisiblePopoverRect(node))
      .filter(Boolean);
  }

  function getChatGptPopoverTextNodes() {
    return Array.from(document.body.querySelectorAll("div,button,span"))
      .filter((node) => {
        const text = normalizeText(node.textContent);
        return text === "Ask ChatGPT" || text === "Start writing" || (text.includes("Ask ChatGPT") && text.includes("Start writing"));
      })
      .map((node) => getCompactPopoverRoot(node));
  }

  function getCompactPopoverRoot(node) {
    let current = node;
    let best = node;
    while (current?.parentElement && current.parentElement !== document.body) {
      const rect = current.parentElement.getBoundingClientRect();
      const text = normalizeText(current.parentElement.textContent);
      if (
        rect.width > 60 &&
        rect.width < 420 &&
        rect.height > 28 &&
        rect.height < 120 &&
        text.includes("Ask ChatGPT") &&
        (text.includes("Start writing") || best === node)
      ) {
        best = current.parentElement;
      }
      current = current.parentElement;
    }
    return best;
  }

  function getVisiblePopoverRect(node) {
    const rect = node.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return null;
    }
    if (rect.width > 480 || rect.height > 180) {
      return null;
    }
    return rect;
  }

  function clampMenuCandidate(candidate, width, height) {
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    return {
      left: Math.min(Math.max(8, candidate.left), viewportWidth - width - 8),
      top: Math.min(Math.max(8, candidate.top), viewportHeight - height - 8)
    };
  }

  function rectFromCandidate(candidate, width, height) {
    return {
      left: candidate.left,
      top: candidate.top,
      right: candidate.left + width,
      bottom: candidate.top + height
    };
  }

  function chooseNonOverlappingCandidate(candidates, width, height, blockers) {
    const clamped = candidates.map((candidate) => clampMenuCandidate(candidate, width, height));
    return (
      clamped.find((candidate) => {
        const candidateRect = rectFromCandidate(candidate, width, height);
        return !blockers.some((blocker) => rectsOverlap(candidateRect, blocker));
      }) ||
      clamped.find((candidate) => {
        const candidateRect = rectFromCandidate(candidate, width, height);
        return !rectsOverlap(candidateRect, blockers[0]);
      }) ||
      clamped[0]
    );
  }

  function positionFloatingPanel(panel, anchorRect, options = {}) {
    const width = options.width || panel.getBoundingClientRect().width || 220;
    const height = options.height || panel.getBoundingClientRect().height || 90;
    const gap = options.gap || 12;
    const candidates = [
      {
        left: anchorRect.right + gap,
        top: anchorRect.top + anchorRect.height / 2 - height / 2
      },
      {
        left: anchorRect.left - width - gap,
        top: anchorRect.top + anchorRect.height / 2 - height / 2
      }
    ];
    const selected = chooseNonOverlappingCandidate(candidates, width, height, [anchorRect]);
    panel.style.left = `${selected.left}px`;
    panel.style.top = `${selected.top}px`;
  }

  function getClosestChatGptPopover(selectionRect, popoverRects) {
    const nearbyRects = popoverRects.filter((rect) => {
      const verticalDistance = Math.min(
        Math.abs(rect.bottom - selectionRect.top),
        Math.abs(rect.top - selectionRect.bottom)
      );
      const horizontallyNear = rect.right >= selectionRect.left - 180 && rect.left <= selectionRect.right + 180;
      return verticalDistance < 120 && horizontallyNear;
    });
    const selectionCenterX = selectionRect.left + selectionRect.width / 2;
    const selectionCenterY = selectionRect.top + selectionRect.height / 2;
    return nearbyRects
      .map((rect) => {
        const rectCenterX = rect.left + rect.width / 2;
        const rectCenterY = rect.top + rect.height / 2;
        return {
          rect,
          distance: Math.hypot(rectCenterX - selectionCenterX, rectCenterY - selectionCenterY)
        };
      })
      .sort((a, b) => a.distance - b.distance)[0]?.rect;
  }

  function positionSelectionMenu(menu, selectionRect, options = {}) {
    const wasVisible = menu.classList.contains("aicn-selection-menu-visible");
    if (menu.parentElement) {
      document.documentElement.append(menu);
    }
    menu.classList.add("aicn-selection-menu-measuring");
    menu.classList.add("aicn-selection-menu-visible");
    const menuRect = menu.getBoundingClientRect();
    const width = menuRect.width || 82;
    const height = menuRect.height || 36;
    const gap = 12;
    const popoverRects = getChatGptPopoverRects();
    const chatGptPopover = getClosestChatGptPopover(selectionRect, popoverRects);
    const blockers = [selectionRect, ...popoverRects];

    const fallbackCandidates = [
      {
        left: selectionRect.right + gap,
        top: selectionRect.top + selectionRect.height / 2 - height / 2
      },
      {
        left: selectionRect.left - width - gap,
        top: selectionRect.top + selectionRect.height / 2 - height / 2
      }
    ];

    const candidates = chatGptPopover
      ? [
          {
            left: chatGptPopover.right + gap,
            top: chatGptPopover.top + chatGptPopover.height / 2 - height / 2
          },
          {
            left: chatGptPopover.left - width - gap,
            top: chatGptPopover.top + chatGptPopover.height / 2 - height / 2
          }
        ]
      : fallbackCandidates;

    const selected = chooseNonOverlappingCandidate(candidates, width, height, blockers);

    menu.style.left = `${selected.left}px`;
    menu.style.top = `${selected.top}px`;
    menu.classList.remove("aicn-selection-menu-measuring");
    if (options.reveal || wasVisible) {
      menu.classList.add("aicn-selection-menu-visible");
    } else {
      menu.classList.remove("aicn-selection-menu-visible");
    }
  }

  function ensureCheatsheetPanel() {
    if (cheatsheetPanel) {
      return cheatsheetPanel;
    }

    cheatsheetPanel = document.createElement("div");
    cheatsheetPanel.className = "aicn-cheatsheet-shell";
    cheatsheetPanel.innerHTML = `
      <button class="aicn-cheatsheet-launch" type="button">Export CheatSheet</button>
      <div class="aicn-cheatsheet-backdrop" hidden>
        <section class="aicn-cheatsheet-panel" role="dialog" aria-modal="true" aria-label="Export CheatSheet">
          <header class="aicn-cheatsheet-panel-head">
            <div>
              <h2>Export CheatSheet</h2>
              <p>Generate JSON with ChatGPT, then render it as a designed PDF-ready sheet.</p>
            </div>
            <button class="aicn-cheatsheet-close" type="button" aria-label="Close">x</button>
          </header>
          <div class="aicn-cheatsheet-controls">
            <label>
              <span>Mode</span>
              <select class="aicn-cheatsheet-mode">
                <option value="current">Current Chat</option>
                <option value="topic">New Topic</option>
              </select>
            </label>
            <label>
              <span>Topic</span>
              <input class="aicn-cheatsheet-topic" type="text" placeholder="SQL, Wireshark filters, Core Java...">
            </label>
            <label>
              <span>Requirements</span>
              <textarea class="aicn-cheatsheet-requirements" rows="3" placeholder="Audience, focus areas, style, must-cover items..."></textarea>
            </label>
            <label>
              <span>Template</span>
              <select class="aicn-cheatsheet-template">
                <option value="blue-table">Blue Table</option>
                <option value="dark-poster">Dark Poster</option>
                <option value="code-grid">Code Grid</option>
              </select>
            </label>
            <div class="aicn-cheatsheet-actions">
              <button class="aicn-cheatsheet-insert" type="button">Insert Prompt</button>
              <button class="aicn-cheatsheet-capture" type="button">Capture Latest JSON</button>
              <button class="aicn-cheatsheet-print" type="button" disabled>Print / Save PDF</button>
            </div>
            <p class="aicn-cheatsheet-status"></p>
          </div>
          <div class="aicn-cheatsheet-preview-wrap">
            <div class="aicn-cheatsheet-empty">Capture JSON to preview the designed cheatsheet here.</div>
            <div class="aicn-cheatsheet-preview"></div>
          </div>
        </section>
      </div>
    `;

    const launch = cheatsheetPanel.querySelector(".aicn-cheatsheet-launch");
    const backdrop = cheatsheetPanel.querySelector(".aicn-cheatsheet-backdrop");
    const close = cheatsheetPanel.querySelector(".aicn-cheatsheet-close");
    const insert = cheatsheetPanel.querySelector(".aicn-cheatsheet-insert");
    const capture = cheatsheetPanel.querySelector(".aicn-cheatsheet-capture");
    const print = cheatsheetPanel.querySelector(".aicn-cheatsheet-print");
    const template = cheatsheetPanel.querySelector(".aicn-cheatsheet-template");

    launch.addEventListener("click", () => {
      backdrop.hidden = false;
    });
    close.addEventListener("click", () => {
      backdrop.hidden = true;
    });
    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop) {
        backdrop.hidden = true;
      }
    });
    insert.addEventListener("click", () => {
      const prompt = buildCheatsheetPrompt();
      if (!insertChatPrompt(prompt)) {
        setCheatsheetStatus("Could not find the ChatGPT input box. Paste the prompt manually.", true);
        return;
      }
      setCheatsheetStatus("Prompt inserted. Review it, send it in ChatGPT, then capture the latest JSON.");
    });
    capture.addEventListener("click", async () => {
      try {
        const sheet = await captureLatestCheatsheetJson();
        currentCheatsheet = sheet;
        currentCheatsheetTemplate = template.value;
        await saveCheatsheet(sheet);
        renderCheatsheetPreview(sheet, currentCheatsheetTemplate);
        print.disabled = false;
        setCheatsheetStatus("CheatSheet captured and saved locally.");
      } catch (error) {
        setCheatsheetStatus(error.message, true);
      }
    });
    template.addEventListener("change", () => {
      currentCheatsheetTemplate = template.value;
      if (currentCheatsheet) {
        renderCheatsheetPreview(currentCheatsheet, currentCheatsheetTemplate);
      }
    });
    print.addEventListener("click", () => {
      if (currentCheatsheet) {
        printCheatsheet(currentCheatsheet, currentCheatsheetTemplate);
      }
    });

    document.documentElement.append(cheatsheetPanel);
    updateCheatsheetVisibility();
    return cheatsheetPanel;
  }

  function updateCheatsheetVisibility() {
    const launch = cheatsheetPanel?.querySelector(".aicn-cheatsheet-launch");
    if (launch) {
      launch.hidden = !getConversationId();
    }
  }

  function setCheatsheetStatus(message, isError = false) {
    const status = cheatsheetPanel?.querySelector(".aicn-cheatsheet-status");
    if (!status) {
      return;
    }
    status.textContent = message;
    status.classList.toggle("aicn-cheatsheet-status-error", isError);
  }

  function buildCheatsheetPrompt() {
    const mode = cheatsheetPanel.querySelector(".aicn-cheatsheet-mode").value;
    const topic = cheatsheetPanel.querySelector(".aicn-cheatsheet-topic").value.trim();
    const requirements = cheatsheetPanel.querySelector(".aicn-cheatsheet-requirements").value.trim();
    const template = cheatsheetPanel.querySelector(".aicn-cheatsheet-template").value;
    const sourceInstruction =
      mode === "current"
        ? "Use the current conversation as the source material. Infer the best title if no topic is provided."
        : "Use the requested topic and requirements below as the source material. Do not rely on earlier conversation unless it is relevant.";

    return `Create a polished technical cheatsheet as JSON only.

${sourceInstruction}

Topic: ${topic || "Infer from context"}
Requirements: ${requirements || "Create a concise, high-density reference sheet for practical use."}
Preferred visual template: ${template}

Return only valid JSON. Do not include markdown fences, prose, or comments.
Use LaTeX delimiters for formulas when helpful: inline math as $...$ or \\(...\\), display math as $$...$$ or \\[...\\].
Because the output is JSON, escape every LaTeX backslash as a double backslash.
Example: write "$\\\\frac{1}{n}\\\\sum x_i$", not "$\\frac{1}{n}\\sum x_i$".

Schema:
{
  "title": "Short CheatSheet title",
  "subtitle": "One-line practical subtitle",
  "summary": "Brief overview, 1-2 sentences",
  "theme": "technical | dark | table | code-heavy",
  "sections": [
    {
      "title": "Section title",
      "layout": "list | table | code",
      "items": [
        {
          "name": "Term or command",
          "description": "Brief explanation",
          "syntax": "Optional syntax, command, or LaTeX formula",
          "example": "Optional example or worked formula",
          "notes": ["Short note", "Pitfall, tip, or formula"],
          "tags": ["optional", "labels"]
        }
      ]
    }
  ]
}`;
  }

  function insertChatPrompt(prompt) {
    const input =
      document.querySelector("#prompt-textarea") ||
      document.querySelector("textarea[data-id='root']") ||
      document.querySelector("textarea") ||
      document.querySelector("[contenteditable='true']");

    if (!input) {
      return false;
    }

    input.focus();
    if (input.tagName === "TEXTAREA" || input.tagName === "INPUT") {
      input.value = prompt;
    } else {
      input.textContent = prompt;
    }
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: prompt }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  async function captureLatestCheatsheetJson() {
    const assistants = getAssistantMessages();
    let lastSchemaError = null;
    let foundJson = false;
    for (let index = assistants.length - 1; index >= 0; index -= 1) {
      await expandMessageContent(assistants[index]);
      const text = getCleanMessageText(assistants[index]);
      const parsedCandidates = parseCheatsheetJsonCandidates(text);
      foundJson = foundJson || parsedCandidates.length > 0;
      for (const parsed of parsedCandidates) {
        try {
          return normalizeCheatsheet(parsed);
        } catch (error) {
          lastSchemaError = error;
        }
      }
    }
    if (foundJson) {
      throw new Error(
        "Found JSON, but none matched the cheatsheet schema. The response may be truncated; click Show more or ask ChatGPT to return complete JSON."
      );
    }
    if (lastSchemaError) {
      throw lastSchemaError;
    }
    throw new Error("Could not find valid cheatsheet JSON in the latest assistant replies.");
  }

  async function expandMessageContent(message) {
    const buttons = Array.from(message.querySelectorAll("button")).filter((button) => {
      if (button.closest(EXTENSION_UI_SELECTOR)) {
        return false;
      }
      const label = (button.innerText || button.textContent || "").trim().toLowerCase();
      return label === "show more" || label.includes("show more");
    });
    if (buttons.length === 0) {
      return;
    }
    buttons.forEach((button) => button.click());
    await wait(250);
  }

  function wait(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  function parseCheatsheetJsonCandidates(text) {
    const candidates = [];
    const fences = Array.from(text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)).map((match) => match[1]);
    candidates.push(...fences, ...extractBalancedJsonCandidates(text));
    const parsedCandidates = [];
    const seen = new Set();
    for (const candidate of candidates) {
      const trimmed = candidate.trim();
      if (!trimmed || seen.has(trimmed)) {
        continue;
      }
      seen.add(trimmed);
      const parsed = parseJsonWithLatexRepair(trimmed);
      if (parsed) {
        parsedCandidates.push(parsed);
      }
    }
    return parsedCandidates;
  }

  function parseJsonWithLatexRepair(text) {
    try {
      return JSON.parse(text);
    } catch {
      try {
        return JSON.parse(escapeLatexBackslashesInJson(text));
      } catch {
        return null;
      }
    }
  }

  function escapeLatexBackslashesInJson(text) {
    return text.replace(/\\([A-Za-z])/g, "\\\\$1");
  }

  function getCleanMessageText(message) {
    const clone = message.cloneNode(true);
    clone.querySelectorAll(EXTENSION_UI_SELECTOR).forEach((node) => node.remove());
    return clone.innerText || clone.textContent || "";
  }

  function extractBalancedJsonCandidates(text) {
    const candidates = [];
    for (let start = 0; start < text.length; start += 1) {
      if (text[start] !== "{") {
        continue;
      }
      const candidate = readBalancedJsonCandidate(text, start);
      if (candidate) {
        candidates.push(candidate);
      }
    }
    return candidates.sort((a, b) => b.length - a.length);
  }

  function readBalancedJsonCandidate(text, start) {
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let index = start; index < text.length; index += 1) {
      const char = text[index];

      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === "\\") {
        escaped = true;
        continue;
      }
      if (char === "\"") {
        inString = !inString;
        continue;
      }
      if (inString) {
        continue;
      }
      if (char === "{") {
        depth += 1;
      }
      if (char === "}") {
        depth -= 1;
        if (depth === 0) {
          return text.slice(start, index + 1);
        }
      }
    }
    return "";
  }

  function normalizeCheatsheet(sheet) {
    if (!sheet || typeof sheet !== "object") {
      throw new Error("CheatSheet JSON must be an object.");
    }
    const sections = Array.isArray(sheet.sections) ? sheet.sections : [];
    if (sections.length === 0) {
      throw new Error("CheatSheet JSON must include at least one section.");
    }
    return {
      id: crypto.randomUUID(),
      title: String(sheet.title || "CheatSheet"),
      subtitle: String(sheet.subtitle || ""),
      summary: String(sheet.summary || ""),
      theme: String(sheet.theme || "technical"),
      createdAt: new Date().toISOString(),
      sections: sections.map((section) => ({
        title: String(section.title || "Section"),
        layout: String(section.layout || "list"),
        items: Array.isArray(section.items)
          ? section.items.map((item) => ({
              name: String(item.name || ""),
              description: String(item.description || ""),
              syntax: String(item.syntax || ""),
              example: String(item.example || ""),
              notes: Array.isArray(item.notes) ? item.notes.map(String) : [],
              tags: Array.isArray(item.tags) ? item.tags.map(String) : []
            }))
          : []
      }))
    };
  }

  async function saveCheatsheet(sheet) {
    if (!currentConversationId) {
      return;
    }
    await aicnUpdateConversation(PROVIDER, currentConversationId, location.href, (conversation) => {
      conversation.cheatsheets = Array.isArray(conversation.cheatsheets) ? conversation.cheatsheets : [];
      conversation.cheatsheets.unshift(sheet);
      conversation.cheatsheets = conversation.cheatsheets.slice(0, 20);
    });
  }

  function renderCheatsheetPreview(sheet, template) {
    const empty = cheatsheetPanel.querySelector(".aicn-cheatsheet-empty");
    const preview = cheatsheetPanel.querySelector(".aicn-cheatsheet-preview");
    empty.hidden = true;
    preview.innerHTML = buildCheatsheetHtml(sheet, template);
  }

  function buildCheatsheetHtml(sheet, template) {
    return `
      <article class="aicn-sheet aicn-sheet-${escapeAttr(template)}">
        <header class="aicn-sheet-hero">
          <div class="aicn-sheet-brand">AI Chat Notes</div>
          <h1>${renderRichText(sheet.title)}</h1>
          ${sheet.subtitle ? `<p class="aicn-sheet-subtitle">${renderRichText(sheet.subtitle)}</p>` : ""}
          ${sheet.summary ? `<p class="aicn-sheet-summary">${renderRichText(sheet.summary)}</p>` : ""}
        </header>
        <div class="aicn-sheet-grid">
          ${sheet.sections.map((section) => buildCheatsheetSection(section, template)).join("")}
        </div>
      </article>
    `;
  }

  function buildCheatsheetSection(section, template) {
    return `
      <section class="aicn-sheet-section">
        <h2>${renderRichText(section.title)}</h2>
        <div class="aicn-sheet-items">
          ${section.items.map((item) => buildCheatsheetItem(item, template)).join("")}
        </div>
      </section>
    `;
  }

  function buildCheatsheetItem(item, template) {
    const notes = item.notes.length
      ? `<ul>${item.notes.map((note) => `<li>${renderRichText(note)}</li>`).join("")}</ul>`
      : "";
    const tags = item.tags.length
      ? `<div class="aicn-sheet-tags">${item.tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}</div>`
      : "";
    const syntax = renderCheatsheetBlock(item.syntax);
    const example = renderCheatsheetBlock(item.example);
    return `
      <div class="aicn-sheet-item">
        <h3>${renderRichText(item.name || "Item")}</h3>
        ${item.description ? `<p>${renderRichText(item.description)}</p>` : ""}
        ${syntax}
        ${example}
        ${notes}
        ${template !== "blue-table" ? tags : ""}
      </div>
    `;
  }

  function renderCheatsheetBlock(value) {
    if (!value) {
      return "";
    }
    return containsLatex(value)
      ? `<div class="aicn-math-block-wrap">${renderRichText(value)}</div>`
      : `<pre><code>${escapeHtml(value)}</code></pre>`;
  }

  function printCheatsheet(sheet, template) {
    const frame = document.createElement("iframe");
    frame.className = "aicn-print-frame";
    frame.setAttribute("aria-hidden", "true");
    document.body.append(frame);
    const doc = frame.contentDocument;
    doc.open();
    doc.write(`
      <!doctype html>
      <html>
        <head>
          <title>${escapeHtml(sheet.title)} PDF</title>
          <style>${getCheatsheetPrintCss()}</style>
        </head>
        <body>${buildCheatsheetHtml(sheet, template)}</body>
      </html>
    `);
    doc.close();
    let didPrint = false;
    const printFrame = () => {
      if (didPrint) {
        return;
      }
      didPrint = true;
      frame.contentWindow.focus();
      frame.contentWindow.print();
      window.setTimeout(() => frame.remove(), 1500);
    };
    frame.onload = () => {
      frame.contentWindow.requestAnimationFrame(() => {
        frame.contentWindow.requestAnimationFrame(printFrame);
      });
    };
    window.setTimeout(printFrame, 350);
  }

  function getCheatsheetPrintCss() {
    return `
      @page { margin: 12mm; size: letter; }
      * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; color-adjust: exact !important; }
      html, body { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      body { margin: 0; font-family: Arial, Helvetica, sans-serif; background: white !important; color: #111827; }
      .aicn-sheet { width: 100%; min-height: 100vh; }
      .aicn-sheet-hero { break-after: avoid; margin-bottom: 10px; }
      .aicn-sheet-brand { font-weight: 800; letter-spacing: .04em; text-transform: uppercase; }
      .aicn-sheet h1 { font-size: 30px; margin: 0 0 4px; }
      .aicn-sheet-subtitle, .aicn-sheet-summary { margin: 3px 0; }
      .aicn-sheet-grid { column-gap: 12px; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
      .aicn-sheet-section { break-inside: avoid; border: 1px solid #b9c9d8; margin-bottom: 8px; overflow: hidden; }
      .aicn-sheet-section h2 { margin: 0; padding: 5px 7px; font-size: 13px; text-transform: uppercase; }
      .aicn-sheet-item { break-inside: avoid; padding: 6px 7px; }
      .aicn-sheet-item:nth-child(even) { background: rgba(0,0,0,.04); }
      .aicn-sheet-item h3 { font-size: 12px; margin: 0 0 3px; }
      .aicn-sheet-item p, .aicn-sheet-item li { font-size: 10px; line-height: 1.28; margin: 0 0 3px; }
      .aicn-sheet-item ul { margin: 2px 0 0 15px; padding: 0; }
      pre { background: rgba(255,255,255,.85); border: 1px solid rgba(0,0,0,.12); margin: 4px 0; padding: 5px; white-space: pre-wrap; word-break: break-word; }
      code { font: 9px/1.3 Consolas, Monaco, monospace; }
      .aicn-math-inline { display: inline-flex; align-items: baseline; gap: 1px; font-family: Cambria Math, STIX Two Math, Times New Roman, serif; white-space: nowrap; }
      .aicn-math-display, .aicn-math-block-wrap { background: rgba(255,255,255,.78); border: 1px solid rgba(0,0,0,.12); margin: 4px 0; padding: 5px; overflow-wrap: anywhere; }
      .aicn-frac { display: inline-grid; grid-template-rows: auto auto; text-align: center; vertical-align: middle; }
      .aicn-frac-num { border-bottom: 1px solid currentColor; padding: 0 2px; }
      .aicn-frac-den { padding: 0 2px; }
      .aicn-sqrt { border-top: 1px solid currentColor; padding-left: 2px; }
      .aicn-radical { align-items: stretch; display: inline-flex; }
      .aicn-overline { border-top: 1px solid currentColor; display: inline-block; line-height: 1; padding: 0 1px; }
      .aicn-hat { display: inline-block; position: relative; }
      .aicn-hat::before { content: "^"; font-size: .8em; left: 50%; line-height: 1; position: absolute; top: -.8em; transform: translateX(-50%); }
      .aicn-sheet-tags span { border: 1px solid currentColor; border-radius: 99px; display: inline-block; font-size: 8px; margin: 2px 3px 0 0; padding: 1px 5px; }
      .aicn-sheet-blue-table .aicn-sheet-hero { color: #0973c6; border-bottom: 4px solid #63aeea; }
      .aicn-sheet-blue-table .aicn-sheet-section h2 { background: #69aee9 !important; color: #12395d; text-align: center; }
      .aicn-sheet-blue-table .aicn-sheet-item:nth-child(odd) { background: #edf6ff !important; }
      .aicn-sheet-blue-table .aicn-sheet-item:nth-child(even) { background: #cbe4fa !important; }
      .aicn-sheet-dark-poster { background: #111 !important; color: #f7f2df; padding: 10px; }
      .aicn-sheet-dark-poster .aicn-sheet-hero { border-bottom: 5px solid #f0c64f; }
      .aicn-sheet-dark-poster .aicn-sheet-section { border-color: #3a3325; background: #151515 !important; }
      .aicn-sheet-dark-poster .aicn-sheet-section h2 { color: #f4c84e; }
      .aicn-sheet-dark-poster .aicn-sheet-item:nth-child(even) { background: #1f1f1f !important; }
      .aicn-sheet-dark-poster pre { background: #0a0a0a !important; border-color: #3c3c3c; color: #f9e7a1; }
      .aicn-sheet-code-grid { background: #07526e !important; color: white; padding: 8px; }
      .aicn-sheet-code-grid .aicn-sheet-section { border-color: #063b50; background: #f8fbfc !important; color: #102027; }
      .aicn-sheet-code-grid .aicn-sheet-section h2 { background: #ff8a00 !important; color: #111; text-align: center; }
      .aicn-sheet-code-grid pre { background: #eef5f7 !important; }
      @media print { .aicn-sheet-section, .aicn-sheet-item, pre { break-inside: avoid; } }
    `;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "\"": "&quot;",
      "'": "&#039;"
    }[char]));
  }

  function renderRichText(value) {
    const text = String(value || "");
    if (!containsLatex(text)) {
      return escapeHtml(text);
    }

    const parts = [];
    const pattern = /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\$[^$\n]+?\$|\\\([\s\S]+?\\\))/g;
    let cursor = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      if (match.index > cursor) {
        parts.push(escapeHtml(text.slice(cursor, match.index)));
      }
      parts.push(renderLatexToken(match[0]));
      cursor = match.index + match[0].length;
    }
    if (cursor < text.length) {
      parts.push(escapeHtml(text.slice(cursor)));
    }
    return parts.join("");
  }

  function containsLatex(value) {
    return /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\$[^$\n]+?\$|\\\([\s\S]+?\\\))/.test(String(value || ""));
  }

  function renderLatexToken(token) {
    const display = token.startsWith("$$") || token.startsWith("\\[");
    const raw = token
      .replace(/^\$\$|\$\$$/g, "")
      .replace(/^\\\[|\\\]$/g, "")
      .replace(/^\$|\$$/g, "")
      .replace(/^\\\(|\\\)$/g, "")
      .trim();
    const body = renderLatexExpressionSafe(raw);
    return display
      ? `<div class="aicn-math-display">${body}</div>`
      : `<span class="aicn-math-inline">${body}</span>`;
  }

  function renderLatexExpressionSafe(expression) {
    return renderLatexSequenceSafe(String(expression || ""), 0).html.replace(/\s+/g, " ");
  }

  function renderLatexSequenceSafe(value, start, stopChar = "") {
    let html = "";
    let index = start;
    while (index < value.length) {
      const char = value[index];
      if (stopChar && char === stopChar) {
        return { html, index: index + 1 };
      }
      if (char === "\\") {
        const commandMatch = value.slice(index + 1).match(/^[a-zA-Z]+/);
        if (!commandMatch) {
          html += escapeHtml(value[index + 1] || "");
          index += 2;
          continue;
        }
        const command = commandMatch[0];
        index += command.length + 1;
        if (command === "frac") {
          const numerator = readLatexArgumentSafe(value, index);
          const denominator = readLatexArgumentSafe(value, numerator.index);
          html += `<span class="aicn-frac"><span class="aicn-frac-num">${renderLatexExpressionSafe(numerator.value)}</span><span class="aicn-frac-den">${renderLatexExpressionSafe(denominator.value)}</span></span>`;
          index = denominator.index;
          continue;
        }
        if (command === "sqrt") {
          const radicand = readLatexArgumentSafe(value, index);
          html += `<span class="aicn-radical">&radic;<span class="aicn-sqrt">${renderLatexExpressionSafe(radicand.value)}</span></span>`;
          index = radicand.index;
          continue;
        }
        if (command === "bar" || command === "overline") {
          const argument = readLatexArgumentSafe(value, index);
          html += `<span class="aicn-overline">${renderLatexExpressionSafe(argument.value)}</span>`;
          index = argument.index;
          continue;
        }
        if (command === "hat") {
          const argument = readLatexArgumentSafe(value, index);
          html += `<span class="aicn-hat">${renderLatexExpressionSafe(argument.value)}</span>`;
          index = argument.index;
          continue;
        }
        html += latexCommandSafe(command);
        continue;
      }
      if (char === "^" || char === "_") {
        const script = readLatexArgumentSafe(value, index + 1);
        const tag = char === "^" ? "sup" : "sub";
        html += `<${tag}>${renderLatexExpressionSafe(script.value)}</${tag}>`;
        index = script.index;
        continue;
      }
      if (char === "{") {
        const group = renderLatexSequenceSafe(value, index + 1, "}");
        html += group.html;
        index = group.index;
        continue;
      }
      html += escapeHtml(char);
      index += 1;
    }
    return { html, index };
  }

  function readLatexArgumentSafe(value, start) {
    let index = start;
    while (/\s/.test(value[index] || "")) {
      index += 1;
    }
    if (value[index] === "{") {
      let depth = 1;
      let cursor = index + 1;
      while (cursor < value.length && depth > 0) {
        if (value[cursor] === "{") {
          depth += 1;
        } else if (value[cursor] === "}") {
          depth -= 1;
        }
        cursor += 1;
      }
      return { value: value.slice(index + 1, cursor - 1), index: cursor };
    }
    if (value[index] === "\\") {
      const commandMatch = value.slice(index + 1).match(/^[a-zA-Z]+/);
      if (commandMatch) {
        return { value: value.slice(index, index + commandMatch[0].length + 1), index: index + commandMatch[0].length + 1 };
      }
    }
    return { value: value[index] || "", index: Math.min(index + 1, value.length) };
  }

  function latexCommandSafe(command) {
    const map = {
      alpha: "&alpha;",
      beta: "&beta;",
      gamma: "&gamma;",
      delta: "&delta;",
      epsilon: "&epsilon;",
      theta: "&theta;",
      lambda: "&lambda;",
      mu: "&mu;",
      pi: "&pi;",
      sigma: "&sigma;",
      phi: "&phi;",
      omega: "&omega;",
      Gamma: "&Gamma;",
      Delta: "&Delta;",
      Theta: "&Theta;",
      Lambda: "&Lambda;",
      Pi: "&Pi;",
      Sigma: "&Sigma;",
      Phi: "&Phi;",
      Omega: "&Omega;",
      times: "&times;",
      cdot: "&middot;",
      pm: "&plusmn;",
      le: "&le;",
      leq: "&le;",
      ge: "&ge;",
      geq: "&ge;",
      ne: "&ne;",
      neq: "&ne;",
      approx: "&asymp;",
      infty: "&infin;",
      sum: "&sum;",
      prod: "&prod;",
      int: "&int;",
      partial: "&part;",
      nabla: "&nabla;",
      cup: "&cup;",
      cap: "&cap;",
      sim: "&sim;",
      propto: "&prop;",
      rightarrow: "&rarr;",
      leftarrow: "&larr;",
      leftrightarrow: "&harr;",
      to: "&rarr;",
      log: "log",
      ln: "ln",
      sin: "sin",
      cos: "cos",
      tan: "tan",
      min: "min",
      max: "max"
    };
    return map[command] || escapeHtml(command);
  }

  function renderLatexExpression(expression) {
    let output = escapeHtml(expression);
    output = renderLatexFractions(output);
    output = renderLatexSqrt(output);
    output = output.replace(/\\([a-zA-Z]+)/g, (_, command) => latexCommand(command));
    output = output.replace(/\^({([^{}]+)}|([A-Za-z0-9+\-=()]+))/g, (_, __, braced, simple) => `<sup>${braced || simple}</sup>`);
    output = output.replace(/_({([^{}]+)}|([A-Za-z0-9+\-=()]+))/g, (_, __, braced, simple) => `<sub>${braced || simple}</sub>`);
    output = output.replace(/\s+/g, " ");
    return output;
  }

  function renderLatexFractions(value) {
    return value.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, (_, numerator, denominator) =>
      `<span class="aicn-frac"><span class="aicn-frac-num">${numerator}</span><span class="aicn-frac-den">${denominator}</span></span>`
    );
  }

  function renderLatexSqrt(value) {
    return value.replace(/\\sqrt\{([^{}]+)\}/g, (_, radicand) => `√<span class="aicn-sqrt">${radicand}</span>`);
  }

  function latexCommand(command) {
    const map = {
      alpha: "α",
      beta: "β",
      gamma: "γ",
      delta: "δ",
      epsilon: "ε",
      theta: "θ",
      lambda: "λ",
      mu: "μ",
      pi: "π",
      sigma: "σ",
      phi: "φ",
      omega: "ω",
      Gamma: "Γ",
      Delta: "Δ",
      Theta: "Θ",
      Lambda: "Λ",
      Pi: "Π",
      Sigma: "Σ",
      Phi: "Φ",
      Omega: "Ω",
      times: "×",
      cdot: "·",
      leq: "≤",
      geq: "≥",
      neq: "≠",
      approx: "≈",
      infty: "∞",
      sum: "∑",
      int: "∫",
      partial: "∂",
      nabla: "∇",
      rightarrow: "→",
      leftarrow: "←",
      leftrightarrow: "↔",
      to: "→",
      log: "log",
      ln: "ln",
      sin: "sin",
      cos: "cos",
      tan: "tan",
      min: "min",
      max: "max"
    };
    return map[command] || command;
  }

  function escapeAttr(value) {
    return String(value).replace(/[^a-z0-9-]/gi, "");
  }

  function decorateMessage(element, index) {
    const messageId = getMessageId(element, index);
    element.dataset[DECORATED] = "true";
    element.dataset.aicnMessageId = messageId;
    element.classList.add("aicn-message");
    element.classList.toggle("aicn-role-user", getRole(element) === "user");
    element.classList.toggle("aicn-role-assistant", getRole(element) === "assistant");

    const toolbar = document.createElement("div");
    toolbar.className = "aicn-toolbar";
    toolbar.append(
      createButton("H", "Highlight selected text", () => addHighlight(element, messageId)),
      createButton("N", "Add message note", () => addNote(element, messageId)),
      createButton("...", "Collapse or unfold message", () => toggleCollapse(element, messageId))
    );
    element.prepend(toolbar);
    element.addEventListener("mouseenter", () => {
      activeMessageTarget = { element, messageId };
    });
    element.addEventListener("mouseleave", () => {
      if (activeMessageTarget?.messageId === messageId) {
        activeMessageTarget = null;
      }
    });
    element.addEventListener("focusin", () => {
      activeMessageTarget = { element, messageId };
    });
    element.addEventListener("mouseup", () => {
      window.setTimeout(() => showSelectionMenu(element, messageId), 0);
    });

    const record = currentConversation?.messages?.[messageId] || null;
    renderState(element, record);
  }

  async function decorateAll() {
    const conversationId = getConversationId();
    if (!conversationId) {
      return;
    }

    if (conversationId !== currentConversationId) {
      await loadConversation();
    }

    getMessages().forEach((message, index) => {
      if (message.dataset[DECORATED] === "true") {
        const record = currentConversation?.messages?.[message.dataset.aicnMessageId] || null;
        renderState(message, record);
        return;
      }
      decorateMessage(message, index);
    });
  }

  function scheduleDecorate() {
    window.clearTimeout(decorateTimer);
    decorateTimer = window.setTimeout(() => {
      decorateAll().catch((error) => console.warn("AI Chat Notes failed to decorate", error));
    }, 250);
  }

  function watchUrlChanges() {
    let lastHref = location.href;
    window.setInterval(() => {
      if (location.href !== lastHref) {
        lastHref = location.href;
        currentConversationId = null;
        currentConversation = null;
        updateCheatsheetVisibility();
        scheduleDecorate();
      }
    }, 700);
  }

  loadConversation().then(scheduleDecorate);
  loadShortcutSettings();
  ensureCheatsheetPanel();
  watchUrlChanges();

  const observer = new MutationObserver(scheduleDecorate);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true
  });

  document.addEventListener("selectionchange", () => {
    if (!window.getSelection()?.toString()) {
      hideSelectionMenu();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (isEditableEventTarget(event.target)) {
      return;
    }

    const shortcutAction = getShortcutAction(event);
    if (!shortcutAction) {
      return;
    }

    const selectionTarget = activeSelectionTarget || getSelectionMessageTarget();
    const messageTarget = selectionTarget || activeMessageTarget;

    if (shortcutAction === "highlight" && selectionTarget?.selectedText) {
      event.preventDefault();
      addHighlight(selectionTarget.element, selectionTarget.messageId);
      hideSelectionMenu();
      return;
    }

    if (shortcutAction === "note" && selectionTarget?.selectedText) {
      event.preventDefault();
      openSelectionNoteEditor(selectionTarget.element, selectionTarget.messageId, selectionTarget.selectedText);
      return;
    }

    if (shortcutAction === "fold" && messageTarget) {
      event.preventDefault();
      toggleCollapse(messageTarget.element, messageTarget.messageId);
      hideSelectionMenu();
    }
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes[AICN_SETTINGS_KEY]) {
      loadShortcutSettings();
    }
  });

  function isEditableEventTarget(target) {
    return Boolean(
      target?.closest?.("input,textarea,select,[contenteditable='true'],[contenteditable='plaintext-only']")
    );
  }

  async function loadShortcutSettings() {
    const settings = await aicnGetSettings();
    shortcutSettings = settings.shortcuts || {};
  }

  function getShortcutAction(event) {
    const shortcuts = shortcutSettings || {};
    const pressed = shortcutFromEvent(event);
    return Object.entries(shortcuts).find(([, shortcut]) => shortcut && shortcut === pressed)?.[0] || null;
  }

  function shortcutFromEvent(event) {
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
    parts.push(normalizeShortcutKey(event.key));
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

  function getSelectionMessageTarget() {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      return null;
    }

    const range = selection.getRangeAt(0);
    const selectedText = normalizeText(selection.toString());
    if (!selectedText) {
      return null;
    }

    const message = getMessages().find((candidate) => candidate.contains(range.commonAncestorContainer));
    if (!message?.dataset?.aicnMessageId) {
      return null;
    }

    return {
      element: message,
      messageId: message.dataset.aicnMessageId,
      selectionRect: range.getBoundingClientRect(),
      selectedText
    };
  }
})();
