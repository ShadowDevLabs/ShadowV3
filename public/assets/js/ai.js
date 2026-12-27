import { renderMarkdown } from "/dist/markdown.js";

import { confirmRemoval } from "/assets/js/ui.js";
import { artOf, tint } from "/assets/js/premium-art.js";
import { getPremium, measure, noteInterest, openPremium } from "/assets/js/premium.js";
import { SettingsManager } from "/assets/js/settings_manager.js";

const textarea = document.querySelector(".input-container textarea");
const sendBtn = document.querySelector(".send-btn");
const messagesContainer = document.querySelector(".messages");
const thread = document.querySelector(".thread");
const modelSelector = document.getElementById("model-selector");
const modelBtn = document.getElementById("model-btn");
const modelList = document.getElementById("model-list");
const screenShareBtn = document.getElementById("screen-share-btn");
const composerHint = document.getElementById("screen-share-status");
const attachBtn = document.getElementById("attach-btn");
const attachInput = document.getElementById("attach-input");
const attachmentsBar = document.getElementById("attachments");
const quota = document.getElementById("quota");
const upsell = document.getElementById("upsell");
const usageCard = document.getElementById("usage");
const chatList = document.getElementById("chat-list");
const newChatBtn = document.getElementById("new-chat-btn");
const chatSearch = document.getElementById("chat-search");

const USER = "user";
const ASSISTANT = "assistant";
// Chats live in IndexedDB (settingsDB, key "ai-chats") as { v, sessions, deleted }, which sync
// (assets/js/sync.js) carries to the user's other devices and Shadow account. The localStorage key is
// the old home, read once to move existing chats over.
const store = new SettingsManager();
const CHATS_KEY = "ai-chats";
const STORAGE_KEY = "shadow-ai-sessions-v1";
const MODEL_KEY = "shadow-ai-model";
const CONTEXT_LIMIT = 12;
const CONTEXT_CHARS = 32_000; // under the server's 40k, so a long chat drops its oldest turns instead of failing
const CONTEXT_CHARS_UPLOADS = 110_000; // under the server's 120k for plans with uploads (pasted-in text files)
// Uploads (Shadow AI Pro). The server allows 4 PDFs and 5 images (4 + a screenshot) per request.
const MAX_UPLOADS = 4;
const MAX_PDF_BYTES = 4 * 1024 * 1024;
const MAX_TEXT_FILE = 100_000; // characters

const ICONS = {
  chat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>',
  copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>',
  retry: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  chevron: '<svg class="chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
  tick: '<svg class="tick" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  spark: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M18 6l-2.5 2.5M8.5 15.5L6 18"/></svg>',
  pen: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4Z"/><path d="M13.5 6.5l4 4"/></svg>',
  code: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 8l-4 4 4 4M16 8l4 4-4 4M14 5l-4 14"/></svg>',
  quiz: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01"/></svg>',
};

let csrfToken = null;
// Shadow AI plans, for display: names, order and what to suggest next. The server (AI_TIERS in
// src/server/ai.mjs) decides what each plan gets and enforces it.
const PLANS = {
  free: { rank: 0, name: "Free plan", next: "Boost the server or get Shadow Plus for more messages and models." },
  booster: { rank: 1, name: "Booster", next: "Shadow Plus adds file uploads, GLM 5.4 and more messages." },
  plus: { rank: 2, name: "Shadow Plus", next: "Shadow Premium adds GPT 6.2 Sol and more messages." },
  premium: { rank: 3, name: "Shadow Premium", next: "Long chats and files use more allowance." },
};
let tier = "free"; // this visitor's plan, as the server reported it
let canUpload = false; // shows the upload button
function upgradeLink() {
  const link = document.createElement("button");
  link.type = "button";
  link.className = "upgrade-link";
  link.textContent = "See Premium";
  link.addEventListener("click", () => openPremium("aiPremium"));
  return link;
}
/** Whether this visitor's plan is below the one `option` (a model) needs. */
const lockedFor = (option) => PLANS[option.dataset.tier ?? "free"].rank > PLANS[tier].rank;
let pending = []; // uploads waiting for the next message: { name, part }
// A sent message's uploads, for this visit only: too big to save or sync, so saved chats keep just the names.
const uploads = new WeakMap();
let sessions = [];
let deleted = {}; // chat id -> when it was deleted, so sync doesn't bring it back
let lastWritten = ""; // the JSON this page last saved, to tell its own echo from another tab's edit
let saveTimer = null;
let activeSessionId = null;
let pendingSessionId = null; // the chat waiting on an answer; one at a time
let lastError = null; // { sessionId, message }: shown under that chat, never saved

let screenStream = null;
let screenVideoTrack = null;
let captureVideo = null;

let assistantSession = null;
const assistantState = { isAsking: false, output: "", error: "" };

/* ---- chats ---- */

function createSession() {
  return { id: crypto.randomUUID(), title: "New chat", messages: [], updatedAt: Date.now() };
}

const cleanSessions = (list) =>
  (Array.isArray(list) ? list : [])
      .filter((s) => s && typeof s.id === "string" && Array.isArray(s.messages))
      .map((s) => ({
        ...s,
        title: typeof s.title === "string" ? s.title : "New chat",
        // Older versions saved failed requests as "Error: ..." replies, which then went back to the model.
        messages: s.messages.filter((m) => typeof m?.content === "string" && !(m.role === ASSISTANT && m.content.startsWith("Error: "))),
      }));

async function loadSessions() {
  let value;
  try {
    value = await store.get(CHATS_KEY);
  } catch {}
  if (value === undefined) {
    // First run with IndexedDB: bring over chats from localStorage.
    let old = [];
    try {
      old = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    } catch {}
    value = { v: 1, sessions: cleanSessions(old), deleted: {} };
    if (value.sessions.length) {
      await writeSessions(value);
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {}
    }
  }
  deleted = value?.deleted && typeof value.deleted === "object" ? value.deleted : {};
  return cleanSessions(value?.sessions);
}

async function writeSessions(value) {
  lastWritten = JSON.stringify(value);
  try {
    await store.set(CHATS_KEY, value);
  } catch {} // blocked storage: the chat still works for this visit
}

function persistSessions(now = false) {
  clearTimeout(saveTimer);
  // Empty "New chat" placeholders aren't worth keeping or syncing.
  const save = () => writeSessions({ v: 1, sessions: sessions.filter((s) => s.messages.length), deleted });
  if (now) return save();
  saveTimer = setTimeout(save, 250);
}

