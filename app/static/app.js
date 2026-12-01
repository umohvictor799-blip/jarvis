/* Jarvisbot chat front end. Chats are stored in this browser (localStorage). */

(() => {
  const STORAGE_KEY = "jarvisbot.state.v1";
  const THEME_KEY = "jarvisbot.theme";
  const API_CHAT = "/chat";
  const MAX_HISTORY = 40; // messages sent to the server per request

  // ---------- State ----------

  const uid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

  function freshChat() {
    return { id: uid(), title: "New chat", createdAt: Date.now(), messages: [] };
  }

  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (saved && Array.isArray(saved.chats) && saved.chats.length) return saved;
    } catch (_) { /* fall through to a fresh state */ }
    const chat = freshChat();
    return { chats: [chat], activeId: chat.id };
  }

  let state = loadState();

  function saveState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  const activeChat = () => state.chats.find((c) => c.id === state.activeId) || state.chats[0];

  // Sending indicator per chat, so switching chats mid-reply is safe.
  const pending = new Set();

  // ---------- Elements ----------

  const $ = (id) => document.getElementById(id);
  const app = $("app");
  const chatList = $("chat-list");
  const messagesEl = $("messages");
  const input = $("input");
  const sendBtn = $("send-btn");
  const searchEl = $("search");
  const menu = $("menu");
  const chatNameEl = $("chat-name");
  const chatStatusEl = $("chat-status");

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
    return prefix + last.content.replace(/\s+/g, " ").slice(0, 60);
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
      const item = el("li", {
        class: "chat-item" + (chat.id === state.activeId ? " active" : ""),
        "data-id": chat.id,
      }, [
        el("div", { class: "avatar avatar-bot", text: "J" }),
        el("div", { class: "meta" }, [
          el("div", { class: "row" }, [
            el("span", { class: "title", text: chat.title }),
            el("span", { class: "time", text: formatTime(lastActivity(chat)) }),
          ]),
          el("div", { class: "preview", text: previewOf(chat) }),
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
    chatNameEl.textContent = chat.title;
    chatStatusEl.textContent = pending.has(chat.id) ? "typing…" : "online";
  }

  function renderMessages(scrollToEnd = true) {
    const chat = activeChat();
    messagesEl.innerHTML = "";

    if (!chat.messages.length) {
      messagesEl.append(el("div", {
        class: "welcome",
        text: "Messages with Jarvisbot are saved in this browser. Say hello to get started.",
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

    if (scrollToEnd) messagesEl.scrollTop = messagesEl.scrollHeight;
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

    const bubbleChildren = [
      el("div", { class: "text", text: msg.content }),
      el("div", { class: "footer" }, footerParts),
      el("button", { class: "copy-btn", text: "Copy", title: "Copy message" }),
    ];

    if (msg.error) {
      bubbleChildren.push(el("div", { class: "error-text", text: msg.error }));
      bubbleChildren.push(el("button", { class: "retry-btn", text: "Retry" }));
    }

    const row = el("div", { class: rowClass }, [el("div", { class: "bubble" }, bubbleChildren)]);

    row.querySelector(".copy-btn").addEventListener("click", () => {
      navigator.clipboard?.writeText(msg.content);
    });

    const retry = row.querySelector(".retry-btn");
    if (retry) {
      retry.addEventListener("click", () => {
        // Drop the failed message and resend its text.
        chat.messages.splice(index, 1);
        saveState();
        input.value = msg.content;
        send();
      });
    }

    return row;
  }

  function renderAll() {
    renderList();
    renderHeader();
    renderMessages();
  }

  // ---------- Actions ----------

  function openChat(id) {
    state.activeId = id;
    saveState();
    app.classList.add("show-chat");
    renderAll();
    input.focus();
  }

  function newChat() {
    const chat = freshChat();
    state.chats.unshift(chat);
    state.activeId = chat.id;
    saveState();
    app.classList.add("show-chat");
    renderAll();
    input.focus();
  }

  async function send() {
    const text = input.value.trim();
    if (!text) return;

    const chat = activeChat();
    if (pending.has(chat.id)) return;

    input.value = "";
    autoGrow();

    const userMsg = { id: uid(), role: "user", content: text, time: Date.now(), status: "sent" };
    chat.messages.push(userMsg);
    if (chat.title === "New chat") chat.title = text.slice(0, 32);
    pending.add(chat.id);
    saveState();
    renderAll();

    const history = chat.messages
      .filter((m) => !m.error)
      .slice(-MAX_HISTORY)
      .map(({ role, content }) => ({ role, content }));

    // Give up after 30 seconds so the user sees an error and can retry, instead of waiting forever.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);

    try {
      const response = await fetch(API_CHAT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: history }),
        signal: controller.signal,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.detail || `Server error ${response.status}`);
      }

      userMsg.status = "read";
      chat.messages.push({ id: uid(), role: "assistant", content: data.reply, time: Date.now() });
    } catch (err) {
      // Keep the user's message and mark it as failed so they can retry it.
      userMsg.error = err.name === "AbortError"
        ? "No reply after 30 seconds. Tap Retry."
        : String(err.message || err);
    } finally {
      clearTimeout(timer);
      pending.delete(chat.id);
      saveState();
      renderAll();
    }
  }

  function autoGrow() {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 140) + "px";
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
        `[${new Date(m.time).toLocaleString()}] ${m.role === "user" ? "You" : "Jarvisbot"}: ${m.content}`
      );
      const blob = new Blob([lines.join("\n")], { type: "text/plain" });
      const a = el("a", { href: URL.createObjectURL(blob), download: `${chat.title}.txt` });
      document.body.append(a);
      a.click();
      a.remove();
      return;
    }

    saveState();
    renderAll();
  }

  // ---------- Theme ----------

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(THEME_KEY, theme);
  }

  // ---------- Wiring ----------

  sendBtn.addEventListener("click", send);

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  });

  input.addEventListener("input", autoGrow);

  searchEl.addEventListener("input", renderList);

  $("new-chat-btn").addEventListener("click", newChat);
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

  $("theme-btn").addEventListener("click", () => {
    const current = document.documentElement.getAttribute("data-theme") || "light";
    applyTheme(current === "dark" ? "light" : "dark");
  });

  // Initial theme: saved choice, otherwise the system preference.
  applyTheme(
    localStorage.getItem(THEME_KEY) ||
      (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
  );

  renderAll();
})();
