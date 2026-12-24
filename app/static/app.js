/* Storage moved from the old name to Zynk. Copy each saved value across once, so nobody is signed out
   and no chats are lost. This runs before social.js reads any key. */
(function migrateStorage() {
  try {
    const old = Object.keys(localStorage).filter((k) => k.startsWith("jarvisbot."));
    for (const key of old) {
      const fresh = "zynk." + key.slice("jarvisbot.".length);
      if (localStorage.getItem(fresh) === null) localStorage.setItem(fresh, localStorage.getItem(key));
      localStorage.removeItem(key);
    }
  } catch (_) { /* storage blocked: nothing to move */ }
})();
/* Zynk chat front end. Chats, ideas, usage, look settings and photos are stored in this browser (localStorage). */

(() => {
  const STORAGE_KEY = "zynk.state.v1";
  const THEME_KEY = "zynk.theme";
  const LOOK_KEY = "zynk.look.v1";
  const BOT_NAME = "zynk_ai"; // the chat is named after the bot, not after the conversation
  const API_CHAT = "/chat";
  const ACCOUNTS_KEY = "zynk.accounts"; // accounts signed in on this device: [{id, username, name, token}]
  const ACTIVE_KEY = "zynk.active";     // id of the account in use ("" when none)
  const GUEST_KEY = "zynk.guest";       // set when the user chose to continue without an account
  const MAX_HISTORY = 40; // messages sent to the server per request
  const MAX_TEXT = 8000;  // the server accepts at most this many characters per message

  // Colours the user can change in Settings, and the CSS variable each one sets.
  const DEFAULT_LOOK = {
    header: "#1e1b4b",
    bubbleOut: "#caf5be",
    bubbleIn: "#ffffff",
    accent: "#7c5cff",
    chatBg: "#efeae2",
  };
  const LOOK_VARS = {
    header: "--header",
    bubbleOut: "--bubble-out",
    bubbleIn: "--bubble-in",
    accent: "--accent",
    chatBg: "--chat-bg",
  };
  const LOOK_LABELS = {
    header: "Header colour",
    bubbleOut: "Your message colour",
    bubbleIn: "zynk_ai message colour",
    accent: "Buttons and accent",
    chatBg: "Chat wallpaper colour",
  };

  // "create a picture of a fox", "draw me a sunset", "generate an image of ..."
  const PICTURE_REQUEST = /^\s*(?:please\s+)?(?:create|draw|generate|make|paint)\s+(?:me\s+)?(?:a|an|some)?\s*(?:picture|image|photo|drawing|painting|illustration)s?\s+(?:of|showing|with)?\s*(.+)$/i;

  // ---------- Accounts (several per device; each has its own chats and memory) ----------

  function readAccounts() {
    try {
      const list = JSON.parse(localStorage.getItem(ACCOUNTS_KEY));
      return Array.isArray(list) ? list : [];
    } catch (_) {
      return [];
    }
  }

  function writeAccounts(list) {
    try { localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list)); } catch (_) { /* storage blocked */ }
  }

  function activeAccountId() {
    try { return localStorage.getItem(ACTIVE_KEY) || ""; } catch (_) { return ""; }
  }

  function setActiveAccountId(id) {
    try {
      if (id) localStorage.setItem(ACTIVE_KEY, id);
      else localStorage.removeItem(ACTIVE_KEY);
    } catch (_) { /* storage blocked */ }
  }

  function currentAccount() {
    const id = activeAccountId();
    return readAccounts().find((a) => a.id === id) || null;
  }

  // Each account keeps its own chats on this device. Guests use the original key.
  function stateKey() {
    const account = currentAccount();
    return account ? `${STORAGE_KEY}:${account.id}` : STORAGE_KEY;
  }

  function authHeaders() {
    const account = currentAccount();
    return account ? { Authorization: `Bearer ${account.token}` } : {};
  }

  // ---------- State ----------

  const uid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

  function freshChat() {
    return { id: uid(), title: "New chat", createdAt: Date.now(), messages: [] };
  }

  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(stateKey()));
      if (saved && Array.isArray(saved.chats) && saved.chats.length) {
        saved.ideas = Array.isArray(saved.ideas) ? saved.ideas : [];
        saved.allowance = Number(saved.allowance) || 0;
        saved.calls = Array.isArray(saved.calls) ? saved.calls : [];
        return saved;
      }
    } catch (_) { /* fall through to a fresh state */ }
    const chat = freshChat();
    return { chats: [chat], activeId: chat.id, ideas: [], allowance: 0, usage: null, calls: [] };
  }

  let state = loadState();

  // Photos are stored as small thumbnails. If storage is full, drop the photos and keep the text.
  function stripPhotos() {
    for (const chat of state.chats) {
      for (const msg of chat.messages) {
        if (msg.image && msg.image.startsWith("data:")) delete msg.image;
      }
    }
  }

  function saveState() {
    try {
      localStorage.setItem(stateKey(), JSON.stringify(state));
    } catch (_) {
      stripPhotos();
      try {
        localStorage.setItem(stateKey(), JSON.stringify(state));
      } catch (_) { /* storage blocked; the chat still works for this visit */ }
    }
  }

  const activeChat = () => state.chats.find((c) => c.id === state.activeId) || state.chats[0];

  // Sending indicator per chat, so switching chats mid-reply is safe.
  const pending = new Set();

  // A photo chosen but not sent yet: { thumb, full } as JPEG data URLs.
  let pendingPhoto = null;
  // Reply target chosen with Reply; the next message quotes it.
  let pendingReply = null;
  const EMOJIS = ["😀","😂","😍","😊","😎","🤔","👍","🙏","🔥","❤️","🎉","😢","😮","👏","🙌","💯","✅","🤝","😅","😴","🥳","💡","📌","🚀"];
  const REPLY_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5V20"/></svg>';
  const PLAY_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
  const PAUSE_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>';
  const MENU_ICONS = {
    reply: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5V20"/></svg>',
    copy: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
    save: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z"/></svg>',
    react: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4 4 0 0 0 7 0"/><path d="M9 9.5h.01M15 9.5h.01"/></svg>',
  };
  // Hold a message for half a second to open its options; a moving finger or a short tap does not.
  function attachHoldMenu(node, msg, chat) {
    let timer = null;
    let fired = false;
    let sx = 0;
    let sy = 0;
    const cancel = () => { clearTimeout(timer); timer = null; };
    node.style.webkitTouchCallout = "none";
    node.addEventListener("pointerdown", (e) => {
      fired = false;
      sx = e.clientX;
      sy = e.clientY;
      cancel();
      timer = setTimeout(() => { timer = null; fired = true; openMsgMenu(msg, chat); }, 500);
    });
    node.addEventListener("pointermove", (e) => { if (timer && Math.hypot(e.clientX - sx, e.clientY - sy) > 8) cancel(); });
    node.addEventListener("pointerup", cancel);
    node.addEventListener("pointercancel", cancel);
    node.addEventListener("contextmenu", (e) => e.preventDefault());
    node.addEventListener("click", (e) => { if (fired) { fired = false; e.stopPropagation(); e.preventDefault(); } }, true);
  }

  function closeMsgMenu() {
    document.querySelectorAll("#msg-menu").forEach((node) => node.remove());
  }

  // Popup over the blurred chat: Reply, Copy, Save idea, React, Cancel
  function openMsgMenu(msg, chat) {
    closeMsgMenu();
    const finish = (action) => () => { closeMsgMenu(); action(); };
    const menuItem = (label, icon, action) => {
      const button = el("button", { class: "msg-menu-item", type: "button" });
      button.innerHTML = icon;
      button.append(el("span", { text: label }));
      button.addEventListener("click", finish(action));
      return button;
    };
    const items = [menuItem("Reply", MENU_ICONS.reply, () => { pendingReply = msg; renderReplyBar(); input.focus(); })];
    if (msg.content && !msg.audio) {
      items.push(menuItem("Copy", MENU_ICONS.copy, () => navigator.clipboard?.writeText(msg.content)));
      const saved = state.ideas.some((i) => i.text === msg.content);
      items.push(menuItem(saved ? "Saved" : "Save idea", MENU_ICONS.save, () => {
        if (saved) return;
        state.ideas.unshift({ id: uid(), text: msg.content, from: msg.role === "user" ? "You" : "zynk_ai", chat: chat.title, time: Date.now() });
        saveState();
        renderAll();
      }));
    }
    const liked = !!(msg.reactions && msg.reactions["👍"]);
    items.push(menuItem(liked ? "Remove reaction" : "React", MENU_ICONS.react, () => {
      msg.reactions = msg.reactions || {};
      if (msg.reactions["👍"]) delete msg.reactions["👍"]; else msg.reactions["👍"] = 1;
      saveState();
      renderAll();
    }));
    const cancel = el("button", { class: "msg-menu-cancel", type: "button", text: "Cancel" });
    cancel.addEventListener("click", closeMsgMenu);
    const card = el("div", { class: "msg-menu", role: "dialog", "aria-label": "Message options" }, [
      el("div", { class: "msg-menu-preview", text: msgSnippet(msg) }),
      el("div", { class: "msg-menu-list" }, items),
      cancel,
    ]);
    const wrap = el("div", { class: "msg-menu-wrap", id: "msg-menu" }, [card]);
    wrap.addEventListener("click", (e) => { if (e.target === wrap) closeMsgMenu(); });
    document.body.append(wrap);
  }

  function msgSnippet(m) {
    if (!m) return "";
    if (m.audio) return "Voice message";
    if (m.image && !m.content) return "Photo";
    return (m.content || "").slice(0, 80);
  }
  function replyInfo(m) {
    return m ? { name: m.role === "user" ? "You" : "zynk_ai", snip: msgSnippet(m) } : undefined;
  }
  function notice(text) {
    const note = el("div", { class: "zy-toast", role: "status", text });
    document.body.append(note);
    setTimeout(() => note.remove(), 2600);
  }

  // ---------- Look (colours) ----------

  function loadLook() {
    try {
      const value = JSON.parse(localStorage.getItem(LOOK_KEY));
      return value && typeof value === "object" ? value : {};
    } catch (_) {
      return {};
    }
  }

  let look = loadLook();

  function saveLook(value) {
    try {
      localStorage.setItem(LOOK_KEY, JSON.stringify(value));
    } catch (_) { /* ignore: colours simply reset on next visit */ }
  }

  // Dark text on light header colours, white text on dark ones.
  function readableOn(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance > 0.6 ? "#14121f" : "#ffffff";
  }

  // Colours come from the app icon (indigo). They are not set by the user, so text colour never changes.
  function applyLook() {
    const style = document.documentElement.style;
    for (const cssVar of Object.values(LOOK_VARS)) style.removeProperty(cssVar);
    for (const cssVar of ["--header-text", "--bubble-out-text", "--bubble-in-text"]) style.removeProperty(cssVar);
  }

  // ---------- Elements ----------

  const $ = (id) => document.getElementById(id);
  const app = $("app");
  const chatList = $("chat-list");
  const messagesEl = $("messages");
  const input = $("input");
  // Zynk drafts: unsent text is kept per chat and shown in the chat list as "Draft:".
  const ZYNK_DRAFTS = "zynk.drafts";
  const draftMap = () => { try { return JSON.parse(localStorage.getItem(ZYNK_DRAFTS) || "{}") || {}; } catch (_) { return {}; } };
  const zynkDraft = (id) => draftMap()["zynk:" + id] || "";
  function saveZynkDraft(id, text) {
    const map = draftMap();
    if (text && text.trim()) map["zynk:" + id] = text; else delete map["zynk:" + id];
    try { localStorage.setItem(ZYNK_DRAFTS, JSON.stringify(map)); } catch (_) { /* storage blocked */ }
  }
  input.addEventListener("input", () => { if (state.activeId) saveZynkDraft(state.activeId, input.value); });
  const sendBtn = $("send-btn");
  const searchEl = $("search");
  const menu = $("menu");
  const chatNameEl = $("chat-name");
  const chatStatusEl = $("chat-status");
  const sheet = $("sheet");
  const sheetTitle = $("sheet-title");
  const sheetBody = $("sheet-body");
  const attachBar = $("attach-bar");
  const attachThumb = $("attach-thumb");
  const fileCamera = $("file-camera");
  const attachBtn = $("attach-btn");
  const fileGallery = $("file-gallery");

  // ---------- Helpers ----------

  function formatTime(ts) {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function dayLabel(ts) {
    const d = new Date(ts);
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);
    if (d.toDateString() === today.toDateString()) return "Today";
    if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
    return d.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
  }

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else node.setAttribute(k, v);
    }
    for (const child of children) node.append(child);
    return node;
  }

  function previewOf(chat) {
    const last = chat.messages[chat.messages.length - 1];
    if (!last) return "No messages yet";
    const prefix = last.role === "user" ? "You: " : "";
    return prefix + (last.content || "Photo").replace(/\s+/g, " ").slice(0, 60);
  }

  // Token usage for today, kept in this browser. Resets when the date changes.
  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  function usageToday() {
    const day = todayKey();
    if (!state.usage || state.usage.day !== day) {
      state.usage = { day, tokens: 0, requests: 0, models: {} };
    }
    state.usage.models = state.usage.models || {};
    return state.usage;
  }

  // Pictures are made by Pollinations: no key needed, free, limited per visitor.
  function pictureUrl(prompt) {
    const seed = Math.floor(Math.random() * 1000000);
    return `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=768&height=768&seed=${seed}`;
  }

  // Shrink a picture file to a JPEG data URL no bigger than maxSide pixels.
  function compressImage(file, maxSide, quality) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("That file is not a picture Zynk can read."));
      };
      img.src = url;
    });
  }

  // ---------- Rendering: sidebar ----------

  function renderList() {
    const query = searchEl.value.trim().toLowerCase();
    chatList.innerHTML = "";

    const visible = state.chats
      .filter((c) =>
        !query ||
        c.title.toLowerCase().includes(query) ||
        c.messages.some((m) => m.content.toLowerCase().includes(query))
      )
      .sort((a, b) => lastActivity(b) - lastActivity(a));

    if (!visible.length) {
      chatList.append(el("li", { class: "empty-list", text: "No chats found" }));
      return;
    }

    for (const chat of visible) {
      const typing = pending.has(chat.id);
      const unread = chat.unread || 0;
      const side = el("div", { class: "chat-side" }, [
        el("span", { class: "time", text: formatTime(lastActivity(chat)) }),
        ...(unread > 0 ? [el("span", { class: "soc-badge", text: unread > 99 ? "99+" : String(unread) })] : []),
      ]);
      const draft = zynkDraft(chat.id);
      const preview = typing
        ? el("div", { class: "preview" }, [el("span", { class: "typing-bubble soc-row-typing", "aria-label": "Typing" }, [el("i"), el("i"), el("i")])])
        : draft
          ? el("div", { class: "preview" }, [el("span", { class: "soc-draft", text: "Draft: " + draft })])
          : el("div", { class: "preview", text: previewOf(chat) });
      const item = el("li", {
        class: "chat-item" + (chat.id === state.activeId ? " active" : "") + (unread > 0 ? " unseen" : ""),
        "data-id": chat.id,
      }, [
        el("div", { class: "avatar avatar-bot", text: "J" }),
        el("div", { class: "meta" }, [
          el("div", { class: "row" }, [el("span", { class: "title" }, [
            el("span", { text: BOT_NAME }),
            el("span", { class: "soc-pin", "aria-label": "Pinned", html: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4h6l-1 5 3 3v1H7v-1l3-3z"/><path d="M12 13v7"/></svg>' }),
          ]), side]),
          preview,
        ]),
      ]);
      item.addEventListener("click", () => openChat(chat.id));
      chatList.append(item);
    }
  }

  function lastActivity(chat) {
    const last = chat.messages[chat.messages.length - 1];
    return last ? last.time : chat.createdAt;
  }

  // ---------- Rendering: messages ----------

  function renderHeader() {
    const chat = activeChat();
    chatNameEl.textContent = BOT_NAME;
    const aiBadge = $("ai-badge");
    if (aiBadge) aiBadge.hidden = false;
    chatStatusEl.textContent = pending.has(chat.id) ? "typing…" : "online";
  }

  // `force` scrolls to the newest message (used when the user sends). Otherwise the
  // list keeps the user's place, unless they were already at the bottom.
  function renderMessages(force = false) {
    const chat = activeChat();
    const previousTop = messagesEl.scrollTop;
    const wasNearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 80;
    messagesEl.innerHTML = "";

    if (!chat.messages.length) {
      messagesEl.append(el("div", {
        class: "welcome",
        text: "Messages with Zynk are saved in this browser. Say hello, send a photo with +, or ask for a picture.",
      }));
    }

    let lastDay = "";
    chat.messages.forEach((msg, index) => {
      const day = dayLabel(msg.time);
      if (day !== lastDay) {
        messagesEl.append(el("div", { class: "date-chip", text: day }));
        lastDay = day;
      }
      messagesEl.append(renderBubble(msg, chat, index));
    });

    if (pending.has(chat.id)) {
      messagesEl.append(el("div", { class: "msg-row in" }, [
        el("div", { class: "bubble" }, [
          el("div", { class: "typing" }, [el("span"), el("span"), el("span")]),
        ]),
      ]));
    }

    if (force || wasNearBottom) messagesEl.scrollTop = messagesEl.scrollHeight;
    else messagesEl.scrollTop = previousTop;
  }

  function voiceNote(msg) {
    const secs = msg.secs || 1;
    const audio = new Audio(msg.audio);
    const playBtn = el("button", { class: "voice-play", type: "button", "aria-label": "Play voice note" });
    playBtn.innerHTML = PLAY_ICON;
    audio.addEventListener("ended", () => { playBtn.innerHTML = PLAY_ICON; });
    playBtn.addEventListener("click", () => {
      if (audio.paused) { audio.play().catch(() => notice("This voice note could not play.")); playBtn.innerHTML = PAUSE_ICON; }
      else { audio.pause(); playBtn.innerHTML = PLAY_ICON; }
    });
    const bars = el("div", { class: "voice-bars" });
    for (let i = 0; i < 28; i++) {
      const bar = el("i");
      bar.style.height = (4 + Math.round(Math.abs(Math.sin(i * 1.7 + secs)) * 16)) + "px";
      bars.append(bar);
    }
    const label = Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0");
    return el("div", { class: "voice" }, [playBtn, bars, el("span", { class: "voice-time", text: label })]);
  }

  function renderReplyBar() {
    const bar = $("reply-bar");
    bar.hidden = !pendingReply;
    if (pendingReply) {
      $("reply-bar-name").textContent = pendingReply.role === "user" ? "You" : "zynk_ai";
      $("reply-bar-snip").textContent = msgSnippet(pendingReply);
    }
  }

  function renderBubble(msg, chat, index) {
    const isUser = msg.role === "user";
    const rowClass = "msg-row " + (isUser ? "out" : "in") + (msg.error ? " error" : "");

    const footerParts = [el("span", { text: formatTime(msg.time) })];
    if (isUser && msg.error) {
      footerParts.push(el("span", { class: "ticks", text: "!" }));
    } else if (isUser) {
      const read = msg.status === "read";
      footerParts.push(el("span", {
        class: "ticks" + (read ? " read" : ""),
        text: read ? "✓✓" : "✓",
      }));
    }

    const bubbleChildren = [];

    if (msg.replyTo) {
      const arrow = el("span", { class: "quote-arrow" });
      arrow.innerHTML = REPLY_ICON;
      bubbleChildren.push(el("div", { class: "quote" }, [
        arrow,
        el("div", { class: "quote-body" }, [
          el("b", { text: msg.replyTo.name }),
          el("span", { text: msg.replyTo.snip }),
        ]),
      ]));
    }

    if (msg.audio) bubbleChildren.push(voiceNote(msg));

    if (msg.image) {
      const photo = el("img", { class: "photo", src: msg.image, alt: isUser ? "Your photo" : "Picture" });
      photo.addEventListener("error", () => {
        photo.replaceWith(el("div", { class: "photo-fail", text: "This picture could not load. Try again." }));
      });
      bubbleChildren.push(photo);
    }

    if (msg.content) bubbleChildren.push(el("div", { class: "text", text: msg.content }));
    bubbleChildren.push(el("div", { class: "footer" }, footerParts));

    if (msg.error) {
      bubbleChildren.push(el("div", { class: "error-text", text: msg.error }));
      bubbleChildren.push(el("button", { class: "retry-btn", text: "Retry" }));
    }

    const bubble = el("div", { class: "bubble" }, bubbleChildren);
    if (!msg.error) attachHoldMenu(bubble, msg, chat);
    const reactions = msg.reactions ? Object.entries(msg.reactions).filter(([, n]) => n > 0) : [];
    // The bubble and its reaction pill stack in one column, so the pill sits under the bubble
    const column = [bubble];
    if (reactions.length) {
      column.push(el("div", { class: "reactions" }, reactions.map(([emoji, n]) =>
        el("span", { class: "reaction", text: n > 1 ? emoji + " " + n : emoji }))));
    }
    const row = el("div", { class: rowClass }, [el("div", { class: "bubble-col" }, column)]);

    // Double-tap a message to react with a thumbs up (tap again to take it back).
    bubble.addEventListener("dblclick", () => {
      if (msg.error) return;
      msg.reactions = msg.reactions || {};
      const count = msg.reactions["👍"] ? 0 : 1;
      if (count) msg.reactions["👍"] = 1; else delete msg.reactions["👍"];
      saveState();
      renderAll();
    });

    row.querySelector('[data-act="reply"]')?.addEventListener("click", () => {
      pendingReply = msg;
      renderReplyBar();
      input.focus();
    });

    row.querySelector('[data-act="copy"]')?.addEventListener("click", () => {
      navigator.clipboard?.writeText(msg.content);
    });

    row.querySelector('[data-act="save"]')?.addEventListener("click", () => {
      if (!msg.content || state.ideas.some((i) => i.text === msg.content)) return;
      state.ideas.unshift({
        id: uid(),
        text: msg.content,
        from: isUser ? "You" : "zynk_ai",
        chat: chat.title,
        time: Date.now(),
      });
      saveState();
      renderAll();
    });

    const retry = row.querySelector(".retry-btn");
    if (retry) {
      retry.addEventListener("click", () => {
        // Drop the failed message and resend its text (and photo, if it had one).
        const failed = chat.messages.splice(index, 1)[0];
        saveState();
        input.value = failed.content;
        if (failed.image && failed.image.startsWith("data:")) pendingPhoto = { thumb: failed.image, full: failed.image };
        renderAttachBar();
        send();
      });
    }

    return row;
  }

  function renderAll(force = false) {
    renderList();
    renderHeader();
    renderMessages(force);
  }

  // Shows the chosen photo above the composer until it is sent or removed.
  function renderAttachBar() {
    attachBar.hidden = !pendingPhoto;
    attachThumb.src = pendingPhoto ? pendingPhoto.thumb : "";
  }

  // ---------- Greetings ----------

  // Zynk addresses people by their account name.
  function displayName(account) {
    return account && account.name ? account.name : "";
  }

  function greetingText(date, account) {
    const hour = date.getHours();
    const who = displayName(account);
    let hi;
    let line;
    if (hour >= 5 && hour < 12) {
      hi = "Good morning";
      line = "Hope you slept well. What's on your mind today?";
    } else if (hour >= 12 && hour < 17) {
      hi = "Good afternoon";
      line = "How's your day going so far?";
    } else if (hour >= 17 && hour < 21) {
      hi = "Good evening";
      line = "How was your day? I'm all ears.";
    } else {
      hi = "Hey";
      line = "Still up? I'm glad you came by. What's on your mind?";
    }
    return `${hi}${who ? ", " + who : ""}! ${line}`;
  }

  // An empty chat greets you the moment it opens. The greeting is saved like any other message.
  function greetIfEmpty(chat) {
    if (!chat || chat.messages.length) return;
    chat.messages.push({
      id: uid(),
      role: "assistant",
      content: greetingText(new Date(), currentAccount()),
      time: Date.now(),
      greeting: true, // so a guest's greeting can be replaced by a personal one after sign-in
    });
    saveState();
  }

  // ---------- Actions ----------

  function openChat(id) {
    state.activeId = id;
    input.value = zynkDraft(id); // the unsent text waiting in this chat
    const opened = state.chats.find((c) => c.id === id);
    if (opened) opened.unread = 0; // the replies are read now
    saveState();
    app.classList.add("show-chat");
    greetIfEmpty(activeChat());
    renderAll(true);
    input.focus();
  }

  function newChat() {
    const chat = freshChat();
    state.chats.unshift(chat);
    state.activeId = chat.id;
    saveState();
    app.classList.add("show-chat");
    greetIfEmpty(chat);
    renderAll(true);
    input.focus();
  }

  // Adds a picture made from a prompt. No model call: the image comes straight from Pollinations.
  function sendPicture(userText, prompt) {
    const chat = activeChat();
    chat.messages.push({ id: uid(), role: "user", content: userText, time: Date.now(), status: "read" });
    chat.messages.push({
      id: uid(),
      role: "assistant",
      content: `Here is your picture of ${prompt}.`,
      image: pictureUrl(prompt),
      time: Date.now(),
    });
    if (chat.title === "New chat") chat.title = prompt.slice(0, 32);
    saveState();
    renderAll(true);
    respond(`Here is your picture of ${prompt}.`);
  }

  // Short excerpts from the three most recently active other chats, sent with each request.
  // The custom instructions from zynk_ai Settings go with every chat request on this device
  function withCustomPrompt(text) {
    let prompt = "";
    try { prompt = (localStorage.getItem("zynk.prompt") || "").trim(); } catch (_) { /* storage blocked */ }
    return [prompt ? "Custom instructions from the user: " + prompt : "", text].filter(Boolean).join("\n\n");
  }

  // Voice replies: when the voice setting is on, each reply is read aloud on this device
  function speakReply(text) {
    let on = false;
    try { on = localStorage.getItem("zynk.voice") === "on"; } catch (_) { /* storage blocked */ }
    if (!on || !text || !("speechSynthesis" in window)) return;
    try {
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
    } catch (_) { /* speech is not available here */ }
  }

  function buildRecall(current) {
    const lastTime = (c) => (c.messages.length ? c.messages[c.messages.length - 1].time || 0 : 0);
    const others = state.chats
      .filter((c) => c.id !== current.id && c.messages.some((m) => !m.error && m.content))
      .sort((a, b) => lastTime(b) - lastTime(a))
      .slice(0, 3);
    const lines = [];
    for (const chat of others) {
      lines.push(`Chat "${chat.title}":`);
      chat.messages
        .filter((m) => !m.error && m.content)
        .slice(-4)
        .forEach((m) => lines.push(`- ${m.role === "user" ? "User" : "zynk_ai"}: ${m.content.slice(0, 200)}`));
    }
    return lines.join("\n").slice(0, 3500) || null;
  }

  async function send() {
    const text = input.value.trim();
    const photo = pendingPhoto;
    if (!text && !photo) return;

    const chat = activeChat();
    if (pending.has(chat.id)) return;

    input.value = "";
    saveZynkDraft(chat.id, "");
    autoGrow();
    pendingPhoto = null;
    renderAttachBar();
    const replyTo = replyInfo(pendingReply);
    pendingReply = null;
    renderReplyBar();

    // "create a picture of a fox" is answered with a picture, not a model reply.
    const request = !photo && text.match(PICTURE_REQUEST);
    if (request) {
      sendPicture(text, request[1].replace(/\s+/g, " ").trim());
      return;
    }

    // Photo-only messages keep empty text in the chat; the model is asked to describe it.
    const userMsg = {
      id: uid(),
      role: "user",
      content: text,
      time: Date.now(),
      status: "sent",
      image: photo ? photo.thumb : undefined,
      replyTo,
    };
    chat.messages.push(userMsg);
    if (chat.title === "New chat") chat.title = (text || "Photo").slice(0, 32);
    pending.add(chat.id);
    saveState();
    renderAll(true);

    const history = chat.messages
      .filter((m) => !m.error && !m.audio)
      .slice(-MAX_HISTORY)
      .map(({ role, content }) => ({ role, content: (content || "Photo").slice(0, MAX_TEXT) }));

    if (photo) {
      const last = history[history.length - 1];
      last.content = text || "Describe this picture.";
      last.image = photo.full;
    }

    // Give up after 30 seconds so the user sees an error and can retry, instead of waiting forever.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);

    try {
      const response = await fetch(API_CHAT, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ messages: history, context: withCustomPrompt(buildRecall(chat)), chat_id: chat.id }),
        signal: controller.signal,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        // FastAPI sends a list of problems for bad requests; show them as readable text.
        const detail = typeof data.detail === "string"
          ? data.detail
          : Array.isArray(data.detail)
            ? data.detail.map((d) => `${(d.loc || []).slice(-1)[0] || "request"}: ${d.msg}`).join("; ")
            : null;
        throw new Error(detail || `Server error ${response.status}`);
      }

      userMsg.status = "read";
      chat.messages.push({ id: uid(), role: "assistant", content: data.reply, time: Date.now() });
      if (chat.id !== state.activeId || document.hidden) chat.unread = (chat.unread || 0) + 1;
      respond(data.reply);
      speakReply(data.reply);
      notifyIfAway(data.reply);

      const usage = usageToday();
      usage.requests += 1;
      if (typeof data.tokens === "number") usage.tokens += data.tokens;
      if (data.model) usage.models[data.model] = (usage.models[data.model] || 0) + 1;
    } catch (err) {
      // Keep the user's message and mark it as failed so they can retry it.
      userMsg.error = err.name === "AbortError"
        ? "No reply after 30 seconds. Tap Retry."
        : String(err.message || err);
      respond("Sorry, I could not reply. Please try again.");
    } finally {
      clearTimeout(timer);
      pending.delete(chat.id);
      saveState();
      renderAll(false);
    }
  }

  function autoGrow() {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 140) + "px";
  }

  // Called when the camera or gallery picker returns a file.
  async function onPhotoChosen(file) {
    if (!file) return;
    attachBtn.classList.add("busy"); // the camera button pulses while the photo is prepared
    try {
      const full = await compressImage(file, 1024, 0.8);
      const thumb = await compressImage(file, 360, 0.7);
      pendingPhoto = { full, thumb };
      renderAttachBar();
    } catch (err) {
      alert(err.message);
    } finally {
      attachBtn.classList.remove("busy");
      fileCamera.value = "";
      fileGallery.value = "";
    }
  }

  // ---------- Sheets: settings, dashboard, saved ideas, add photo, create picture ----------

  // The sheet's top button: "×" closes it; "‹" goes back to the screen that opened it (for example Profile).
  let sheetBackFn = null;
  function paintSheetClose() {
    const b = $("sheet-close");
    if (!b) return;
    // A back arrow when the sheet returns to the page under it; a × only when it simply closes
    b.dataset.mode = sheetBackFn ? "back" : "close";
    b.innerHTML = sheetBackFn
      ? '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>'
      : '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
    b.setAttribute("aria-label", sheetBackFn ? "Back" : "Close");
    b.title = sheetBackFn ? "Back" : "Close";
  }
  window.zynkSetSheetBack = (fn) => { sheetBackFn = typeof fn === "function" ? fn : null; paintSheetClose(); };

  function openSheet(title, build) {
    sheetBackFn = null;
    paintSheetClose();
    sheetTitle.textContent = title;
    sheetBody.innerHTML = "";
    build(sheetBody);
    sheet.hidden = false;
  }

  function closeSheet() {
    sheetBackFn = null;
    paintSheetClose();
    sheet.hidden = true;
    sheetBody.innerHTML = "";
  }

  function statCard(label, value) {
    return el("div", { class: "stat" }, [
      el("div", { class: "stat-label", text: label }),
      el("div", { class: "stat-value", text: value }),
    ]);
  }

  const fmt = (n) => Number(n).toLocaleString();

  // A titled block inside the Settings sheet.
  function sectionBox(title, parent) {
    const box = el("div", { class: "settings-section" });
    box.append(el("h3", { class: "section-title", text: title }));
    parent.append(box);
    return box;
  }

  function currentTheme() {
    return document.documentElement.getAttribute("data-theme") || "light";
  }

  function themeLabel() {
    return currentTheme() === "dark" ? "Switch to light mode" : "Switch to dark mode";
  }

  // Token usage for today, shown at the top of Settings.
  function buildDashboard(body) {
    const usage = usageToday();
    const allowance = state.allowance;
    const left = allowance ? Math.max(allowance - usage.tokens, 0) : null;
    const percent = allowance ? Math.min(100, Math.round((usage.tokens / allowance) * 100)) : 0;

    body.append(
      statCard("Used today", `${fmt(usage.tokens)} tokens`),
      statCard("Requests today", fmt(usage.requests)),
      statCard("Daily allowance", allowance ? `${fmt(allowance)} tokens` : "Not set. Add it below"),
      statCard("Left today", left === null ? "Not set" : `${fmt(left)} tokens`),
    );

    if (allowance) {
      const fill = el("div", { class: "bar-fill" });
      fill.style.width = percent + "%";
      body.append(el("div", { class: "bar" }, [fill]));
    }

    const models = Object.entries(usage.models || {});
    body.append(el("p", {
      class: "muted small",
      text: models.length
        ? "Models used today: " + models.map(([name, n]) => `${name} (${n})`).join(", ")
        : "No replies yet today.",
    }));

    const callsToday = state.calls.filter((c) => c.at >= new Date().setHours(0, 0, 0, 0));
    body.append(statCard("Voice calls today", fmt(callsToday.length)));
    if (state.calls.length) {
      body.append(el("p", {
        class: "muted small",
        text: "Recent calls: " + state.calls.slice(0, 5).map((c) =>
          `${new Date(c.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}, ` +
          `${formatCallTime(c.seconds * 1000)}, ${c.turns} ${c.turns === 1 ? "turn" : "turns"}`
        ).join(" · "),
      }));
    }

    body.append(el("p", {
      class: "muted small",
      text: "Groq does not tell Zynk how much credit you have left, so these numbers count what " +
        "this browser has used. Set your daily allowance from your Groq plan below, and check " +
        "your real balance at console.groq.com.",
    }));
  }

  // Saved ideas list, shown inside the Settings sheet.
  function renderIdeas(container) {
    container.querySelectorAll(".idea, .muted-note").forEach((node) => node.remove());

    if (!state.ideas.length) {
      container.append(el("p", { class: "muted small muted-note", text: "Nothing saved yet. Tap \"Save idea\" under any message." }));
      return;
    }

    for (const idea of state.ideas) {
      const copy = el("button", { class: "act-btn", type: "button", text: "Copy" });
      copy.addEventListener("click", () => navigator.clipboard?.writeText(idea.text));

      const remove = el("button", { class: "act-btn danger", type: "button", text: "Delete" });
      remove.addEventListener("click", () => {
        state.ideas = state.ideas.filter((i) => i.id !== idea.id);
        saveState();
        renderIdeas(container);
      });

      container.append(el("div", { class: "idea" }, [
        el("div", { class: "idea-text", text: idea.text }),
        el("div", {
          class: "idea-meta muted small",
          text: `${idea.from} · ${idea.chat} · ${new Date(idea.time).toLocaleString()}`,
        }),
        el("div", { class: "actions" }, [copy, remove]),
      ]));
    }
  }

  // The settings body. Profile shows the same settings, so this builds into any container.
  // Settings hold three things only: chat layout, font size and the chat wallpaper (added by social.js).
  function buildSettings(body) {
    const layoutBox = sectionBox("Chat layout", body);
    layoutBox.append(el("p", { class: "soc-note", text: "Comfortable spaces messages out. Compact fits more messages on the screen." }));
    const layoutRow = el("div", { class: "theme-choice", role: "group", "aria-label": "Chat layout" });
    const paintLayout = () => {
      const now = chatLayout();
      layoutRow.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.choice === now)));
    };
    [["comfortable", "Comfortable"], ["compact", "Compact"]].forEach(([value, label]) => {
      const b = el("button", { type: "button", class: "theme-choice-btn", text: label });
      b.dataset.choice = value;
      b.addEventListener("click", () => { setChatLayout(value); paintLayout(); });
      layoutRow.append(b);
    });
    paintLayout();
    layoutBox.append(layoutRow);

    const colourBox = sectionBox("Bubble colour", body);
    colourBox.append(el("p", { class: "soc-note", text: "Colour of your messages. The text turns black or white so it stays readable." }));
    const swatches = el("div", { class: "swatch-row", role: "group", "aria-label": "Bubble colour" });
    const paintSwatches = () => {
      const now = chatColour();
      swatches.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.choice === now)));
    };
    CHAT_COLOURS.forEach((option) => {
      const b = el("button", { type: "button", class: "swatch", "aria-label": option.name, title: option.name });
      b.dataset.choice = option.name;
      b.style.background = option.value;
      b.addEventListener("click", () => { setChatColour(option.name); paintSwatches(); });
      swatches.append(b);
    });
    paintSwatches();
    colourBox.append(swatches);

    const fontBox = sectionBox("Font size", body);
    fontBox.append(el("p", { class: "soc-note", text: "Size of the message text in chats. It changes straight away." }));
    const readout = el("p", { class: "soc-note", text: `${chatFontSize()} px` });
    const range = el("input", { type: "range", min: "14", max: "20", step: "1", value: String(chatFontSize()), "aria-label": "Font size" });
    range.addEventListener("input", () => {
      setChatFontSize(Number(range.value));
      readout.textContent = `${range.value} px`;
    });
    fontBox.append(range, readout);
  }

  // Settings only open from inside a chat. The sheet also gets the chat wallpaper picker (social.js listens for this).
  function openSettings() {
    openSheet("Settings", (body) => window.dispatchEvent(new CustomEvent("zynk:settings-into", { detail: body })));
  }

  // Profile asks for the settings to be drawn inside its own sheet.
  window.addEventListener("zynk:settings-into", (event) => {
    if (event.detail) buildSettings(event.detail);
  });

  // ---------- Notifications ----------
  // A notification is shown when a reply arrives while the app is in the background.
  const NOTIFY_KEY = "zynk.notify";

  function notificationsOn() {
    try {
      return localStorage.getItem(NOTIFY_KEY) === "on" &&
        "Notification" in window && Notification.permission === "granted";
    } catch (_) {
      return false;
    }
  }

  // A phone notification is sent only when the app is in the background. There is no in-app drop-down.
  async function notifyIfAway(text) {
    if (!document.hidden) return;
    if (!notificationsOn()) return;
    try {
      const reg = await navigator.serviceWorker.ready;
      await reg.showNotification("Zynk", {
        body: text.slice(0, 140),
        icon: "/static/icon.svg",
        tag: "zynk-reply",
      });
    } catch (_) { /* notifications blocked or unsupported: the reply is still in the chat */ }
  }

  function renderNotifications(container) {
    const supported = "Notification" in window && "serviceWorker" in navigator;
    container.append(el("p", {
      class: "muted small",
      text: "On iPhone, first add Zynk to your Home Screen (Share, then Add to Home Screen). " +
        "Then turn this on. You'll get a notification when a reply arrives while the app is in the background.",
    }));
    const btn = el("button", { class: "secondary-btn", type: "button" });
    const note = el("p", { class: "muted small" });
    const refresh = () => {
      if (!supported) {
        btn.textContent = "Not supported in this browser";
        btn.disabled = true;
      } else if (notificationsOn()) {
        btn.textContent = "Turn notifications off";
      } else {
        btn.textContent = "Turn notifications on";
      }
      note.textContent = supported && Notification.permission === "denied"
        ? "Notifications are blocked. Allow them in your phone's settings for Zynk."
        : "";
    };
    btn.addEventListener("click", async () => {
      try {
        if (notificationsOn()) {
          localStorage.removeItem(NOTIFY_KEY);
        } else {
          const permission = Notification.permission === "granted"
            ? "granted"
            : await Notification.requestPermission();
          if (permission === "granted") {
            localStorage.setItem(NOTIFY_KEY, "on");
            window.dispatchEvent(new Event("zynk-notify-on"));
          }
        }
      } catch (_) { /* storage or permission unavailable */ }
      refresh();
    });
    refresh();
    container.append(btn, note);
  }

  // ---------- Sign in and switching accounts ----------

  const authEl = $("auth");
  const authForm = $("auth-form");
  const authErr = $("auth-error");
  const authSubmit = $("auth-submit");
  let authMode = "signin";

  function setAuthMode(mode) {
    authMode = mode;
    $("auth-tab-in").classList.toggle("active", mode === "signin");
    $("auth-tab-up").classList.toggle("active", mode === "signup");
    $("auth-name-row").hidden = mode !== "signup";
    $("auth-submit").textContent = mode === "signup" ? "Create account" : "Sign in";
    $("auth-pass").autocomplete = mode === "signup" ? "new-password" : "current-password";
    authErr.textContent = "";
  }

  function showAuth(mode = "signin") {
    setAuthMode(mode);
    authEl.hidden = false;
    setTimeout(() => $("auth-user").focus(), 50);
  }

  function hideAuth() {
    authEl.hidden = true;
  }

  // Makes an account the one in use. A first account on a device takes over the guest chats already there.
  function useAccount(account) {
    const wasGuest = !currentAccount();
    saveState();
    const others = readAccounts().filter((a) => a.id !== account.id);
    writeAccounts([...others, account]);
    try { localStorage.removeItem(GUEST_KEY); } catch (_) { /* storage blocked */ }
    if (wasGuest) {
      const key = `${STORAGE_KEY}:${account.id}`;
      // Keep the guest's chats, but drop their generic greetings so the account gets its own.
      const carried = {
        ...state,
        chats: state.chats.map((c) => ({ ...c, messages: c.messages.filter((m) => !m.greeting) })),
      };
      try {
        if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(carried));
      } catch (_) { /* storage blocked: the account starts with a fresh chat */ }
    }
    switchAccount(account.id);
  }

  function switchAccount(id) {
    saveState();
    setActiveAccountId(id);
    state = loadState();
    app.classList.remove("show-chat");
    greetIfEmpty(activeChat());
    renderAll(true);
    window.dispatchEvent(new Event("zynk-account-changed"));
  }

  // Drops an account from this device. Its chats stay in storage, and the server keeps the account.
  function forgetAccountHere(id) {
    saveState();
    // Chat copies kept on this device for that account are removed when it leaves.
    try { for (const key of Object.keys(localStorage)) if (key.startsWith("zynk.") && key.endsWith(`:${id}`)) localStorage.removeItem(key); } catch (_) { /* storage blocked */ }
    writeAccounts(readAccounts().filter((a) => a.id !== id));
    if (activeAccountId() === id) setActiveAccountId("");
    state = loadState();
    window.dispatchEvent(new Event("zynk-account-changed"));
  }

  function skipAuth() {
    if (!currentAccount()) {
      try { localStorage.setItem(GUEST_KEY, "1"); } catch (_) { /* storage blocked */ }
      greetIfEmpty(activeChat());
      renderAll(true);
    }
    hideAuth();
  }

  async function submitAuth(e) {
    e.preventDefault();
    authErr.textContent = "";
    authSubmit.disabled = true;
    const username = $("auth-user").value.trim();
    const password = $("auth-pass").value;
    const name = $("auth-name").value.trim();
    try {
      const response = await fetch(authMode === "signup" ? "/auth/signup" : "/auth/signin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(authMode === "signup" ? { username, password, name } : { username, password }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof data.detail === "string" ? data.detail : "Something went wrong. Try again.");
      }
      useAccount({
        id: String(data.account.id),
        username: data.account.username,
        name: data.account.name,
        token: data.token,
      });
      authForm.reset();
      hideAuth();
    } catch (err) {
      authErr.textContent = err.message || "Could not reach Zynk. Check your connection.";
    } finally {
      authSubmit.disabled = false;
    }
  }

  // ---------- Forgotten password: a 6-digit code is emailed, then a new password is set ----------

  const resetForm = $("reset-form");
  const resetErr = $("reset-error");
  const resetSubmit = $("reset-submit");
  const RESET_EMAIL_NOTE = "Enter the Gmail address your account was made with. We will email you a 6-digit code.";
  const RESET_CODE_NOTE = "Check your Gmail for the 6-digit code. It works for 10 minutes. Then choose a new password of at least 8 characters.";
  let resetStage = "email";
  let resetHidden = null;

  function showResetStage(stage) {
    resetStage = stage;
    const codeStep = stage === "code";
    $("reset-step2").hidden = !codeStep;
    $("reset-code").required = codeStep;
    $("reset-pass").required = codeStep;
    $("reset-email").readOnly = codeStep;
    $("reset-resend").hidden = !codeStep;
    $("reset-note").textContent = codeStep ? RESET_CODE_NOTE : RESET_EMAIL_NOTE;
    resetSubmit.textContent = codeStep ? "Reset password" : "Send code";
    resetErr.textContent = "";
  }

  function openReset() {
    const hideIds = ["auth-form", "auth-forgot", "auth-skip", "google-slot", "auth-or"];
    resetHidden = hideIds.map((id) => [id, $(id).hidden]);
    hideIds.forEach((id) => { $(id).hidden = true; });
    document.querySelector(".auth-tabs").hidden = true;
    resetForm.hidden = false;
    $("reset-email").value = $("auth-user").value.trim();
    showResetStage("email");
    setTimeout(() => $("reset-email").focus(), 50);
  }

  function closeReset() {
    if (resetHidden) resetHidden.forEach(([id, was]) => { $(id).hidden = was; });
    resetHidden = null;
    document.querySelector(".auth-tabs").hidden = false;
    resetForm.hidden = true;
    resetForm.reset();
    showResetStage("email");
  }

  async function postReset(path, body) {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(typeof data.detail === "string" ? data.detail : "Something went wrong. Try again.");
    }
    return data;
  }

  async function submitReset(e) {
    e.preventDefault();
    resetErr.textContent = "";
    resetSubmit.disabled = true;
    try {
      const email = $("reset-email").value.trim();
      if (resetStage === "email") {
        // Same reply whether or not the address has an account, so the form does not reveal who is registered.
        await postReset("/auth/reset/request", { email });
        showResetStage("code");
        setTimeout(() => $("reset-code").focus(), 50);
      } else {
        const data = await postReset("/auth/reset/confirm", {
          email,
          code: $("reset-code").value.trim(),
          password: $("reset-pass").value,
        });
        closeReset();
        useAccount({
          id: String(data.account.id),
          username: data.account.username,
          name: data.account.name,
          token: data.token,
        });
        hideAuth();
      }
    } catch (err) {
      resetErr.textContent = err.message || "Could not reach Zynk. Check your connection.";
    } finally {
      resetSubmit.disabled = false;
    }
  }

  async function resendReset() {
    resetErr.textContent = "";
    try {
      await postReset("/auth/reset/request", { email: $("reset-email").value.trim() });
      $("reset-note").textContent = "If that address has an account, a new code is on its way.";
    } catch (err) {
      resetErr.textContent = err.message;
    }
  }

  $("auth-forgot").addEventListener("click", openReset);
  $("reset-back").addEventListener("click", closeReset);
  $("reset-resend").addEventListener("click", resendReset);
  resetForm.addEventListener("submit", submitReset);

  // Loading screen: it stays up for at least 5 seconds so the name animation can play, then fades out.
  const SPLASH_MIN_MS = 5000;
  const splash = document.getElementById("splash");
  const splashShownAt = Date.now();
  function splashProgress(fraction) {
    try { if (splash) splash.style.setProperty("--p", String(fraction)); } catch (_) { /* ignore */ }
  }
  function hideSplash() {
    if (!splash) return;
    const wait = Math.max(0, SPLASH_MIN_MS - (Date.now() - splashShownAt));
    setTimeout(() => {
      splash.classList.add("splash-done");
      splash.addEventListener("animationend", () => splash.remove(), { once: true });
    }, wait);
  }

  // On load: check the saved account is still valid, or ask the user to sign in.
  async function startUp() {
    splashProgress(0.3);
    const account = currentAccount();
    if (account) {
      try {
        const response = await fetch("/auth/me", { headers: authHeaders(), signal: AbortSignal.timeout(8000) });
        if (response.status === 401) {
          forgetAccountHere(account.id);
        } else if (response.ok) {
          const data = await response.json();
          const fresh = { ...account, name: data.account.name, username: data.account.username };
          writeAccounts(readAccounts().map((a) => (a.id === account.id ? fresh : a)));
        }
      } catch (_) { /* offline: keep the account and carry on */ }
    }
    splashProgress(0.7);
    if (!currentAccount()) {
      let guest = false;
      try { guest = localStorage.getItem(GUEST_KEY) === "1"; } catch (_) { /* storage blocked */ }
      if (!guest) {
        showAuth("signin"); // greet after sign-in, once the name is known
        return;
      }
    }
    greetIfEmpty(activeChat());
    renderAll(true);
  }

  // ---------- Sign in with Google ----------

  let googleLoading = null;

  function loadGoogle() {
    if (!googleLoading) {
      googleLoading = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://accounts.google.com/gsi/client";
        script.async = true;
        script.onload = () => resolve(window.google);
        script.onerror = () => reject(new Error("Google sign-in could not load."));
        document.head.append(script);
      });
    }
    return googleLoading;
  }

  // Draws the Google button when the server has a client ID. Otherwise the button stays hidden.
  async function setUpGoogle() {
    const slot = $("google-slot");
    const or = $("auth-or");
    const hide = () => { slot.hidden = true; or.hidden = true; };
    try {
      const response = await fetch("/auth/config");
      const config = await response.json();
      if (!config.google_client_id) return hide();
      const google = await loadGoogle();
      google.accounts.id.initialize({ client_id: config.google_client_id, callback: handleGoogle });
      slot.innerHTML = "";
      google.accounts.id.renderButton(slot, { theme: "outline", size: "large", width: 300, text: "continue_with" });
      slot.hidden = false;
      or.hidden = false;
    } catch (_) {
      hide();
    }
  }

  async function handleGoogle(response) {
    authErr.textContent = "";
    try {
      const result = await fetch("/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential: response.credential }),
      });
      const data = await result.json().catch(() => ({}));
      if (!result.ok) {
        throw new Error(typeof data.detail === "string" ? data.detail : "Google sign-in failed. Try again.");
      }
      useAccount({
        id: String(data.account.id),
        username: data.account.username,
        name: data.account.name,
        token: data.token,
      });
      hideAuth();
    } catch (err) {
      authErr.textContent = err.message;
    }
  }

  // Settings: switch between accounts on this device, add one, or sign out of this one.
  function renderAccounts(container) {
    const accounts = readAccounts();
    const active = currentAccount();
    if (!accounts.length) {
      container.append(el("p", {
        class: "muted small",
        text: "No account yet. Sign in to keep your chats and memories, and to switch between accounts.",
      }));
    }
    for (const account of accounts) {
      const isActive = !!active && active.id === account.id;
      const row = el("button", { class: "account-row" + (isActive ? " current" : ""), type: "button" }, [
        el("span", { class: "account-avatar", text: (account.name || account.username)[0].toUpperCase() }),
        el("span", { class: "account-name", text: account.name || account.username }),
        el("span", { class: "muted small", text: "@" + account.username }),
        el("span", { class: "account-check", text: isActive ? "✓" : "" }),
      ]);
      row.addEventListener("click", () => {
        if (!isActive) {
          switchAccount(account.id);
          closeSheet();
        }
      });
      container.append(row);
    }
    const add = el("button", { class: "secondary-btn", type: "button", text: "Add or switch account" });
    add.addEventListener("click", () => {
      closeSheet();
      showAuth("signin");
    });
    container.append(add);
    if (active) {
      const out = el("button", { class: "secondary-btn", type: "button", text: "Log out" });
      out.addEventListener("click", async () => {
        try { await fetch("/auth/signout", { method: "POST", headers: authHeaders() }); } catch (_) { /* offline */ }
        forgetAccountHere(active.id);
        closeSheet();
        const next = readAccounts()[0];
        if (next) switchAccount(next.id);
        else showAuth("signin");
      });
      container.append(out);
    }
  }

  // Log out of the account on this phone. Profile > Account & Security uses this.
  window.zynkLogout = async () => {
    const active = currentAccount();
    if (!active) { showAuth("signin"); return; }
    try { await fetch("/auth/signout", { method: "POST", headers: authHeaders() }); } catch (_) { /* offline: still log out here */ }
    forgetAccountHere(active.id);
    closeSheet();
    const next = readAccounts()[0];
    if (next) switchAccount(next.id);
    else showAuth("signin");
  };

  // Facts Zynk remembers about you, from the server. Each one can be forgotten.
  async function renderMemory(container) {
    if (!currentAccount()) {
      container.append(el("p", { class: "muted small", text: "Sign in and Zynk will remember things about you." }));
      return;
    }
    const note = el("p", { class: "muted small", text: "Loading…" });
    container.append(note);
    let data;
    try {
      const response = await fetch("/memory", { headers: authHeaders() });
      if (!response.ok) throw new Error();
      data = await response.json();
    } catch (_) {
      note.textContent = "Memory is not available right now.";
      return;
    }
    note.remove();
    if (!data.enabled) {
      container.append(el("p", { class: "muted small", text: "Memory is off. Add a database to turn it on." }));
      return;
    }
    if (!data.facts.length) {
      container.append(el("p", { class: "muted small", text: "Nothing yet. Tell Zynk about yourself and it will remember." }));
      return;
    }
    const list = el("ul", { class: "memory-list" });
    for (const item of data.facts) {
      const forget = el("button", { class: "link-btn", type: "button", text: "Forget" });
      forget.addEventListener("click", async () => {
        try {
          await fetch(`/memory/${item.id}`, { method: "DELETE", headers: authHeaders() });
          li.remove();
        } catch (_) { forget.textContent = "Try again"; }
      });
      const li = el("li", { class: "memory-item" }, [el("span", { text: item.fact }), forget]);
      list.append(li);
    }
    container.append(list);
    const clearAll = el("button", { class: "secondary-btn", type: "button", text: "Forget everything" });
    clearAll.addEventListener("click", async () => {
      if (!confirm("Forget everything Zynk remembers about you?")) return;
      try {
        await fetch("/memory", { method: "DELETE", headers: authHeaders() });
        list.remove();
        clearAll.remove();
      } catch (_) { clearAll.textContent = "Try again"; }
    });
    container.append(clearAll);
  }

  // The "+" button: take a photo, choose one, or create a picture.
  // Camera pop-up: a small glass card with icons and a close button. Shared with the chat pages.
  const POP_ICONS = {
    camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
    photo: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-8 8"/>',
    sparkle: '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
  };
  const popSvg = (name, size) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${POP_ICONS[name]}</svg>`;

  function closeCameraPopup() {
    const old = document.getElementById("cam-pop");
    if (old) old.remove();
  }

  // items: [{ label, icon: "camera" | "photo" | "sparkle", onClick }]
  function openCameraPopup(items) {
    closeCameraPopup();
    const close = () => closeCameraPopup();
    const x = el("button", { class: "cam-pop-x", type: "button", "aria-label": "Close" });
    x.innerHTML = popSvg("close", 18);
    x.addEventListener("click", close);
    const rows = items.map((item) => {
      const icon = el("span", { class: "cam-pop-icon" });
      icon.innerHTML = popSvg(item.icon, 22);
      const row = el("button", { class: "cam-pop-item", type: "button" }, [icon, el("span", { text: item.label })]);
      row.addEventListener("click", () => { close(); item.onClick(); });
      return row;
    });
    const pop = el("div", { class: "cam-pop", role: "dialog", "aria-modal": "true", "aria-label": "Camera" }, [
      el("div", { class: "cam-pop-head" }, [el("h2", { text: "Camera" }), x]),
      el("div", { class: "cam-pop-list" }, rows),
    ]);
    const wrap = el("div", { class: "cam-pop-wrap", id: "cam-pop" }, [pop]);
    wrap.addEventListener("click", (e) => { if (e.target === wrap) close(); });
    document.body.append(wrap);
  }
  window.openCameraPopup = openCameraPopup;

  function openAddSheet() {
    openCameraPopup([
      { label: "Take photo", icon: "camera", onClick: () => fileCamera.click() },
      { label: "Choose photo", icon: "photo", onClick: () => fileGallery.click() },
      { label: "Create picture", icon: "sparkle", onClick: () => openCreatePicture() },
    ]);
  }

  function openCreatePicture() {
    openSheet("Create picture", (body) => {
      const prompt = el("textarea", {
        class: "prompt-input",
        rows: "3",
        placeholder: "Describe the picture, e.g. a red fox in snowy mountains, digital art",
      });
      const go = el("button", { class: "primary-btn", type: "button", text: "Create" });

      go.addEventListener("click", () => {
        const text = prompt.value.trim();
        if (!text) return;
        closeSheet();
        sendPicture(`Create a picture of ${text}`, text.replace(/\s+/g, " "));
      });

      body.append(prompt, el("div", { class: "form-buttons" }, [go]));
      prompt.focus();
    });
  }

  // ---------- Menu actions ----------

  function toggleMenu(force) {
    menu.hidden = force === undefined ? !menu.hidden : !force;
  }

  function handleMenuAction(action) {
    const chat = activeChat();
    toggleMenu(false);

    if (action === "rename") {
      const name = prompt("Chat name", chat.title);
      if (name && name.trim()) chat.title = name.trim().slice(0, 60);
    } else if (action === "clear") {
      if (confirm("Clear all messages in this chat?")) chat.messages = [];
    } else if (action === "delete") {
      if (!confirm("Delete this chat permanently?")) return;
      state.chats = state.chats.filter((c) => c.id !== chat.id);
      if (!state.chats.length) state.chats.push(freshChat());
      state.activeId = state.chats[0].id;
      app.classList.remove("show-chat");
    } else if (action === "export") {
      const lines = chat.messages.map((m) =>
        `[${new Date(m.time).toLocaleString()}] ${m.role === "user" ? "You" : "zynk_ai"}: ${m.content || "[photo]"}`
      );
      const blob = new Blob([lines.join("\n")], { type: "text/plain" });
      const a = el("a", { href: URL.createObjectURL(blob), download: `${chat.title}.txt` });
      document.body.append(a);
      a.click();
      a.remove();
      return;
    }

    saveState();
    renderAll(true);
  }

  // ---------- Theme ----------

  // Three choices: "light", "dark" or "system" (follow the device). The page always carries
  // data-theme set to light or dark, so every rule follows it. "system" re-checks when the device changes.
  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  function themeChoice() {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      return saved === "light" || saved === "dark" ? saved : "system";
    } catch (_) {
      return "system";
    }
  }
  // Chat layout (comfortable or compact) and font size: the only two things about chats users can change.
  const LAYOUT_KEY = "zynk.chatLayout";
  const FONT_KEY = "zynk.chatFont";
  function chatLayout() {
    try { return localStorage.getItem(LAYOUT_KEY) === "compact" ? "compact" : "comfortable"; } catch (_) { return "comfortable"; }
  }
  function setChatLayout(value) {
    document.documentElement.setAttribute("data-chat-layout", value);
    try { localStorage.setItem(LAYOUT_KEY, value); } catch (_) { /* storage blocked */ }
  }
  // The only colour users can change: the colour of their own chat bubbles. Each option sets its own text colour.
  const CHAT_COLOURS = [
    { name: "Navy", value: "#2f4bc4", text: "#ffffff" },
    { name: "Teal", value: "#0d9488", text: "#ffffff" },
    { name: "Rose", value: "#e11d48", text: "#ffffff" },
    { name: "Amber", value: "#f59e0b", text: "#1f1300" },
    { name: "Slate", value: "#475569", text: "#ffffff" },
  ];
  const CHAT_COLOUR_KEY = "zynk.chatColour";
  function chatColour() {
    try { return localStorage.getItem(CHAT_COLOUR_KEY) || "Navy"; } catch (_) { return "Navy"; }
  }
  function setChatColour(name) {
    const option = CHAT_COLOURS.find((c) => c.name === name) || CHAT_COLOURS[0];
    const style = document.documentElement.style;
    style.setProperty("--bubble-out", option.value);
    // The text colour is worked out from the bubble colour, so text stays readable whatever colour is picked.
    style.setProperty("--bubble-out-text", readableOn(option.value));
    try { localStorage.setItem(CHAT_COLOUR_KEY, option.name); } catch (_) { /* storage blocked */ }
  }
  function chatFontSize() {
    try { const n = Number(localStorage.getItem(FONT_KEY)); return n >= 14 && n <= 20 ? n : 16; } catch (_) { return 16; }
  }
  function setChatFontSize(n) {
    document.documentElement.style.setProperty("--chat-font", `${n}px`);
    try { localStorage.setItem(FONT_KEY, String(n)); } catch (_) { /* storage blocked */ }
  }

  function applyTheme(choice) {
    const resolved = choice === "light" || choice === "dark" ? choice : (darkQuery.matches ? "dark" : "light");
    document.documentElement.setAttribute("data-theme", resolved);
    document.documentElement.setAttribute("data-theme-choice", choice);
    // The phone's status bar takes the same colour as the theme.
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", "#0b1230");
    try {
      localStorage.setItem(THEME_KEY, choice);
    } catch (_) { /* ignore */ }
  }
  const onDeviceThemeChange = () => { if (themeChoice() === "system") applyTheme("system"); };
  if (darkQuery.addEventListener) darkQuery.addEventListener("change", onDeviceThemeChange);
  else if (darkQuery.addListener) darkQuery.addListener(onDeviceThemeChange);

  // ---------- Voice call ----------
  // Speech in and out uses the browser's built-in speech tools, so no extra key is needed.
  // Works best in Safari on iPhone and in Chrome.

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const SpeechOut = window.speechSynthesis && window.SpeechSynthesisUtterance;

  const callEl = $("call");
  const callTimeEl = $("call-time");
  const callStatusEl = $("call-status");
  const callLinesEl = $("call-lines");
  const muteBtn = $("call-mute");

  // phase: "idle" | "listening" | "thinking" | "speaking"
  const call = {
    active: false,
    muted: false,
    phase: "idle",
    you: "",
    recognizer: null,
    timer: null,
    startedAt: 0,
    turns: 0,
    utterance: null,
    speakId: 0, // changes on every reply or interruption, so stale audio is ignored
  };

  function formatCallTime(ms) {
    const total = Math.floor(ms / 1000);
    const m = String(Math.floor(total / 60)).padStart(2, "0");
    const s = String(total % 60).padStart(2, "0");
    return `${m}:${s}`;
  }

  function setCallStatus(text) {
    callStatusEl.textContent = text;
  }

  function showCallLines(you, reply) {
    callLinesEl.innerHTML = "";
    if (you) callLinesEl.append(el("p", { class: "call-you", text: you }));
    if (reply) callLinesEl.append(el("p", { class: "call-reply", text: reply }));
  }

  function setSpeaking(on) {
    callEl.classList.toggle("speaking", on);
  }

  function stopListening() {
    call.phase = "idle";
    try {
      call.recognizer?.stop();
    } catch (_) { /* already stopped */ }
  }

  function startListening() {
    if (!call.active || call.muted || call.phase === "speaking" || call.phase === "thinking") return;
    if (!SpeechRec) {
      setCallStatus("Voice needs Safari or Chrome. You can still type.");
      return;
    }

    if (!call.recognizer) {
      const recognizer = new SpeechRec();
      recognizer.lang = "en-US";
      recognizer.continuous = false;
      recognizer.interimResults = false;
      recognizer.maxAlternatives = 1;

      recognizer.onresult = (e) => {
        const text = Array.from(e.results).map((r) => r[0].transcript).join(" ").trim();
        if (!text) return;
        call.phase = "thinking";
        call.you = text;
        call.turns += 1;
        setCallStatus("Thinking…");
        showCallLines(text, "");
        // The spoken words go through the same path as typed ones, so they appear in the chat too.
        input.value = text;
        send();
      };

      recognizer.onerror = (e) => {
        if (e.error === "not-allowed" || e.error === "service-not-allowed") {
          call.phase = "idle";
          setCallStatus("Microphone is blocked. Allow it in your browser settings.");
        }
      };

      recognizer.onend = () => {
        // Keep listening after silence, but never while Zynk is thinking or speaking.
        if (call.phase === "listening" && call.active && !call.muted) {
          setTimeout(startListening, 300);
        }
      };

      call.recognizer = recognizer;
    }

    call.phase = "listening";
    setCallStatus("Listening…");
    try {
      call.recognizer.start();
    } catch (_) { /* already running */ }
  }

  // One audio element is reused for every ElevenLabs reply. It is unlocked by the tap that starts
  // the call, because iPhone Safari only allows audio to play after a tap.
  const voiceAudio = new Audio();

  // A tiny silent WAV, played once on the call-start tap to unlock voiceAudio.
  function silentWav() {
    const rate = 8000, samples = 800;
    const buf = new ArrayBuffer(44 + samples);
    const v = new DataView(buf);
    const text = (offset, s) => [...s].forEach((c, i) => v.setUint8(offset + i, c.charCodeAt(0)));
    text(0, "RIFF"); v.setUint32(4, 36 + samples, true); text(8, "WAVE");
    text(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
    text(36, "data"); v.setUint32(40, samples, true);
    for (let i = 0; i < samples; i++) v.setUint8(44 + i, 128);
    return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
  }

  function stopVoice() {
    voiceAudio.onended = null;
    voiceAudio.onerror = null;
    try { voiceAudio.pause(); } catch (_) { /* nothing playing */ }
    if (SpeechOut) {
      try { speechSynthesis.cancel(); } catch (_) { /* speech unavailable */ }
    }
  }

  // The phone's built-in voice, used when ElevenLabs is not set up.
  function speakWithPhoneVoice(text, done) {
    if (!SpeechOut) {
      setCallStatus("Reply is in the chat.");
      done();
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "en-US";
    utterance.rate = 1;
    utterance.onend = done;
    utterance.onerror = done;
    call.utterance = utterance; // hold a reference so the browser does not drop it mid-sentence
    try {
      speechSynthesis.cancel();
      speechSynthesis.speak(utterance);
    } catch (_) {
      done(); // speech failed: carry on with the reply shown in the call screen
    }
  }

  // Asks the server for ElevenLabs audio. Falls back to the phone's voice if that is not available.
  async function speakAloud(text, done, token) {
    try {
      const response = await fetch("/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!response.ok) throw new Error("voice unavailable");
      const blob = await response.blob();
      if (token !== call.speakId) return; // interrupted while the audio was loading
      const url = URL.createObjectURL(blob);
      voiceAudio.onended = () => { URL.revokeObjectURL(url); done(); };
      voiceAudio.onerror = () => { URL.revokeObjectURL(url); speakWithPhoneVoice(text, done); };
      voiceAudio.src = url;
      await voiceAudio.play();
    } catch (_) {
      if (token === call.speakId) speakWithPhoneVoice(text, done);
    }
  }

  // Speaks a reply aloud, then goes back to listening.
  function respond(text) {
    if (!call.active) return;
    stopListening();
    stopVoice();
    showCallLines(call.you, text);

    call.phase = "speaking";
    setCallStatus("Speaking…");
    setSpeaking(true);

    const token = ++call.speakId;
    const done = () => {
      if (token !== call.speakId) return; // a newer reply or an interruption has taken over
      setSpeaking(false);
      call.phase = "idle";
      if (!call.active) return;
      if (call.muted) setCallStatus("Muted");
      else startListening();
    };
    speakAloud(text, done, token);
  }

  function startCall() {
    if (call.active) return;
    call.active = true;
    call.muted = false;
    call.you = "";
    call.turns = 0;
    call.startedAt = Date.now();

    // Unlock audio on this tap (see voiceAudio above).
    voiceAudio.src = silentWav();
    voiceAudio.play().catch(() => { /* the phone voice still works */ });

    muteBtn.setAttribute("aria-pressed", "false");
    muteBtn.querySelector(".label").textContent = "Mute";
    callTimeEl.textContent = "00:00";
    clearInterval(call.timer);
    call.timer = setInterval(() => {
      callTimeEl.textContent = formatCallTime(Date.now() - call.startedAt);
    }, 1000);

    callEl.hidden = false;
    showCallLines("", "");
    // Greeting from the tap itself, which lets the browser start speaking on iPhone.
    respond("Hi, I'm listening. What can I do for you?");
  }

  function endCall() {
    if (!call.active) return;
    call.active = false;
    call.speakId++;
    stopListening();
    setSpeaking(false);
    stopVoice();
    clearInterval(call.timer);
    callEl.hidden = true;

    // Keep a short log of each call for the dashboard.
    state.calls.unshift({
      at: call.startedAt,
      seconds: Math.round((Date.now() - call.startedAt) / 1000),
      turns: call.turns,
    });
    state.calls = state.calls.slice(0, 50);
    saveState();
  }

  // Tapping the avatar while Zynk is speaking stops it and listens again.
  function interruptSpeech() {
    if (!call.active || call.phase !== "speaking") return;
    call.speakId++;
    stopVoice();
    setSpeaking(false);
    call.phase = "idle";
    if (call.muted) setCallStatus("Muted");
    else startListening();
  }

  function toggleMute() {
    call.muted = !call.muted;
    muteBtn.setAttribute("aria-pressed", String(call.muted));
    muteBtn.querySelector(".label").textContent = call.muted ? "Unmute" : "Mute";
    if (call.muted) {
      if (call.phase === "listening") stopListening();
      setCallStatus("Muted");
    } else if (call.phase === "idle") {
      startListening();
    }
  }

  // ---------- Wiring ----------

  sendBtn.addEventListener("click", send);

  $("reply-cancel").addEventListener("click", () => { pendingReply = null; renderReplyBar(); });

  // Emoji tray: tap an emoji to put it at the cursor
  const EMOJI_MORE = ["😃","😄","😁","😆","🤣","🙂","😉","😇","🥰","😘","😋","😜","🤪","🤗","🤭","🤫","🫡","🤨","😐","😌","😔","😴","😷","🤒","🥵","🥶","🥺","😎","🤓","🧐","😕","😟","😮","😲","😳","😭","😱","😖","😤","😡","🤬","😈","💀","🤡","👻","👽","🤖","🙈","👌","✌️","🤞","🤟","🤙","👋","🫶","🧡","💛","💚","💙","💜","🖤","💔","✨","⭐","🎂","🎁","✅","❌","⚡","🌟","💪","🍕","🍔","🍟","🍰","☕","🍺","🌙","☀️","🌧️","🌈","🐶","🐱","🦁","🌹","🌸"];
  const tray = $("emoji-tray");
  $("emoji-btn").addEventListener("click", () => {
    if (!tray.childElementCount) {
      [...EMOJIS, ...EMOJI_MORE].forEach((emoji) => {
        const pick = el("button", { class: "emoji-pick", type: "button", text: emoji, "aria-label": "Insert " + emoji });
        pick.addEventListener("click", () => {
          const start = input.selectionStart ?? input.value.length;
          const end = input.selectionEnd ?? start;
          input.value = input.value.slice(0, start) + emoji + input.value.slice(end);
          input.selectionStart = input.selectionEnd = start + emoji.length;
          input.focus();
          autoGrow();
        });
        tray.append(pick);
      });
    }
    tray.hidden = !tray.hidden;
  });

  // Voice note, WhatsApp style: press and hold the mic to record, let go to send.
  // Slide left to cancel. While recording, the message field is replaced by the recording bar.
  let recorder = null;
  let recChunks = [];
  let recStart = 0;
  let recCancelled = false;
  let recTimer = null;
  let recDownX = 0;
  let holding = false;
  const micBtn = $("mic-btn");
  const recBar = $("rec-bar");
  const recTime = $("rec-time");
  const composerEl = document.querySelector(".composer");
  const clock = (secs) => Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0");
  function setRecording(on) {
    composerEl.classList.toggle("recording", on);
    micBtn.classList.toggle("recording", on);
    recBar.hidden = !on;
    recBar.classList.remove("cancel");
    clearInterval(recTimer);
    recTimer = null;
    if (on) {
      recTime.textContent = "0:00";
      recTimer = setInterval(() => { recTime.textContent = clock(Math.floor((Date.now() - recStart) / 1000)); }, 250);
    }
  }
  micBtn.addEventListener("pointerdown", async (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    if (recorder || holding) return;
    holding = true;
    recDownX = e.clientX;
    recCancelled = false;
    try { micBtn.setPointerCapture(e.pointerId); } catch (_) { /* not needed */ }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      holding = false;
      notice("Voice notes are not supported in this browser.");
      return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (_) {
      holding = false;
      notice("Allow the microphone to record a voice note.");
      return;
    }
    if (!holding) { stream.getTracks().forEach((t) => t.stop()); return; } // let go before the mic was ready
    recChunks = [];
    recorder = new MediaRecorder(stream);
    recorder.addEventListener("dataavailable", (ev) => { if (ev.data && ev.data.size) recChunks.push(ev.data); });
    recorder.addEventListener("stop", () => {
      stream.getTracks().forEach((t) => t.stop());
      const secs = Math.round((Date.now() - recStart) / 1000);
      const cancelled = recCancelled;
      const type = recorder.mimeType || "audio/webm";
      recorder = null;
      setRecording(false);
      if (cancelled) return;
      if (secs < 1) { notice("Hold the mic to record a voice note."); return; }
      const reader = new FileReader();
      reader.addEventListener("load", () => sendVoice(reader.result, secs));
      reader.readAsDataURL(new Blob(recChunks, { type }));
    });
    recStart = Date.now();
    recorder.start();
    setRecording(true);
  });
  micBtn.addEventListener("pointermove", (e) => {
    if (!recorder) return;
    recCancelled = recDownX - e.clientX > 80; // slid left: cancel
    recBar.classList.toggle("cancel", recCancelled);
  });
  const releaseMic = () => {
    if (!holding) return;
    holding = false;
    if (recorder && recorder.state !== "inactive") recorder.stop();
  };
  micBtn.addEventListener("pointerup", releaseMic);
  micBtn.addEventListener("pointercancel", () => { recCancelled = true; releaseMic(); });

  function sendVoice(dataUrl, secs) {
    const chat = activeChat();
    const replyTo = replyInfo(pendingReply);
    pendingReply = null;
    renderReplyBar();
    chat.messages.push({ id: uid(), role: "user", content: "", time: Date.now(), status: "sent", audio: dataUrl, secs, replyTo });
    saveState();
    renderAll(true);
  }

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  });

  input.addEventListener("input", autoGrow);

  searchEl.addEventListener("input", renderList);

  // Tapping or scrolling the messages must not take focus away from the keyboard.
  messagesEl.addEventListener("mousedown", (e) => e.preventDefault());

  $("attach-btn").addEventListener("click", openAddSheet);
  fileCamera.addEventListener("change", (e) => onPhotoChosen(e.target.files[0]));
  fileGallery.addEventListener("change", (e) => onPhotoChosen(e.target.files[0]));
  // Tapping the photo bar removes the photo (no X button).
  $("attach-bar").addEventListener("click", () => {
    pendingPhoto = null;
    renderAttachBar();
  });

  $("call-btn").addEventListener("click", startCall);
  $("call-end").addEventListener("click", endCall);
  callEl.querySelector(".call-avatar").addEventListener("click", interruptSpeech);

  // Registers the service worker that shows notifications (see sw.js). Safe to fail silently.
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

  $("auth-form").addEventListener("submit", submitAuth);
  $("auth-tab-in").addEventListener("click", () => setAuthMode("signin"));
  $("auth-tab-up").addEventListener("click", () => setAuthMode("signup"));
  $("auth-skip").addEventListener("click", skipAuth);
  setUpGoogle();
  $("accounts-btn").addEventListener("click", () => openSheet("Accounts", (body) => renderAccounts(body)));
  // The splash closes as soon as the screen is ready, even if the sign-in check is still running.
  const checked = startUp().catch(() => { /* carry on */ });
  Promise.race([checked, new Promise((done) => setTimeout(done, SPLASH_MIN_MS))]).then(() => {
    splashProgress(1);
    hideSplash();
  });
  muteBtn.addEventListener("click", toggleMute);
  $("back-btn").addEventListener("click", () => app.classList.remove("show-chat"));

  $("menu-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMenu();
  });

  menu.addEventListener("click", (e) => {
    const action = e.target.closest("button")?.dataset.action;
    if (action) handleMenuAction(action);
  });

  document.addEventListener("click", () => toggleMenu(false));

  $("settings-btn").addEventListener("click", openSettings);
  $("sheet-close").addEventListener("click", () => {
    if (!sheetBackFn) { closeSheet(); return; }
    const back = sheetBackFn;
    sheetBackFn = null;
    paintSheetClose();
    sheet.hidden = true;
    sheetBody.innerHTML = "";
    back();
  });
  sheet.addEventListener("click", (e) => {
    if (e.target === sheet) closeSheet();
  });

  // When the on-screen keyboard opens, shrink the app to the visible area so the
  // header and composer stay on screen instead of being pushed off the top.
  if (window.visualViewport) {
    const fitToViewport = () => {
      app.style.height = window.visualViewport.height + "px";
      window.scrollTo(0, 0);
    };
    window.visualViewport.addEventListener("resize", fitToViewport);
    window.visualViewport.addEventListener("scroll", fitToViewport);
    fitToViewport();
  }

  // Initial theme: the saved choice (light, dark or device); device is the default.
  applyTheme(themeChoice());
  applyLook();
  setChatLayout(chatLayout());
  setChatFontSize(chatFontSize());
  setChatColour(chatColour());

  renderAll(true);
})();