// Another tab, or sync, changed the chats: pick them up (not while an answer is on its way).
async function reloadFromStore() {
  if (pendingSessionId) return setTimeout(reloadFromStore, 1000);
  const value = await store.get(CHATS_KEY).catch(() => undefined);
  if (!value || JSON.stringify(value) === lastWritten) return;
  lastWritten = JSON.stringify(value);
  deleted = value.deleted ?? {};
  const keep = sessions.filter((s) => !s.messages.length); // a blank chat open here
  sessions = [...cleanSessions(value.sessions), ...keep];
  if (sessions.length === 0) sessions = [createSession()];
  if (!getActiveSession()) activeSessionId = newestFirst()[0].id;
  renderChatList();
  renderMessages();
  updateComposer();
}
try {
  new BroadcastChannel("shadow-settings").addEventListener("message", (e) => e.data?.key === CHATS_KEY && reloadFromStore());
} catch {}

const getSessionById = (id) => sessions.find((s) => s.id === id) || null;
const getActiveSession = () => getSessionById(activeSessionId);
const newestFirst = () => [...sessions].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

function compactTitle(input) {
  const text = String(input || "").replace(/\s+/g, " ").trim();
  if (!text) return "New chat";
  return text.length <= 40 ? text : `${text.slice(0, 40)}…`;
}

/** "Today", "Yesterday", "Previous 7 days" or "Older", by the day a chat last changed. */
function chatGroup(updatedAt) {
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  const day = 86_400_000;
  if (updatedAt >= startOfToday) return "Today";
  if (updatedAt >= startOfToday - day) return "Yesterday";
  if (updatedAt >= startOfToday - 7 * day) return "Previous 7 days";
  return "Older";
}

function chatItem(session) {
  const chatTitle = compactTitle(session.title);
  const item = document.createElement("div");
  item.className = "chat-item" + (session.id === activeSessionId ? " active" : "");
  item.innerHTML = ICONS.chat;
  item.addEventListener("click", () => switchSession(session.id));

  const title = document.createElement("button");
  title.type = "button";
  title.className = "chat-item-title";
  title.textContent = chatTitle;
  if (session.id === activeSessionId) title.setAttribute("aria-current", "true");

  const del = document.createElement("button");
  del.type = "button";
  del.className = "chat-item-delete";
  del.innerHTML = ICONS.trash;
  del.setAttribute("aria-label", `Delete chat: ${chatTitle}`);
  del.addEventListener("click", async (event) => {
    event.stopPropagation();
    if (await confirmRemoval("Delete chat?", `Remove “${chatTitle}” and its messages from this device?`, "Delete chat")) {
      deleteSession(session.id);
      newChatBtn.focus();
    }
  });

  item.append(title, del);
  return item;
}

function renderChatList() {
  const query = chatSearch.value.trim().toLowerCase();
  const matches = newestFirst().filter(
    (s) => !query || s.title.toLowerCase().includes(query) || s.messages.some((m) => m.content.toLowerCase().includes(query)),
  );
  const nodes = [];
  let group = null;
  for (const session of matches) {
    const next = chatGroup(session.updatedAt || 0);
    if (next !== group) {
      group = next;
      const heading = document.createElement("div");
      heading.className = "chat-group";
      heading.textContent = group;
      nodes.push(heading);
    }
    nodes.push(chatItem(session));
  }
  if (!matches.length) {
    const none = document.createElement("p");
    none.className = "none";
    none.textContent = "No chats match.";
    nodes.push(none);
  }
  chatList.replaceChildren(...nodes);
}

function touchSession(session) {
  session.updatedAt = Date.now();
  persistSessions();
  renderChatList();
}

function switchSession(id) {
  if (!getSessionById(id) || id === activeSessionId) return;
  activeSessionId = id;
  renderChatList();
  renderMessages();
  updateComposer();
}

function createAndSwitchSession() {
  // An empty chat is already open: reuse it instead of piling up blank ones.
  const empty = sessions.find((s) => s.messages.length === 0);
  if (empty) {
    switchSession(empty.id);
  } else {
    const session = createSession();
    sessions.push(session);
    persistSessions();
    switchSession(session.id);
  }
  textarea.focus();
}

function deleteSession(id) {
  sessions = sessions.filter((s) => s.id !== id);
  deleted[id] = Date.now();
  if (lastError?.sessionId === id) lastError = null;
  if (sessions.length === 0) sessions.push(createSession());
  if (activeSessionId === id || !getActiveSession()) activeSessionId = newestFirst()[0].id;
  persistSessions();
  renderChatList();
  renderMessages();
  updateComposer();
}

function addMessageToSession(role, content, sessionId, files = []) {
  const session = getSessionById(sessionId);
  if (!session) return;
  const message = { role, content, createdAt: Date.now() };
  if (files.length) {
    message.files = files.map((f) => f.name);
    uploads.set(message, files.map((f) => f.part));
  }
  session.messages.push(message);
  if (role === USER && session.messages.filter((m) => m.role === USER).length === 1) session.title = compactTitle(content || files[0]?.name || "");
  touchSession(session);
}

/* ---- thread ---- */

function messageElement({ role, content, files }, animate) {
  const el = document.createElement("div");
  el.className = `message ${role}` + (animate ? " appear" : "");
  if (role === USER) {
    el.textContent = content;
    if (Array.isArray(files) && files.length) el.append(fileChips(files.map(String)));
    return el;
  }
  const body = document.createElement("div");
  body.className = "body";
  body.innerHTML = renderMarkdown(content);
  addCodeCopyButtons(body);
  const actions = document.createElement("div");
  actions.className = "msg-actions";
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "msg-btn";
  copy.innerHTML = `${ICONS.copy}<span>Copy</span>`;
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(content);
      copy.innerHTML = `${ICONS.check}<span>Copied</span>`;
      setTimeout(() => (copy.innerHTML = `${ICONS.copy}<span>Copy</span>`), 1500);
    } catch {}
  });
  actions.append(copy);
  el.append(body, actions);
  return el;
}

/** A Copy button in each code block's header (renderMarkdown leaves the header for it). */
function addCodeCopyButtons(root) {
  for (const head of root.querySelectorAll(".code-head")) {
    const code = head.nextElementSibling?.querySelector("code");
    if (!code) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "code-copy";
    button.innerHTML = `${ICONS.copy}<span>Copy</span>`;
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(code.textContent);
        button.innerHTML = `${ICONS.check}<span>Copied</span>`;
        setTimeout(() => (button.innerHTML = `${ICONS.copy}<span>Copy</span>`), 1500);
      } catch {}
    });
    head.append(button);
  }
}

function errorElement(message, sessionId) {
  const el = document.createElement("div");
  el.className = "message error appear";
  el.setAttribute("role", "alert");
  const text = document.createElement("span");
  text.textContent = message;
  el.append(text);
  const session = getSessionById(sessionId);
  if (session?.messages.at(-1)?.role === USER) {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "msg-btn";
    retry.innerHTML = `${ICONS.retry}<span>Retry</span>`;
    retry.addEventListener("click", () => void respond(sessionId));
    el.append(retry);
  }
  return el;
}

function typingElement() {
  const el = document.createElement("div");
  el.className = "message assistant appear";
  el.setAttribute("aria-label", "Shadow AI is typing");
  el.innerHTML = '<div class="typing"><span></span><span></span><span></span></div>';
  return el;
}

// Starters for an empty chat. A card fills the box rather than sending, so it never costs a message
// by accident and can be tweaked first.
const SUGGESTIONS = [
  { icon: "spark", title: "Explain something", text: "in plain words", prompt: "Explain how black holes form, in plain words." },
  { icon: "pen", title: "Help me write", text: "an email, essay or message", prompt: "Help me write a short, polite email asking my teacher for an extension." },
  { icon: "code", title: "Fix my code", text: "find the bug and explain it", prompt: "Why doesn't this code work?\n\n" },
  { icon: "quiz", title: "Quiz me", text: "on anything you're studying", prompt: "Quiz me with 5 questions on the causes of World War I, one at a time." },
];

function suggestionCards() {
  const grid = document.createElement("div");
  grid.className = "suggestions";
  grid.append(
    ...SUGGESTIONS.map(({ icon, title, text, prompt }) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "suggestion";
      card.innerHTML = `${ICONS[icon]}<span class="title"></span><span class="text"></span>`;
      card.querySelector(".title").textContent = title;
      card.querySelector(".text").textContent = text;
      card.addEventListener("click", () => {
        textarea.value = prompt;
        autosize();
        updateComposer();
        textarea.focus();
        textarea.setSelectionRange(prompt.length, prompt.length);
      });
      return card;
    }),
  );
  return grid;
}

/** Draws the whole active chat. `animateLast` fades in only the newest message. */
function renderMessages({ animateLast = false } = {}) {
  const session = getActiveSession();
  if (!session) return thread.replaceChildren();

  if (session.messages.length === 0 && pendingSessionId !== session.id) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.innerHTML = "<h1>How can I help?</h1><p>Ask anything, or share your screen and ask about what's on it.</p>";
    empty.append(suggestionCards());
    return thread.replaceChildren(empty);
  }

  const last = session.messages.length - 1;
  const nodes = session.messages.map((m, i) => messageElement(m, animateLast && i === last));
  if (pendingSessionId === session.id) nodes.push(typingElement());
  else if (lastError?.sessionId === session.id) nodes.push(errorElement(lastError.message, session.id));
  thread.replaceChildren(...nodes);
  messagesContainer.scrollTop = messagesContainer.scrollHeight;
}

/* ---- model picker: a styled listbox over the hidden <select> ---- */

const modelOptions = () => [...modelSelector.options];
const logoFor = (option) => `<img class="model-logo" src="/assets/imgs/icons/ai/${option.dataset.logo}.svg" alt="" />`;

function renderModelButton() {
  const option = modelSelector.selectedOptions[0];
  modelBtn.innerHTML = `${logoFor(option)}<span class="name"></span>${ICONS.chevron}`;
  modelBtn.querySelector(".name").textContent = option.text;
  modelBtn.setAttribute("aria-label", `Model: ${option.text}`);
}

function setModel(value) {
  const option = modelOptions().find((o) => o.value === value);
  if (!option) return;
  // Clicked or picked with the keyboard: say which plan it needs instead of choosing it.
  if (lockedFor(option)) {
    const plan = PLANS[option.dataset.tier].name;
    void offerPremium("model", { heading: `${option.text} comes with ${plan}`, text: option.dataset.tier === "premium" ? "Your current model is still selected." : "Premium has it too, with every other model." });
    return;
  }
  modelSelector.value = value;
  try {
    localStorage.setItem(MODEL_KEY, value);
  } catch {}
  renderModelButton();
  updateComposer();
}

function closeModelList(focusButton = true) {
  if (modelList.hidden) return;
  modelList.hidden = true;
  modelBtn.setAttribute("aria-expanded", "false");
  if (focusButton) modelBtn.focus();
}

function focusModelOption(index) {
  const items = [...modelList.children];
  const i = (index + items.length) % items.length;
  items.forEach((item, n) => item.classList.toggle("focused", n === i));
  modelList.setAttribute("aria-activedescendant", items[i].id);
  modelList.dataset.focused = String(i);
}

function openModelList() {
  modelList.replaceChildren(
    ...modelOptions().map((option, i) => {
      const item = document.createElement("li");
      item.id = `model-option-${i}`;
      item.className = "model-option";
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(option.selected));
      item.innerHTML = `${logoFor(option)}<span class="text"><div class="title"></div><div class="note"></div></span>${ICONS.tick}`;
      item.querySelector(".title").textContent = option.text;
      if (option.dataset.tier) {
        const badge = document.createElement("span");
        badge.className = `tier-badge ${option.dataset.tier}`;
        badge.textContent = option.dataset.tier.toUpperCase();
        item.querySelector(".title").append(" ", badge);
      }
      if (lockedFor(option)) {
        item.classList.add("locked");
        item.setAttribute("aria-disabled", "true");
        item.title = `Needs the ${PLANS[option.dataset.tier].name} plan`;
      }
      item.querySelector(".note").textContent = option.dataset.note || "";
      item.addEventListener("click", () => {
        setModel(option.value);
        closeModelList();
      });
      item.addEventListener("pointermove", () => focusModelOption(i));
      return item;
    }),
  );
  modelList.hidden = false;
  modelBtn.setAttribute("aria-expanded", "true");
  focusModelOption(modelSelector.selectedIndex);
  modelList.focus();
}

function initModelPicker() {
  renderModelButton();
  modelBtn.addEventListener("click", () => (modelList.hidden ? openModelList() : closeModelList()));
  modelBtn.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      openModelList();
    }
  });
  modelList.addEventListener("keydown", (event) => {
    const i = Number(modelList.dataset.focused || 0);
    if (event.key === "ArrowDown") focusModelOption(i + 1);
    else if (event.key === "ArrowUp") focusModelOption(i - 1);
    else if (event.key === "Home") focusModelOption(0);
    else if (event.key === "End") focusModelOption(-1);
    else if (event.key === "Enter" || event.key === " ") {
      setModel(modelOptions()[i].value);
      closeModelList();
    } else if (event.key === "Escape") closeModelList();
    else if (event.key === "Tab") return closeModelList(false);
    else return;
    event.preventDefault();
  });
  document.addEventListener("pointerdown", (event) => {
    if (!event.target.closest(".model-pick")) closeModelList(false);
  });
}

/* ---- composer ---- */

const selectedIsVision = () => modelSelector.selectedOptions[0]?.hasAttribute("data-vision") ?? false;
const visionModel = () => (selectedIsVision() ? modelSelector.value : modelSelector.querySelector("[data-vision]").value);

function autosize() {
  textarea.style.height = "auto";
  textarea.style.height = `${textarea.scrollHeight}px`;
}

function updateComposer() {
  const problem = uploadProblem();
  const out = usedUp();
  sendBtn.disabled = (!textarea.value.trim() && !pending.length) || pendingSessionId !== null || Boolean(problem) || out;
  const sharing = Boolean(screenStream);
  composerHint.classList.toggle("warn", Boolean(problem) || (sharing && !selectedIsVision()));
  composerHint.textContent = problem
    ? problem
    : out
    ? `You can keep writing. Sending works again in ${resetText(usage.resetsAt - Date.now())}.`
    : !sharing
    ? "AI can make mistakes. Check important info."
    : selectedIsVision()
      ? "Your screen is attached to each message."
      : "This model can't see your screen. Switch to another model to include it.";
}

/* ---- usage: the sidebar card and the top bar's count ---- */

let usage = null; // the server's last report, plus `resetsAt` on this clock
let usageTimer = null;

const resetText = (ms) => {
  const m = Math.max(1, Math.ceil(ms / 60_000));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};

function usageRow(label, used, total, valueText) {
  const share = total ? Math.min(1, used / total) : 0;
  const row = document.createElement("div");
  row.className = "usage-row" + (share >= 0.9 ? " low" : share >= 0.7 ? " mid" : "");
  row.innerHTML = '<div class="usage-line"><span class="label"></span><span class="value"></span></div><div class="usage-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"><span></span></div>';
  row.querySelector(".label").textContent = label;
  row.querySelector(".value").textContent = valueText;
  const bar = row.querySelector(".usage-bar");
  bar.setAttribute("aria-label", `${label} used`);
  bar.setAttribute("aria-valuenow", String(Math.round(share * 100)));
  bar.firstElementChild.style.width = `${share * 100}%`;
  return row;
}

/** Draws today's usage. Free: a hard message cap. Pro: messages and a token allowance, and running
 * out of either means waiting for the same reset. */
function renderUsage() {
  if (!usage) return;
  const { messages, perDay, tokens, tokensPerDay, resetsAt } = usage;
  const left = Math.max(0, perDay - messages);
  const tokenShare = tokensPerDay ? Math.min(1, tokens / tokensPerDay) : 0;
  const msLeft = resetsAt ? resetsAt - Date.now() : null;
  const fresh = msLeft === null || msLeft <= 0; // the window has ended: everything is back
  const out = !fresh && (left === 0 || tokenShare >= 1);

  const head = document.createElement("div");
  head.className = "usage-head";
  head.innerHTML = '<span class="plan"></span><span class="reset"></span>';
  head.querySelector(".plan").textContent = PLANS[tier].name;
  head.querySelector(".plan").classList.toggle("paid", tier !== "free");
  head.querySelector(".reset").textContent = fresh ? "Resets daily" : `Resets in ${resetText(msLeft)}`;

  const rows = [usageRow("Messages", fresh ? 0 : messages, perDay, `${fresh ? 0 : messages} / ${perDay}`)];
  if (tokensPerDay) rows.push(usageRow("Allowance", fresh ? 0 : tokens, tokensPerDay, `${fresh ? 0 : Math.round(tokenShare * 100)}% used`));

  const note = document.createElement("p");
  note.className = "usage-note";
  note.textContent = out
    ? "You're out for now. Come back when it resets."
    : PLANS[tier].next;
  if (tier !== "premium") note.append(" ", upgradeLink());
  usageCard.classList.toggle("out", out);
  usageCard.replaceChildren(head, ...rows, note);
  usageCard.hidden = false;

  // Top bar: the short version, for when the sidebar is out of view.
  quota.hidden = false;
  const shownLeft = fresh ? perDay : left;
  quota.textContent = `${shownLeft} message${shownLeft === 1 ? "" : "s"} left today`;
  quota.classList.toggle("low", !fresh && (left <= LOW || tokenShare >= 0.9));
  checkLimits();
  updateComposer();
}

function showUsage(report) {
  if (!report || typeof report.perDay !== "number") return;
  usage = { ...report, resetsAt: typeof report.resetsIn === "number" ? Date.now() + report.resetsIn : null };
  renderUsage();
  // Keeps "Resets in" counting down, and frees things up when the window ends.
  usageTimer ??= setInterval(renderUsage, 30_000);
}

/* ---- the Premium offer above the message box ---- */

const LOW = 3; // messages left when it's worth saying, while there's still time to finish something
let offered = null; // which one is up: "low", "out", "model" or "files"
const closed = new Set(); // closed on this visit

/** Whether today's messages or allowance are used up. */
function usedUp() {
  if (!usage?.resetsAt || usage.resetsAt <= Date.now()) return false;
  return usage.messages >= usage.perDay || (!!usage.tokensPerDay && usage.tokens >= usage.tokensPerDay);
}

/** What they just ran into, and what Premium changes about it. Nothing for whoever has Premium. */
async function offerPremium(why, { heading, text }) {
  const perk = (await getPremium()).perks.find((p) => p.key === "aiPremium" && !p.have);
  if (!perk) {
    if (why === "model") {
      composerHint.classList.add("warn");
      composerHint.textContent = heading + ".";
    }
    return;
  }
  if (closed.has(why)) return;
  noteInterest(perk.key);
  if (offered !== why) measure("seen", perk.key, "ai-" + why);
  offered = why;
  const words = document.createElement("div");
  words.className = "upsell-words";
  const title = document.createElement("strong");
  title.textContent = heading;
  const more = document.createElement("p");
  more.textContent = typeof text === "function" ? text(perk.amounts.premium) : text;
  words.append(title, more);
  const go = tint(document.createElement("button"), perk.key);
  go.type = "button";
  go.className = "upsell-go";
  go.textContent = "See Premium";
  go.addEventListener("click", () => {
    measure("go", perk.key, "ai-" + why);
    openPremium(perk.key);
  });
  const parts = [words, go];
  if (why === "out") {
    // Their own day, dot by dot, over what Premium's would be.
    const art = artOf({ ...perk, amounts: { free: usage.perDay, premium: perk.amounts.premium } }, { used: Math.min(usage.perDay, usage.messages) });
    art.className = "upsell-art";
    parts.unshift(art);
  } else {
    const close = document.createElement("button");
    close.type = "button";
    close.className = "upsell-close";
    close.setAttribute("aria-label", "Close");
    close.innerHTML = ICONS.close;
    close.addEventListener("click", () => {
      closed.add(why);
      hideOffer();
    });
    parts.push(close);
  }
  upsell.classList.toggle("out", why === "out");
  const atEnd = messagesContainer.scrollHeight - messagesContainer.scrollTop - messagesContainer.clientHeight < 40;
  upsell.replaceChildren(...parts);
  upsell.hidden = false;
  if (atEnd) messagesContainer.scrollTop = messagesContainer.scrollHeight; // the answer's end stays in view
}

function hideOffer() {
  offered = null;
  upsell.hidden = true;
}

/** Once an answer is in, never while they're waiting for one. */
function checkLimits() {
  if (!usage || pendingSessionId || tier === "premium") return;
  const left = usage.perDay - usage.messages;
  if (usedUp()) {
    const all = usage.messages >= usage.perDay ? `You've used all ${usage.perDay} messages for today` : "You've used today's allowance";
    void offerPremium("out", { heading: all, text: (perDay) => `More in ${resetText(usage.resetsAt - Date.now())}. Premium gives you ${perDay} a day.` });
  } else if (usage.messages && left <= LOW) {
    void offerPremium("low", { heading: `${left} message${left === 1 ? "" : "s"} left today`, text: (perDay) => `Premium gives you ${perDay} a day.` });
  } else if (offered === "low" || offered === "out") hideOffer();
}

/* ---- uploads (Shadow AI Pro) ---- */

const selectedReadsFiles = () => modelSelector.selectedOptions[0]?.hasAttribute("data-files") ?? false;

/** Why the waiting uploads can't go to the chosen model, or "". */
function uploadProblem() {
  const name = modelSelector.selectedOptions[0]?.text ?? "This model";
  if (pending.some((f) => f.part.type === "image_url") && !selectedIsVision()) return `${name} can't see images. Pick another model to send them.`;
  if (pending.some((f) => f.part.type === "file") && !selectedReadsFiles()) return `${name} can't read PDFs. Pick another model to send them.`;
  return "";
}

function fileChips(names, onRemove) {
  const list = document.createElement("div");
  list.className = "files";
  list.append(
    ...names.map((name, i) => {
      const chip = document.createElement("span");
      chip.className = "attachment";
      chip.title = name;
      const label = document.createElement("span");
      label.className = "name";
      label.textContent = name;
      chip.append(label);
      if (onRemove) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.innerHTML = ICONS.close;
        remove.setAttribute("aria-label", `Remove ${name}`);
        remove.addEventListener("click", () => onRemove(i));
        chip.append(remove);
      }
      return chip;
    }),
  );
  return list;
}

function renderAttachments() {
  attachmentsBar.hidden = pending.length === 0;
  attachmentsBar.replaceChildren(
    ...fileChips(
      pending.map((f) => f.name),
      (i) => {
        pending.splice(i, 1);
        renderAttachments();
        textarea.focus();
      },
    ).childNodes,
  );
  updateComposer();
}

const readDataUrl = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

/** An image as a JPEG at most 1600px across, like screenshots: keeps the request small. */
async function imageDataUrl(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.85);
}

/** A file as a message part: images and PDFs go as attachments, anything else is read as text. */
async function readUpload(file) {
  const name = file.name || "file";
  if (file.type.startsWith("image/")) {
    try {
      return { name, part: { type: "image_url", image_url: { url: await imageDataUrl(file) } } };
    } catch {
      throw new Error(`Couldn't open ${name} as an image.`);
    }
  }
  if (file.type === "application/pdf" || /\.pdf$/i.test(name)) {
    if (file.size > MAX_PDF_BYTES) throw new Error(`${name} is over 4 MB.`);
    const url = (await readDataUrl(file)).replace(/^data:[^;,]*;base64,/, "data:application/pdf;base64,");
    return { name, part: { type: "file", file: { filename: name, file_data: url } } };
  }
  const text = await file.text();
  if (text.includes("\u0000")) throw new Error(`${name} isn't an image, PDF or text file.`);
  if (text.length > MAX_TEXT_FILE) throw new Error(`${name} is too long to send.`);
  return { name, part: { type: "text", text: `File: ${name}\n\`\`\`\n${text}\n\`\`\`` } };
}

async function addUploads(files) {
  let error = "";
  for (const file of files) {
    if (pending.length >= MAX_UPLOADS) {
      error = `You can attach up to ${MAX_UPLOADS} files per message.`;
      break;
    }
    try {
      pending.push(await readUpload(file));
    } catch (e) {
      error = e instanceof Error ? e.message : "Couldn't read that file.";
    }
  }
  renderAttachments();
  if (error) {
    composerHint.classList.add("warn");
    composerHint.textContent = error;
  }
}

/* ---- server ---- */

async function getCsrfToken() {
  try {
    const response = await fetch("/csrf-token", { credentials: "include" });
    const data = await response.json();
    tier = Object.hasOwn(PLANS, data.tier) ? data.tier : "free";
    canUpload = data.uploads === true;
    // Without uploads the button says which plans have them, if those are to be had here.
    attachBtn.hidden = !canUpload;
    if (!canUpload) void getPremium().then((p) => (attachBtn.hidden = !canUpload && !p.perks.some((k) => k.key === "aiPremium" && !k.have)));
    if (!canUpload && pending.length) {
      pending = [];
      renderAttachments();
    }
    // A model saved from a higher plan (or picked before the plan was known): back to the default.
    if (lockedFor(modelSelector.selectedOptions[0])) setModel(modelOptions()[0].value);
    showUsage(data.usage);
    return data.csrfToken;
  } catch {
    return null;
  }
}

/** The answer text, or throws an Error whose message can be shown as is. */
async function requestAssistantResponse(messages, model, retried = false) {
  let response;
  try {
    response = await fetch("/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
      credentials: "include",
      body: JSON.stringify({ messages, model }),
    });
  } catch {
    throw new Error("Couldn't reach Shadow AI. Check your connection and try again.");
  }
  const data = await response.json().catch(() => null);
  showUsage(data?.usage); // also sent with a limit error, so the card shows when it resets
  // The token cookie can expire or be cleared while the page stays open: fetch a fresh pair once.
  if (response.status === 403 && data?.error === "Invalid CSRF token" && !retried) {
    csrfToken = await getCsrfToken();
    return requestAssistantResponse(messages, model, true);
  }
  // Not allowed for this visitor (signed out, or no role with AI): point at My Account.
  if (response.status === 403 && /requires a Shadow role/.test(data?.error ?? "")) {
    throw new Error("Shadow AI needs a Shadow account with access. Sign in from My Account in the ⋮ menu, then try again.");
  }
  if (!response.ok || typeof data?.message !== "string") {
    throw new Error(data?.error || `Shadow AI couldn't answer (${response.status}).`);
  }
  return data.message;
}

/** The chat's latest turns that fit the context budget, with a screenshot on the newest user
 * message when sharing and the model can see. */
async function buildOutboundMessages(sessionId) {
  const session = getSessionById(sessionId);
  if (!session) return [];
  const context = [];
  let chars = 0, images = 0, pdfs = 0;
  // Earlier uploads go again so follow-ups can ask about them: newest first, within the server's
  // per-request caps, and only what the chosen model can take.
  const keep = (part) =>
    part.type === "image_url" ? selectedIsVision() && ++images <= MAX_UPLOADS : part.type === "file" ? selectedReadsFiles() && ++pdfs <= MAX_UPLOADS : true;
  for (const m of session.messages.slice(-CONTEXT_LIMIT).reverse()) {
    const parts = (uploads.get(m) ?? []).filter(keep);
    chars += m.content.length + parts.reduce((n, p) => n + (p.text?.length ?? 0), 0);
    if (context.length && chars > (canUpload ? CONTEXT_CHARS_UPLOADS : CONTEXT_CHARS)) break;
    context.unshift({ role: m.role, content: parts.length ? [{ type: "text", text: m.content }, ...parts] : m.content });
  }
  const latest = context.at(-1);
  if (screenStream && selectedIsVision() && latest?.role === USER) {
    const shot = { type: "image_url", image_url: { url: await captureScreenFrameDataUrl() } };
    latest.content = Array.isArray(latest.content) ? [...latest.content, shot] : [{ type: "text", text: latest.content }, shot];
  }
  return context;
}

async function respond(sessionId) {
  if (pendingSessionId) return;
  pendingSessionId = sessionId;
  lastError = null;
  updateComposer();
  if (activeSessionId === sessionId) renderMessages();
  try {
    const answer = await requestAssistantResponse(await buildOutboundMessages(sessionId), modelSelector.value);
    pendingSessionId = null;
    addMessageToSession(ASSISTANT, answer, sessionId);
    if (activeSessionId === sessionId) renderMessages({ animateLast: true });
  } catch (error) {
    pendingSessionId = null;
    lastError = { sessionId, message: error instanceof Error ? error.message : "Something went wrong." };
    if (activeSessionId === sessionId) renderMessages();
  } finally {
    pendingSessionId = null;
    updateComposer();
    checkLimits();
  }
}

async function sendMsg() {
  const message = textarea.value.trim();
  const sessionId = activeSessionId;
  if ((!message && !pending.length) || !sessionId || pendingSessionId || uploadProblem() || usedUp()) return;
  lastError = null;
  const files = pending;
  pending = [];
  renderAttachments();
  addMessageToSession(USER, message, sessionId, files);
  textarea.value = "";
  autosize();
  renderMessages({ animateLast: true });
  await respond(sessionId);
}

/* ---- screen sharing ---- */

function ensureCaptureVideo() {
  if (captureVideo) return captureVideo;
  captureVideo = document.createElement("video");
  captureVideo.muted = true;
  captureVideo.autoplay = true;
  captureVideo.playsInline = true;
  return captureVideo;
}

function updateShareUi() {
  const sharing = Boolean(screenStream);
  screenShareBtn.querySelector("span").textContent = sharing ? "Stop sharing" : "Share screen";
  screenShareBtn.classList.toggle("active", sharing);
  screenShareBtn.setAttribute("aria-pressed", String(sharing));
  updateComposer();
  renderAssistantWindow();
}

function stopScreenShare() {
  screenStream?.getTracks().forEach((track) => track.stop());
  screenStream = null;
  screenVideoTrack = null;
  if (captureVideo) captureVideo.srcObject = null;
  updateShareUi();
}

async function startScreenShare() {
  if (screenStream) return true;
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { cursor: "always" }, audio: false });
    const track = stream.getVideoTracks()[0];
    if (!track) throw new Error("No video track in screen stream");
    track.addEventListener("ended", stopScreenShare);
    const video = ensureCaptureVideo();
    video.srcObject = stream;
    await video.play().catch(() => undefined);
    screenStream = stream;
    screenVideoTrack = track;
    // Sharing is pointless with a text-only model: move to the first one that can see.
    const switched = !selectedIsVision();
    if (switched) setModel(visionModel());
    updateShareUi();
    if (switched) composerHint.textContent = `Switched to ${modelSelector.selectedOptions[0].text} so it can see your screen.`;
    return true;
  } catch (error) {
    stopScreenShare();
    // Cancelling the browser's picker isn't an error worth showing.
    if (error?.name !== "NotAllowedError" && error?.name !== "AbortError") {
      composerHint.classList.add("warn");
      composerHint.textContent = `Couldn't share your screen: ${error?.message || "unknown error"}`;
    }
    return false;
  }
}

async function captureScreenFrameDataUrl() {
  if (!screenStream) throw new Error("Screen sharing is not active.");
  const video = ensureCaptureVideo();
  if (!video.videoWidth || !video.videoHeight) {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Timed out waiting for your screen.")), 1500);
      video.addEventListener("loadeddata", () => (clearTimeout(timeout), resolve()), { once: true });
    });
  }
  const scale = Math.min(1, 1280 / video.videoWidth);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Couldn't capture your screen.");
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.82);
}

/* ---- screen assistant popup (Document Picture-in-Picture) ---- */

const PIP_TOKENS = ["--background", "--primary", "--secondary", "--text", "--accent", "--accent-light", "--on-accent", "--hover-danger"];

const PIP_CSS = `
  :root {
    --surface: color-mix(in srgb, var(--text) 5%, transparent);
    --surface-hover: color-mix(in srgb, var(--text) 9%, transparent);
    --line: color-mix(in srgb, var(--text) 10%, transparent);
    --line-strong: color-mix(in srgb, var(--text) 18%, transparent);
    --muted: color-mix(in srgb, var(--text) 62%, transparent);
    --faint: color-mix(in srgb, var(--text) 40%, transparent);
    --danger: var(--hover-danger, #f87171);
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    overflow: hidden;
    background: radial-gradient(120% 80% at 100% 0%, color-mix(in srgb, var(--accent) 12%, transparent), transparent 60%), var(--background);
    color: var(--text);
    font: 13.5px/1.55 Poppins, system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  svg { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  button { font: inherit; color: inherit; cursor: pointer; }
  button:focus-visible { outline: none; box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 35%, transparent); }
  .pip { height: 100%; display: flex; flex-direction: column; }
  header { display: flex; align-items: center; gap: 8px; padding: 10px 10px 10px 14px; border-bottom: 1px solid var(--line); }
  .status { display: flex; align-items: center; gap: 8px; min-width: 0; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--faint); }
  .on .dot { background: #22c55e; box-shadow: 0 0 0 3px color-mix(in srgb, #22c55e 25%, transparent); }
  .spacer { flex: 1; }
  .ghost { height: 28px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: 999px; background: transparent; font-size: 12px; }
  .ghost:hover, .icon:hover { background: var(--surface-hover); }
  .icon { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--muted); }
  .icon svg { width: 15px; height: 15px; }
  .out { flex: 1; min-height: 0; overflow-y: auto; padding: 12px 14px; overflow-wrap: anywhere; }
  .out > :first-child { margin-top: 0; }
  .out > :last-child { margin-bottom: 0; }
  .placeholder { color: var(--faint); }
  .error { color: var(--danger); }
  .out pre { overflow-x: auto; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); }
  .out code { padding: 1px 4px; border-radius: 4px; background: var(--surface-hover); }
  .out pre code { padding: 0; background: none; }
  .out .code-head { margin: 8px 0 -4px; color: var(--muted); font-size: 11px; text-transform: lowercase; }
  .out a { color: var(--accent-light); }
  .typing { display: flex; gap: 5px; padding: 6px 0; }
  .typing span { width: 6px; height: 6px; border-radius: 50%; background: var(--muted); animation: blink 1.2s infinite ease-in-out both; }
  .typing span:nth-child(2) { animation-delay: .15s; }
  .typing span:nth-child(3) { animation-delay: .3s; }
  @keyframes blink { 0%, 80%, 100% { opacity: .25; } 40% { opacity: 1; } }
  form { display: flex; align-items: flex-end; gap: 8px; margin: 0 10px 10px; padding: 6px 6px 6px 12px; border: 1px solid var(--line-strong); border-radius: 18px; background: color-mix(in srgb, var(--primary) 55%, transparent); }
  form:focus-within { border-color: color-mix(in srgb, var(--accent) 70%, transparent); }
  textarea { flex: 1; align-self: center; max-height: 96px; padding: 4px 0; border: 0; background: transparent; color: var(--text); font: inherit; resize: none; outline: none; box-shadow: none; }
  textarea::placeholder { color: var(--faint); }
  textarea::-webkit-scrollbar, .out::-webkit-scrollbar { width: 8px; }
  textarea::-webkit-scrollbar-track, .out::-webkit-scrollbar-track { background: transparent; }
  textarea::-webkit-scrollbar-button, .out::-webkit-scrollbar-button { display: none; }
  textarea::-webkit-scrollbar-thumb, .out::-webkit-scrollbar-thumb { background: var(--line-strong); border: 2px solid transparent; border-radius: 8px; background-clip: content-box; }
  textarea::-webkit-scrollbar-thumb:hover, .out::-webkit-scrollbar-thumb:hover { background-color: var(--faint); }
  .send { display: grid; place-items: center; flex: none; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 50%; background: var(--accent); color: var(--on-accent); }
  .send:disabled { opacity: .35; cursor: default; }
  .send svg { width: 16px; height: 16px; stroke-width: 2.4; }
`;

function getTopLevelSameOriginWindow() {
  try {
    if (window.top && window.top !== window && window.top.location.origin === window.location.origin) return window.top;
  } catch {}
  return window;
}

const waitTwoFrames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

function renderAssistantWindow() {
  if (!assistantSession || assistantSession.window.closed) {
    assistantSession = null;
    return;
  }
  const { window: win, elements } = assistantSession;
  const rootStyle = getComputedStyle(document.documentElement);
  for (const name of PIP_TOKENS) {
    const value = rootStyle.getPropertyValue(name).trim();
    if (value) win.document.documentElement.style.setProperty(name, value);
  }

  const sharing = Boolean(screenStream);
  elements.header.classList.toggle("on", sharing);
  elements.statusText.textContent = sharing ? "Watching your screen" : "Not sharing";
  elements.shareBtn.textContent = sharing ? "Stop" : "Share screen";
  elements.askBtn.disabled = assistantState.isAsking || !elements.input.value.trim();

  const out = elements.outputWrap;
  if (assistantState.isAsking) {
    out.innerHTML = '<div class="typing" aria-label="Thinking"><span></span><span></span><span></span></div>';
  } else if (assistantState.error) {
    out.innerHTML = "";
    const p = win.document.createElement("p");
    p.className = "error";
    p.textContent = assistantState.error;
    out.append(p);
  } else if (assistantState.output) {
    out.innerHTML = renderMarkdown(assistantState.output);
  } else {
    out.innerHTML = `<p class="placeholder">${sharing ? "Ask anything about what's on your screen." : "Share your screen to ask about it."}</p>`;
  }
}

function closeAssistantWindow() {
  try {
    assistantSession?.window.close();
  } catch {}
  assistantSession = null;
}

function buildAssistantMarkup(doc) {
  doc.title = "Shadow AI · Screen";
  const font = doc.createElement("link");
  font.rel = "stylesheet";
  font.href = "https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600&display=swap";
  const style = doc.createElement("style");
  style.textContent = PIP_CSS;
  // The font cipher stores this page's text as Coptic letters that only its own fonts draw as real
  // text (src/server/fontcipher.mjs). The popup is a new document: give it those fonts too.
  const faces = doc.createElement("style");
  faces.textContent = [...document.styleSheets]
    .flatMap((sheet) => {
      try {
        return [...sheet.cssRules].filter((rule) => rule instanceof CSSFontFaceRule);
      } catch {
        return []; // a cross-origin sheet (Google Fonts) can't be read; the popup links that itself
      }
    })
    .map((rule) => rule.cssText.replace(/url\("([^"]+)"\)/g, (m, url) => `url("${new URL(url, rule.parentStyleSheet.href ?? document.baseURI)}")`))
    .join("\n");
  doc.head.append(font, style, faces);
  doc.body.innerHTML = `
    <div class="pip">
      <header id="sa-header">
        <span class="status"><span class="dot"></span><span id="sa-status"></span></span>
        <span class="spacer"></span>
        <button class="ghost" id="sa-share" type="button"></button>
        <button class="icon" id="sa-close" type="button" aria-label="Close">${ICONS.close}</button>
      </header>
      <div class="out" id="sa-output" aria-live="polite"></div>
      <form id="sa-form">
        <textarea id="sa-input" rows="1" maxlength="4000" placeholder="Ask about your screen…" aria-label="Ask about your screen"></textarea>
        <button class="send" id="sa-ask" type="submit" aria-label="Ask">${ICONS.send}</button>
      </form>
    </div>`;
}

async function openAssistantWindow() {
  if (assistantSession && !assistantSession.window.closed) {
    assistantSession.window.focus();
    return;
  }
  const pipApi = getTopLevelSameOriginWindow().documentPictureInPicture;
  let targetWindow = null;
  try {
    targetWindow = await pipApi?.requestWindow({ width: 400, height: 320, disallowReturnToOpener: true, preferInitialWindowPlacement: true });
  } catch {}
  // No popup support (Firefox, Safari): sharing still works from the main chat.
  if (!targetWindow) return;

  const doc = targetWindow.document;
  buildAssistantMarkup(doc);
  const elements = {
    header: doc.getElementById("sa-header"),
    statusText: doc.getElementById("sa-status"),
    input: doc.getElementById("sa-input"),
    shareBtn: doc.getElementById("sa-share"),
    askBtn: doc.getElementById("sa-ask"),
    closeBtn: doc.getElementById("sa-close"),
    outputWrap: doc.getElementById("sa-output"),
  };
  assistantSession = { window: targetWindow, elements };

  elements.shareBtn.addEventListener("click", async () => {
    if (screenStream) stopScreenShare();
    else await startScreenShare();
  });
  const submitAsk = () => {
    const prompt = elements.input.value.trim();
    if (prompt && !assistantState.isAsking) void askFromAssistant(prompt);
  };
  doc.getElementById("sa-form").addEventListener("submit", (event) => {
    event.preventDefault();
    submitAsk();
  });
  elements.input.addEventListener("input", () => {
    elements.input.style.height = "auto";
    elements.input.style.height = `${elements.input.scrollHeight}px`;
    elements.askBtn.disabled = assistantState.isAsking || !elements.input.value.trim();
  });
  elements.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      submitAsk();
    }
  });
  elements.closeBtn.addEventListener("click", () => {
    closeAssistantWindow();
    stopScreenShare();
  });
  targetWindow.addEventListener(
    "pagehide",
    () =>
      setTimeout(() => {
        if (!targetWindow.closed) return;
        assistantSession = null;
        stopScreenShare();
      }, 0),
    { once: true },
  );

  renderAssistantWindow();
  elements.input.focus();
}

async function askFromAssistant(prompt) {
  if (!screenStream) {
    assistantState.error = "Share your screen first.";
    renderAssistantWindow();
    return;
  }
  assistantState.isAsking = true;
  assistantState.error = "";
  renderAssistantWindow();

  const pip = assistantSession?.window;
  // Sharing the whole monitor would capture the popup itself: hide it for the frame.
  const hideDuringCapture = screenVideoTrack?.getSettings?.().displaySurface === "monitor" && pip && !pip.closed;
  try {
    if (hideDuringCapture) {
      pip.document.body.style.visibility = "hidden";
      await waitTwoFrames();
    }
    const imageDataUrl = await captureScreenFrameDataUrl();
    if (hideDuringCapture && !pip.closed) pip.document.body.style.visibility = "visible";

    assistantState.output = await requestAssistantResponse(
      [{ role: USER, content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: imageDataUrl } }] }],
      visionModel(), // the popup always needs one that can see
    );
    if (assistantSession) assistantSession.elements.input.value = "";
  } catch (error) {
    assistantState.output = "";
    assistantState.error = error instanceof Error ? error.message : "Couldn't ask about your screen.";
  } finally {
    if (pip && !pip.closed) pip.document.body.style.visibility = "visible";
    assistantState.isAsking = false;
    renderAssistantWindow();
  }
}

/* ---- start ---- */

async function init() {
  // Ask the browser not to evict Shadow's storage (chats, settings) under disk pressure.
  navigator.storage?.persist?.().catch(() => {});
  sessions = await loadSessions();
  if (sessions.length === 0) sessions = [createSession()];
  activeSessionId = newestFirst()[0].id;

  let savedModel = null;
  try {
    savedModel = localStorage.getItem(MODEL_KEY);
  } catch {} // blocked storage: the default model
  if (modelOptions().some((o) => o.value === savedModel)) modelSelector.value = savedModel;
  initModelPicker();

  renderChatList();
  renderMessages();
  updateShareUi();

  sendBtn.addEventListener("click", () => void sendMsg());
  textarea.addEventListener("input", () => {
    autosize();
    updateComposer();
  });
  textarea.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !(event.shiftKey || event.ctrlKey || event.altKey) && !event.isComposing) {
      event.preventDefault();
      void sendMsg();
    }
  });
  screenShareBtn.addEventListener("click", async () => {
    if (screenStream) return stopScreenShare();
    if (await startScreenShare()) await openAssistantWindow();
  });
  attachBtn.addEventListener("click", () => {
    if (canUpload) attachInput.click();
    else void offerPremium("files", { heading: "Attach files with Shadow Plus or Premium", text: "Images, PDFs and text files, right in your message." });
  });
  // Back from getting a bigger plan, or a new day has started.
  const again = async () => {
    if (document.hidden || pendingSessionId || tier === "premium" || !offered) return;
    const before = tier;
    csrfToken = (await getCsrfToken()) ?? csrfToken;
    if (tier !== before) {
      hideOffer();
      closed.clear();
      checkLimits();
    }
  };
  window.addEventListener("focus", again);
  document.addEventListener("visibilitychange", again);
  attachInput.addEventListener("change", async () => {
    const files = [...attachInput.files];
    attachInput.value = ""; // picking the same file again still fires change
    await addUploads(files);
    textarea.focus();
  });
  newChatBtn.addEventListener("click", createAndSwitchSession);
  chatSearch.addEventListener("input", renderChatList);
  window.addEventListener("pagehide", () => {
    if (saveTimer) persistSessions(true);
    closeAssistantWindow();
    stopScreenShare();
  });

  csrfToken = await getCsrfToken();
  textarea.focus();
}

void init();
