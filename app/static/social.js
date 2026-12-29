/* People: profile pictures, finding users by username, friends and direct messages.
   Runs after app.js and reuses its sheet. Signed-in accounts only. */

(() => {
  const ACCOUNTS_KEY = "zynk.accounts";
  const ACTIVE_KEY = "zynk.active";
  const LOOK_KEY = "zynk.look.v1";
  const TG_KEY = "zynk.tgdark";
  const POLL_MS = 3000;

  const $ = (id) => document.getElementById(id);

  // ---------- Session and API ----------

  function session() {
    try {
      const id = localStorage.getItem(ACTIVE_KEY);
      const list = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || "[]");
      return list.find((a) => String(a.id) === String(id)) || null;
    } catch (_) {
      return null;
    }
  }

  async function api(path, options = {}) {
    const account = session();
    const headers = { "Content-Type": "application/json" };
    if (account) headers.Authorization = `Bearer ${account.token}`;
    // A request that gets no answer must not leave a screen stuck on "Loading": give up after 8 seconds.
    const send = async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        return await fetch(path, { ...options, signal: controller.signal, headers: { ...headers, ...(options.headers || {}) } });
      } catch (err) {
        throw new Error("No connection to Zynk. Check your internet and try again.");
      } finally {
        clearTimeout(timer);
      }
    };
    let response = await send();
    // A signed-in person is never asked to sign in because of a passing hiccup: retry once, then say we are reconnecting.
    if (response.status === 401 && account) {
      await new Promise((resolve) => setTimeout(resolve, 700));
      response = await send();
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      let message = typeof data.detail === "string" ? data.detail : "That did not work. Try again.";
      if (account && (response.status === 401 || response.status === 503)) message = "Reconnecting. Try again in a moment.";
      throw new Error(message);
    }
    return data;
  }

  // ---------- Elements ----------

  // The standard back arrow (same as Android and iOS system icons).
  const BACK_SVG = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key === "html") node.innerHTML = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value);
    }
    for (const child of [].concat(children)) {
      if (child) node.append(child);
    }
    return node;
  }

  // ---------- Avatars ----------
  // An avatar is a data:image URL from the gallery, "preset:N" for a built-in one, or empty for initials.

  const PRESETS = [
    ["#a78bfa", "🦊"], ["#60a5fa", "🦁"], ["#ff8a65", "🐸"],
    ["#4db6ac", "🐧"], ["#ffb74d", "🐙"], ["#f06292", "🐵"],
  ];

  function avatarEl(avatar, name, size = 40) {
    const box = el("div", { class: "soc-avatar", style: `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.5)}px` });
    if (avatar && avatar.startsWith("data:image/")) {
      box.append(el("img", { src: avatar, alt: "" }));
    } else if (avatar && avatar.startsWith("preset:")) {
      const [color, glyph] = PRESETS[(Number(avatar.split(":")[1]) - 1) % PRESETS.length] || PRESETS[0];
      box.style.background = color;
      box.textContent = glyph;
    } else {
      box.textContent = (name || "?").trim().charAt(0).toUpperCase() || "?";
      box.style.background = "var(--accent)";
    }
    return box;
  }

  // Resizes a gallery photo to a 256px square JPEG so it stays small in the database.
  function shrinkPhoto(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("That photo could not be opened."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Choose a photo (JPEG, PNG or WebP)."));
        img.onload = () => {
          const side = Math.min(img.width, img.height);
          const sx = (img.width - side) / 2;
          const sy = (img.height - side) / 2;
          const canvas = document.createElement("canvas");
          canvas.width = 256;
          canvas.height = 256;
          canvas.getContext("2d").drawImage(img, sx, sy, side, side, 0, 0, 256, 256);
          let url = canvas.toDataURL("image/jpeg", 0.85);
          if (url.length > 240000) url = canvas.toDataURL("image/jpeg", 0.6);
          resolve(url);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  // ---------- Header buttons: your picture and People ----------

  let me = null;

  async function loadMe() {
    if (!session()) {
      me = null;
      return;
    }
    try {
      const data = await api("/me/profile");
      me = data.profile;
    } catch (_) {
      me = null;
    }
  }

  // App-style bottom bar: Chats, Contacts, Settings, Profile, and a floating button to start a message.
  // Line icons for the bottom bar (line style), drawn in SVG.
  const svg = (body) => `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICON_PLUS = svg('<path d="M12 5v14M5 12h14"/>');
  const ICON_NEW_MESSAGE = svg('<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 3.5V16h-1A2.5 2.5 0 0 1 4 13.5z"/><path d="M12 7v5M9.5 9.5h5"/>');
  const ICON_CHATS = svg('<path d="M4 5.5h16a1 1 0 0 1 1 1V16a1 1 0 0 1-1 1H9.5L5 20.5V17H4a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1z"/>');
  const ICON_CONTACTS = svg('<circle cx="9" cy="8" r="3.6"/><path d="M2.6 20c.9-3.2 3.4-4.8 6.4-4.8s5.5 1.6 6.4 4.8"/><circle cx="17" cy="9" r="2.8"/><path d="M16.2 14.4c2.5.3 4.2 1.8 5 4.6"/>');
  const ICON_SETTINGS = `<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84a.48.48 0 0 0-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.49.49 0 0 0-.59.22L2.74 8.87a.49.49 0 0 0 .12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.47.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.49.49 0 0 0-.12-.61l-2.01-1.58zM12 15.6a3.6 3.6 0 1 1 0-7.2 3.6 3.6 0 0 1 0 7.2z"/></svg>`;
  const ICON_PROFILE = svg('<circle cx="12" cy="8.2" r="4"/><path d="M4.5 20.5c.9-3.9 3.9-6 7.5-6s6.6 2.1 7.5 6"/>');
  const ICON_GROUPS = svg('<circle cx="8.5" cy="8.5" r="3"/><path d="M2.8 19c.6-3 2.8-4.6 5.7-4.6s5.1 1.6 5.7 4.6"/><circle cx="16.5" cy="9.5" r="2.5"/><path d="M15.2 14.6c2.6.2 4.2 1.7 4.8 4.4"/>');
  const ICON_UPDATES = svg('<circle cx="12" cy="12" r="8.6" stroke-dasharray="3.2 2.4"/><circle cx="12" cy="12" r="4.6"/>');
  const ICON_MIC = svg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21"/><path d="M9 21h6"/>');
  const MIC_INLINE = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21"/><path d="M9 21h6"/></svg>';
  const ICON_PENCIL = svg('<path d="M4 20l1.1-4.2L15.6 5.3a2 2 0 0 1 2.8 0l.3.3a2 2 0 0 1 0 2.8L8.2 18.9z"/><path d="M13.8 7.1l3.1 3.1"/>');


  // ---------- Local state: pins, mutes, drafts, hidden and pinned messages, follows, app lock ----------
  const PIN_KEY = "zynk.pinned";
  const MUTE_KEY = "zynk.muted";
  const DRAFT_KEY = "zynk.drafts";
  const MSGPIN_KEY = "zynk.msgpins";
  const HIDDEN_KEY = "zynk.hidden";
  const FOLLOW_KEY = "zynk.follows";
  const LOCK_KEY = "zynk.lockhash";
  const UNLOCK_KEY = "zynk.unlocked";
  const BIO_KEY = "zynk.biocred"; // the phone's fingerprint or face credential id, optional; used only with the PIN lock

  const bioSupported = () => !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create);
  const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const fromB64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  // Sets up the fingerprint or face unlock on this phone (the phone checks it; nothing leaves the device)
  async function enableFingerprint() {
    const cred = await navigator.credentials.create({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: { name: "Zynk", id: location.hostname },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "zynk-lock", displayName: "Zynk lock" },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "discouraged" },
        timeout: 60000,
      },
    });
    if (!cred) throw new Error("Fingerprint was not set up.");
    localStorage.setItem(BIO_KEY, toB64(cred.rawId));
  }
  async function unlockWithFingerprint() {
    const id = localStorage.getItem(BIO_KEY);
    if (!id) throw new Error("Fingerprint is not set up.");
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rpId: location.hostname,
        allowCredentials: [{ type: "public-key", id: fromB64(id) }],
        userVerification: "required",
        timeout: 60000,
      },
    });
    if (!assertion) throw new Error("Fingerprint did not match.");
  }

  function readSet(key) {
    try { return new Set(JSON.parse(localStorage.getItem(key) || "[]")); } catch (_) { return new Set(); }
  }
  function writeSet(key, set) {
    try { localStorage.setItem(key, JSON.stringify([...set])); } catch (_) { /* storage blocked */ }
  }
  function toggleIn(key, item) {
    const set = readSet(key);
    if (set.has(item)) set.delete(item); else set.add(item);
    writeSet(key, set);
    return set.has(item);
  }
  function readMap(key) {
    try { return JSON.parse(localStorage.getItem(key) || "{}") || {}; } catch (_) { return {}; }
  }
  function writeMap(key, map) {
    try { localStorage.setItem(key, JSON.stringify(map)); } catch (_) { /* storage blocked */ }
  }
  const isPinned = (key) => readSet(PIN_KEY).has(key);
  const isMuted = (key) => readSet(MUTE_KEY).has(key);
  const getDraft = (key) => readMap(DRAFT_KEY)[key] || "";
  function setDraft(key, text) {
    const map = readMap(DRAFT_KEY);
    if (text && text.trim()) map[key] = text; else delete map[key];
    writeMap(DRAFT_KEY, map);
  }
  let activeDraft = null;
  function wireDraft(input, key, composer) {
    input.value = getDraft(key);
    input.addEventListener("input", () => setDraft(key, input.value));
    composer.addEventListener("submit", () => setDraft(key, ""));
    activeDraft = { input, key };
  }
  function flushDraft() {
    if (!activeDraft) return;
    setDraft(activeDraft.key, activeDraft.input.value);
    activeDraft = null;
    renderConvos();
  }

  const ICON_PIN = svg('<path d="M9 4h6l-1 5 3 3v1H7v-1l3-3z"/><path d="M12 13v7"/>');
  const ICON_MUTE = svg('<path d="M11 5L6 9H3v6h3l5 4z"/><path d="M16 9l5 6M21 9l-5 6"/>');
  const ICON_SEARCH = svg('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>');
  const ICON_MENU_DOTS = svg('<circle cx="12" cy="5" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="19" r="1.6" fill="currentColor"/>');
  const ICON_CHAT_NEW = svg('<path d="M4 5h16v11H9l-5 4z"/><path d="M12 8v5M9.5 10.5h5"/>');
  const ICON_GROUP_ADD = svg('<circle cx="9" cy="9" r="3.2"/><path d="M3.5 19c.6-3 2.8-4.6 5.5-4.6s4.9 1.6 5.5 4.6"/><path d="M17 8v6M14 11h6"/>');
  const ICON_STATUS = svg('<circle cx="12" cy="12" r="8.5" stroke-dasharray="3 2.5"/><path d="M12 8.5v7M8.5 12h7"/>');
  const ICON_SPARK = svg('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>');
  const ICON_CHEV = svg('<path d="M9 6l6 6-6 6"/>');
  const ICON_LOCK = svg('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>');
  const ICON_EYE = svg('<path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/>');
  const ICON_BRUSH = svg('<path d="M4 20c2-.4 3-1.6 3.4-3.2L9 13l2.5 2.5-1.8 1.6C8.6 18.1 6.6 20 4 20z"/><path d="M11 12l7-7 2 2-7 7"/>');
  const ICON_BELL = svg('<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>');
  const ICON_DB = svg('<ellipse cx="12" cy="6" rx="7.5" ry="3"/><path d="M4.5 6v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6"/><path d="M4.5 12v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6"/>');
  const ICON_GLOBE = svg('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 3 2.5 14 0 17M12 3.5c-2.5 3-2.5 14 0 17"/>');
  const ICON_PALETTE = svg('<path d="M12 3.5a8.5 8.5 0 0 0 0 17c1.2 0 1.8-.8 1.4-1.9-.4-1 .2-2.1 1.4-2.1H17a3.5 3.5 0 0 0 3.5-3.5C20.5 7 16.8 3.5 12 3.5z"/><circle cx="7.5" cy="10" r="1"/><circle cx="11" cy="7" r="1"/><circle cx="15.5" cy="8.5" r="1"/>');
  // WhatsApp-style "add contact": a person with a plus.
  const ICON_ADD_USER = svg('<circle cx="10" cy="8" r="3.6"/><path d="M3.5 20c.6-3.4 3.2-5.4 6.5-5.4s5.9 2 6.5 5.4"/><path d="M19 7.5v6M16 10.5h6"/>');
  const ICON_PEOPLE = svg('<circle cx="9" cy="8" r="3.2"/><path d="M3 19c.6-3 3-4.6 6-4.6s5.4 1.6 6 4.6"/><circle cx="17" cy="9" r="2.4"/><path d="M16 14.6c2.4 0 4.2 1.4 4.8 3.9"/>');
  const ICON_GEAR = svg('<circle cx="12" cy="12" r="3"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8"/>');
  const ICON_QR = svg('<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 14h2v2M20 14v6M14 20h4"/>');
  const CHANNELS = [
    { id: "news", name: "Zynk News", desc: "Official product news & feature announcements", followers: "1.2M followers", icon: ICON_GLOBE },
    { id: "ai", name: "AI Tips & Tricks", desc: "Master prompts, workflows, and zynk_ai guides", followers: "450K followers", icon: ICON_SPARK },
    { id: "design", name: "Design Inspiration", desc: "Daily UI/UX showcases, trends & ideas", followers: "320K followers", icon: ICON_PALETTE },
  ];
  let groupFilter = "all";
  let groupQuery = "";
  let updatesQuery = "";

  // Long press (about half a second) on a chat row opens its pin and mute actions; a short tap opens the chat.
  function rowPress(row, key, title, onTap) {
    let timer = 0;
    let held = false;
    let tracking = false;
    let startX = 0;
    let startY = 0;
    const cancel = () => { clearTimeout(timer); timer = 0; };
    row.addEventListener("pointerdown", (event) => {
      if (event.button > 0) return;
      held = false;
      tracking = true;
      startX = event.clientX;
      startY = event.clientY;
      cancel();
      timer = setTimeout(() => {
        timer = 0;
        held = true;
        if (navigator.vibrate) navigator.vibrate(12);
        openRowActions(key, title);
      }, 550);
    });
    row.addEventListener("pointermove", (event) => {
      if (!tracking || held) return;
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { tracking = false; cancel(); return; }
      if (Math.abs(dx) > 10) cancel();
      if (dx < -70) {
        tracking = false;
        held = true;
        cancel();
        if (navigator.vibrate) navigator.vibrate(10);
        openRowActions(key, title);
      }
    });
    const end = () => { cancel(); tracking = false; };
    row.addEventListener("pointerup", end);
    row.addEventListener("pointerleave", end);
    row.addEventListener("pointercancel", end);
    row.addEventListener("contextmenu", (event) => event.preventDefault());
    row.addEventListener("click", (event) => {
      if (held) { held = false; event.preventDefault(); event.stopPropagation(); return; }
      onTap();
    });
  }

  function openRowActions(key, title) {
    const pinned = isPinned(key);
    const muted = isMuted(key);
    const item = (label, run) => {
      const btn = el("button", { type: "button", class: "soc-action-btn", text: label });
      btn.addEventListener("click", () => { $("sheet").hidden = true; run(); renderConvos(); });
      return btn;
    };
    openSheetWith(title, el("div", { class: "soc-action-list" }, [
      item(pinned ? "Unpin chat" : "Pin chat", () => toggleIn(PIN_KEY, key)),
      item(muted ? "Unmute chat" : "Mute chat", () => toggleIn(MUTE_KEY, key)),
      item(readSet(ARCHIVE_KEY).has(key) ? "Unarchive chat" : "Archive chat", () => toggleIn(ARCHIVE_KEY, key)),
    ]));
  }

  function headIcon(label, icon, onClick) {
    const btn = el("button", { type: "button", class: "soc-head-icon", "aria-label": label, title: label, html: icon });
    btn.addEventListener("click", (event) => onClick(event));
    return btn;
  }

  function statusItem(label, avatarNode, onClick, mineItem) {
    const btn = el("button", { type: "button", class: "soc-status-item" }, [
      el("span", { class: "soc-status-ring" + (mineItem ? " mine" : "") }, [avatarNode]),
      mineItem ? el("span", { class: "soc-status-plus", html: ICON_PLUS }) : null,
      el("span", { class: "soc-status-name", text: label }),
    ]);
    btn.addEventListener("click", onClick);
    return btn;
  }

  function menuButton(item) {
    const btn = el("button", { type: "button", class: "soc-react-reply", text: item.label });
    btn.addEventListener("click", (event) => { event.stopPropagation(); closeReactPop(); item.run(); });
    return btn;
  }

  function copyText(text) {
    if (navigator.clipboard) navigator.clipboard.writeText(String(text || "")).catch(() => {});
  }

  // Message actions shown in the hold menu. Each gets the row and bubble it was opened from.
  function messageMenu(msg, opts = {}) {
    const id = String(msg.id);
    const items = [{ label: "Copy", run: () => copyText(msg.text || quoteText(msg)) }];
    items.push({
      label: readSet(MSGPIN_KEY).has(id) ? "Unpin" : "Pin",
      run: (row, bubble) => { const on = toggleIn(MSGPIN_KEY, id); bubble.classList.toggle("soc-msg-pinned", on); },
    });
    if (msg.kind === "text" || msg.kind === "bot" || !msg.kind) items.push({ label: "Forward", run: () => openForward(msg.text) });
    if (msg.mine && msg.kind === "text" && opts.editMessage) items.push({ label: "Edit", run: () => openEditMessage(msg, opts) });
    items.push({
      label: msg.mine && opts.deleteMessage ? "Delete for me" : "Delete",
      run: (row) => { toggleIn(HIDDEN_KEY, id); row.remove(); },
    });
    if (msg.mine && opts.deleteMessage) items.push({ label: "Delete for everyone", run: () => confirmDeleteEveryone(msg, opts) });
    if (!msg.mine && opts.scope) items.push({ label: "Report", run: () => openReport({ username: msg.sender_username || opts.reportTo, messageId: msg.id, scope: opts.scope }) });
    return items;
  }

  // Edit, delete for everyone and report: the sheets behind the message menu
  function openEditMessage(msg, opts) {
    const area = el("textarea", { rows: "3", class: "soc-edit-input", "aria-label": "Message text" });
    area.value = msg.text || "";
    const note = el("p", { class: "soc-note" });
    const save = el("button", { type: "button", class: "soc-btn", text: "Save" });
    save.addEventListener("click", async () => {
      const text = area.value.trim();
      if (!text) { note.textContent = "Write something, or delete the message instead."; return; }
      save.disabled = true;
      try {
        await opts.editMessage(msg.id, text);
        $("sheet").hidden = true;
        if (opts.changed) opts.changed();
      } catch (err) {
        note.textContent = err.message;
        save.disabled = false;
      }
    });
    openSheetWith("Edit message", el("div", { class: "soc-edit" }, [area, save, note]));
  }

  function confirmDeleteEveryone(msg, opts) {
    const note = el("p", { class: "soc-note", text: "This removes the message for everyone in this chat. It cannot be undone." });
    const confirm = el("button", { type: "button", class: "soc-btn soc-danger", text: "Delete for everyone" });
    confirm.addEventListener("click", async () => {
      confirm.disabled = true;
      try {
        await opts.deleteMessage(msg.id);
        $("sheet").hidden = true;
        if (opts.changed) opts.changed();
      } catch (err) {
        note.textContent = err.message;
        confirm.disabled = false;
      }
    });
    openSheetWith("Delete message?", el("div", {}, [note, confirm]));
  }

  const REPORT_REASONS = [["spam", "Spam"], ["harassment", "Harassment"], ["scam", "Scam or fraud"], ["inappropriate", "Inappropriate content"], ["other", "Something else"]];
  // target: { username, messageId?, scope? }. The other person is not told.
  function openReport(target) {
    const note = el("p", { class: "soc-note", text: "Pick the reason. Reports are read by the Zynk team. The other person is not told." });
    const list = el("div", { class: "soc-action-list" });
    REPORT_REASONS.forEach(([value, label]) => {
      const btn = el("button", { type: "button", class: "soc-btn soc-ghost", text: label });
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await api("/reports", { method: "POST", body: JSON.stringify({ username: target.username, reason: value, message_id: target.messageId || null, scope: target.scope || null }) });
          openSheetWith("Report sent", el("p", { class: "soc-note", text: "Thanks. We will look at this." }));
        } catch (err) {
          note.textContent = err.message;
          btn.disabled = false;
        }
      });
      list.append(btn);
    });
    openSheetWith("Report", el("div", {}, [note, list]));
  }

  function forwardButton(label, send) {
    const btn = el("button", { type: "button", class: "soc-action-btn", text: label });
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try { await send(); $("sheet").hidden = true; } catch (err) { btn.textContent = err.message; btn.disabled = false; }
    });
    return btn;
  }

  async function openForward(text) {
    if (!text) return;
    let friends = [];
    try {
      friends = (await api("/friends")).friends || [];
    } catch (err) {
      openSheetWith("Forward", el("p", { class: "soc-note", text: err.message }));
      return;
    }
    const items = [
      ...friends.map((friend) => forwardButton(displayName(friend), () => api(`/dm/${encodeURIComponent(friend.username)}`, { method: "POST", body: JSON.stringify({ kind: "text", text, reply_to: null }) }))),
      ...groupsData.map((group) => forwardButton(group.name, () => api(`/groups/${group.id}/messages`, { method: "POST", body: JSON.stringify({ kind: "text", text, reply_to: null }) }))),
    ];
    openSheetWith("Forward to", el("div", { class: "soc-action-list" }, items.length ? items : [el("p", { class: "soc-note", text: "Add friends or join a group first." })]));
  }

  // Start sheet behind the centre plus: the four ways to begin.
  function openPlusSheet() {
    const go = (fn) => () => { $("sheet").hidden = true; fn(); };
    const item = (icon, label, sub, fn) => {
      const btn = el("button", { type: "button", class: "soc-plus-item" }, [
        el("span", { class: "soc-set-icon", html: icon }),
        el("span", { class: "soc-set-text" }, [el("strong", { text: label }), el("small", { text: sub })]),
      ]);
      btn.addEventListener("click", go(fn));
      return btn;
    };
    openSheetWith("Start", el("div", { class: "soc-plus-list" }, [
      item(ICON_CHAT_NEW, "New chat", "Message a friend", () => openPeople()),
      item(ICON_GROUP_ADD, "New group", "Chat with several friends", () => openNewGroup()),
      item(ICON_STATUS, "New status update", "Share a photo or video for 24 hours", () => pickUpdate()),
      item(ICON_SPARK, "Ask zynk_ai", "Your built-in assistant", () => openZynk()),
    ]));
  }

  function openZynk() {
    const first = document.querySelector("#chat-list .chat-item");
    if (first) first.click();
  }

  // ---------- App lock: a 4-digit PIN, stored as a SHA-256 hash ----------
  async function sha256(text) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  function showLockIfNeeded() {
    if (!localStorage.getItem(LOCK_KEY) || sessionStorage.getItem(UNLOCK_KEY)) return;
    let typed = "";
    const dots = el("div", { class: "soc-lock-dots" }, [0, 1, 2, 3].map(() => el("span")));
    const note = el("p", { class: "soc-lock-note", text: "Enter your PIN" });
    const paintDots = () => Array.from(dots.children).forEach((dot, i) => dot.classList.toggle("on", i < typed.length));
    const press = async (key) => {
      if (key === "back") typed = typed.slice(0, -1);
      else if (typed.length < 4) typed += key;
      paintDots();
      if (typed.length === 4) {
        const ok = (await sha256(typed)) === localStorage.getItem(LOCK_KEY);
        if (ok) {
          sessionStorage.setItem(UNLOCK_KEY, "1");
          overlay.remove();
        } else {
          typed = "";
          paintDots();
          note.textContent = "Wrong PIN. Try again.";
        }
      }
    };
    const bioBtn = el("button", { type: "button", class: "soc-btn soc-ghost", text: "Use fingerprint or face" });
    bioBtn.hidden = !(bioSupported() && localStorage.getItem(BIO_KEY));
    bioBtn.addEventListener("click", async () => {
      try {
        await unlockWithFingerprint();
        sessionStorage.setItem(UNLOCK_KEY, "1");
        overlay.remove();
      } catch (_) {
        note.textContent = "Fingerprint did not match. Enter your PIN.";
      }
    });
    const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "back"].map((k) => {
      if (!k) return el("span");
      const btn = el("button", { type: "button", class: "soc-key", text: k === "back" ? "⌫" : k, "aria-label": k === "back" ? "Delete" : k });
      btn.addEventListener("click", () => press(k));
      return btn;
    });
    const overlay = el("div", { class: "soc-lock", role: "dialog", "aria-label": "Zynk is locked" }, [
      el("div", { class: "soc-lock-card" }, [
        el("h2", { text: "Zynk is locked" }),
        dots,
        note,
        el("div", { class: "soc-keypad" }, keys),
        bioBtn,
      ]),
    ]);
    document.body.append(overlay);
    if (!bioBtn.hidden) bioBtn.click();
  }

  // Log out of this account on this phone. Greyed out when nobody is signed in.
  function logoutButton() {
    const signedIn = !!session();
    const b = el("button", { type: "button", class: "soc-btn soc-danger", text: signedIn ? "Log out" : "Not signed in" });
    b.disabled = !signedIn;
    b.addEventListener("click", () => { if (window.zynkLogout) window.zynkLogout(); });
    return b;
  }

  function appLockPanel() {
    const panel = el("div", { class: "soc-lock-panel" });
    const paint = () => {
      const on = !!localStorage.getItem(LOCK_KEY);
      const status = el("p", { class: "soc-note" });
      const pin1 = el("input", { type: "password", inputmode: "numeric", maxlength: "4", placeholder: "New 4-digit PIN", autocomplete: "off" });
      const pin2 = el("input", { type: "password", inputmode: "numeric", maxlength: "4", placeholder: "Confirm PIN", autocomplete: "off" });
      const save = el("button", { type: "button", class: "soc-btn", text: on ? "Change PIN" : "Turn on app lock" });
      save.addEventListener("click", async () => {
        if (!/^\d{4}$/.test(pin1.value) || pin1.value !== pin2.value) { status.textContent = "Enter the same 4-digit PIN twice."; return; }
        localStorage.setItem(LOCK_KEY, await sha256(pin1.value));
        sessionStorage.setItem(UNLOCK_KEY, "1");
        status.textContent = "App lock is on.";
        paint();
      });
      const nodes = [
        el("p", { class: "soc-note", text: "Zynk asks for this PIN when it opens. The PIN is optional." }),
        pin1, pin2, save,
      ];
      if (on && bioSupported()) {
        const has = !!localStorage.getItem(BIO_KEY);
        const bio = el("button", { type: "button", class: "soc-btn soc-ghost", text: has ? "Turn off fingerprint unlock" : "Use fingerprint or face to unlock (optional)" });
        bio.addEventListener("click", async () => {
          if (has) { localStorage.removeItem(BIO_KEY); status.textContent = "Fingerprint unlock is off."; paint(); return; }
          try {
            await enableFingerprint();
            status.textContent = "Fingerprint unlock is on. Your PIN still works.";
            paint();
          } catch (err) {
            status.textContent = "Fingerprint could not be set up on this phone. Your PIN still works.";
          }
        });
        nodes.push(bio);
      }
      if (on) {
        const off = el("button", { type: "button", class: "soc-btn soc-ghost", text: "Remove app lock" });
        off.addEventListener("click", () => { localStorage.removeItem(LOCK_KEY); localStorage.removeItem(BIO_KEY); status.textContent = "App lock is off."; paint(); });
        nodes.push(off);
      }
      nodes.push(status);
      panel.replaceChildren(...nodes);
    };
    paint();
    return panel;
  }

  function profileRow(icon, title, sub, onOpen) {
    const row = el("button", { type: "button", class: "soc-set-row" }, [
      el("span", { class: "soc-set-icon", html: icon }),
      el("span", { class: "soc-set-text" }, [el("strong", { text: title }), el("small", { text: sub })]),
      el("span", { class: "soc-set-chev", html: ICON_CHEV }),
    ]);
    row.addEventListener("click", onOpen);
    return row;
  }

  function notifyPanel() {
    const btn = el("button", { type: "button", class: "soc-btn", text: "Turn on notifications" });
    btn.addEventListener("click", () => { try { notifyOn(); } catch (_) { /* browser refused */ } });
    return el("div", { class: "soc-profile" }, [el("p", { class: "soc-note", text: "Get a phone notification when a message arrives while Zynk is in the background." }), btn]);
  }


  // ---------- Chat assist: smart replies, attach and emoji drawers, jump to latest, call screen, gestures ----------
  const ARCHIVE_KEY = "zynk.archived";
  const EMOJI_SET = ["😀", "😂", "😍", "🥰", "😎", "🤔", "👍", "🙏", "🔥", "🎉", "😢", "😮", "❤️", "🙌", "✅", "😅"];
  const ICON_PHONE = svg('<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>');
  const ICON_CLIP = svg('<path d="M20 11.5l-8.5 8.5a5 5 0 0 1-7-7L13 4.5a3.5 3.5 0 0 1 5 5L9.5 18a2 2 0 0 1-3-3l7.5-7.5"/>');
  const ICON_EMOJI = svg('<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5c1 1.4 2.2 2 3.5 2s2.5-.6 3.5-2"/><circle cx="9" cy="10" r="0.8" fill="currentColor"/><circle cx="15" cy="10" r="0.8" fill="currentColor"/>');
  const ICON_IMAGE = svg('<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-8 9"/>');

  function suggestReplies(text) {
    const t = String(text || "").toLowerCase();
    if (!t) return [];
    if (/\b(\d{1,2}(:\d{2})?\s?(am|pm)|meeting|tonight|tomorrow|today|friday|monday)\b/.test(t)) return ["Sounds good 👍", "Can we do 9?", "Send me the link"];
    if (t.includes("?")) return ["Yes", "Not sure yet", "Let me check"];
    return ["👍", "Okay", "Thanks!"];
  }

  function fmtClock(secs) {
    return `${String(Math.floor(secs / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")}`;
  }

  function burstHeart(bubble) {
    const heart = el("span", { class: "soc-burst", text: "❤️", "aria-hidden": "true" });
    bubble.append(heart);
    setTimeout(() => heart.remove(), 900);
  }

  // Adds to one open chat: the jump-to-latest button, smart replies, the attach and emoji drawers.
  function attachAssist(pane, list, parts) {
    const count = el("span", { class: "soc-to-bottom-count", hidden: "" });
    const down = el("button", { type: "button", class: "soc-to-bottom", "aria-label": "Jump to latest", hidden: "", html: svg('<path d="M12 5v14M6 13l6 6 6-6"/>') });
    down.append(count);
    let unseen = 0;
    const atBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 120;
    const paintDown = () => {
      const away = !atBottom();
      down.hidden = !away;
      count.hidden = !(away && unseen > 0);
      count.textContent = unseen > 99 ? "99+" : String(unseen);
    };
    list.addEventListener("scroll", () => { if (atBottom()) unseen = 0; paintDown(); }, { passive: true });
    down.addEventListener("click", () => { unseen = 0; list.scrollTo({ top: list.scrollHeight, behavior: "smooth" }); paintDown(); });

    const smart = el("div", { class: "soc-smart", hidden: "" });
    const paintSmart = () => {
      const rows = list.querySelectorAll(".msg-row");
      const last = rows[rows.length - 1];
      const incoming = !!last && last.classList.contains("in") && !last.classList.contains("pending");
      const textEl = incoming ? last.querySelector(".text") : null;
      const picks = textEl && !parts.input.value.trim() ? suggestReplies(textEl.textContent) : [];
      smart.hidden = picks.length === 0;
      smart.replaceChildren(...picks.map((label) => {
        const chip = el("button", { type: "button", class: "soc-smart-chip", text: label });
        chip.addEventListener("click", () => { parts.input.value = label; parts.input.dispatchEvent(new Event("input")); parts.input.focus(); smart.hidden = true; });
        return chip;
      }));
    };
    new MutationObserver((records) => {
      const added = records.reduce((n, r) => n + r.addedNodes.length, 0);
      if (added && !atBottom()) unseen += added;
      paintDown();
      paintSmart();
    }).observe(list, { childList: true });
    parts.input.addEventListener("input", paintSmart);

    const clip = el("button", { type: "button", class: "soc-clip", "aria-label": "Attach", title: "Attach", html: ICON_CLIP });
    const emojiBtn = el("button", { type: "button", class: "soc-emoji-btn", "aria-label": "Emoji", title: "Emoji", html: ICON_EMOJI });
    const drawer = el("div", { class: "soc-drawer", hidden: "" });
    const emojiGrid = el("div", { class: "soc-emoji-grid", hidden: "" });
    function shareLocation() {
      if (!navigator.geolocation) return;
      const prior = parts.input.value;
      navigator.geolocation.getCurrentPosition((pos) => {
        parts.input.value = `📍 https://maps.google.com/?q=${pos.coords.latitude.toFixed(5)},${pos.coords.longitude.toFixed(5)}`;
        parts.input.dispatchEvent(new Event("input"));
        parts.composer.requestSubmit();
        parts.input.value = prior;
        parts.input.dispatchEvent(new Event("input"));
      }, () => { /* location refused: nothing is sent */ }, { timeout: 10000 });
    }
    const drawerItem = (icon, label, run) => {
      const btn = el("button", { type: "button", class: "soc-drawer-item" }, [el("span", { class: "soc-drawer-icon", html: icon }), el("span", { text: label })]);
      btn.addEventListener("click", () => { drawer.hidden = true; run(); });
      return btn;
    };
    drawer.append(
      drawerItem(ICON_IMAGE, "Photos & video", () => parts.fileIn.click()),
      drawerItem(ICON_CAMERA, "Camera", () => parts.fileCam.click()),
      drawerItem(ICON_PIN, "Location", shareLocation),
    );
    emojiGrid.append(...EMOJI_SET.map((emoji) => {
      const btn = el("button", { type: "button", text: emoji, "aria-label": `Insert ${emoji}` });
      btn.addEventListener("click", () => { parts.input.value += emoji; parts.input.dispatchEvent(new Event("input")); parts.input.focus(); });
      return btn;
    }));
    clip.addEventListener("click", () => { drawer.hidden = !drawer.hidden; emojiGrid.hidden = true; });
    emojiBtn.addEventListener("click", () => { emojiGrid.hidden = !emojiGrid.hidden; drawer.hidden = true; });
    parts.composer.insertBefore(emojiBtn, parts.input);
    parts.composer.insertBefore(clip, emojiBtn);
    pane.insertBefore(smart, parts.composer);
    pane.insertBefore(drawer, parts.composer);
    pane.insertBefore(emojiGrid, parts.composer);
    pane.insertBefore(down, parts.composer);
  }

  // ---------- Live calls: ring a friend, they slide to answer, then the two phones talk directly (WebRTC) ----------
  // The server only rings the other phone and carries the connection details; the voice and video go phone to phone.
  let ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }];
  let iceLoaded = null;
  // The relay settings come from the server, so calls can get through between different mobile networks.
  function loadIce() {
    if (!iceLoaded) {
      iceLoaded = api("/calls/ice").then((d) => { if (d && Array.isArray(d.iceServers) && d.iceServers.length) ICE_SERVERS = d.iceServers; }).catch(() => {});
    }
    return iceLoaded;
  }
  const CALL_POLL_MS = 1000;   // while on a call: fetch connection details
  const RING_CHECK_MS = 2500;  // while the app is open: is anyone ringing me?
  const CI = {
    mic: svg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>'),
    micOff: svg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M3 3l18 18"/>'),
    speaker: svg('<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18.3 6.5a8 8 0 0 1 0 11"/>'),
    video: svg('<rect x="2.5" y="6.5" width="13" height="11" rx="2.5"/><path d="M15.5 10.5l6-3.5v10l-6-3.5"/>'),
    videoOff: svg('<rect x="2.5" y="6.5" width="13" height="11" rx="2.5"/><path d="M15.5 10.5l6-3.5v10l-6-3.5"/><path d="M3 3l18 18"/>'),
    flip: svg('<path d="M4 9a8 8 0 0 1 14-3.5L20 7.5"/><path d="M20 3.5v4h-4"/><path d="M20 15a8 8 0 0 1-14 3.5L4 16.5"/><path d="M4 20.5v-4h4"/>'),
    record: svg('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/>'),
    stop: svg('<rect x="7.5" y="7.5" width="9" height="9" rx="2" fill="currentColor" stroke="none"/>'),
    hang: svg('<path class="ic-hang-shape" d="M12 9c-1.6 0-3.15.25-4.6.72v3.1c0 .39-.23.74-.56.9-.98.49-1.87 1.12-2.66 1.85-.18.18-.43.28-.7.28-.28 0-.53-.11-.71-.29L.29 13.08c-.18-.17-.29-.42-.29-.7 0-.28.11-.53.29-.71C3.34 8.78 7.46 7 12 7s8.66 1.78 11.71 4.67c.18.18.29.43.29.71 0 .28-.11.53-.29.71l-2.48 2.48c-.18.18-.43.29-.71.29-.27 0-.52-.11-.7-.28-.79-.74-1.69-1.36-2.66-1.85-.33-.16-.56-.5-.56-.9v-3.1C15.15 9.25 13.6 9 12 9z"/>'),
    chevrons: svg('<path d="M9 6l6 6-6 6"/>'),
  };

  let live = null;          // the call in progress on this phone
  let ringing = null;       // { call, overlay } while someone is calling this phone
  let ringTimer = 0;

  function localMedia(video, facing = "user") {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return Promise.reject(new Error("This browser cannot use the microphone or camera."));
    }
    const constraints = { audio: true, video: video ? { facingMode: { ideal: facing } } : false };
    return navigator.mediaDevices.getUserMedia(constraints).catch(() => {
      throw new Error(video ? "Allow the camera and microphone for Zynk to make this call." : "Allow the microphone for Zynk to make this call.");
    });
  }

  function sendSignal(kind, payload) {
    if (!live || !live.id) return;
    api(`/calls/${live.id}/signal`, { method: "POST", body: JSON.stringify({ kind, payload }) }).catch(() => {});
  }

  // Ends the call on this phone at once. The other phone is told in the background; nothing waits on it.
  function finishCall(reason, tellServer) {
    const call = live;
    stopTone();
    if (!call) return;
    live = null;
    clearInterval(call.poll);
    clearInterval(call.clock);
    clearTimeout(call.connectTimer);
    if (call.rec && call.rec.recorder && call.rec.recorder.state !== "inactive") call.rec.recorder.stop();
    if (call.pc) { try { call.pc.close(); } catch (_) { /* already closed */ } }
    if (call.local) call.local.getTracks().forEach((t) => t.stop());
    if (call.audio) { call.audio.pause(); call.audio.srcObject = null; call.audio.remove(); }
    if (call.overlay) call.overlay.remove();
    document.body.classList.remove("in-call");
    if (tellServer && call.id) api(`/calls/${call.id}/end`, { method: "POST", body: "{}" }).catch(() => {});
    if (call.connectedAt) recordCall(call.name, call.video, call.startedAt, Math.round((Date.now() - call.connectedAt) / 1000));
    if (reason) notifyProfile(reason);
  }

  // Shows the call screen. Its state is drawn by paintCall.
  function buildCallScreen(call) {
    const avatar = el("div", { class: "ic-avatar" }, [avatarEl(call.avatar || null, call.name, 150)]);
    const remoteVideo = el("video", { class: "ic-remote", autoplay: "", playsinline: "" });
    const localVideo = el("video", { class: "ic-local", autoplay: "", playsinline: "", muted: "" });
    localVideo.muted = true;
    localVideo.hidden = true;
    const kicker = el("p", { class: "ic-kicker", text: call.video ? "Video call" : "Voice call" });
    const name = el("h2", { class: "ic-name", text: call.name });
    const status = el("p", { class: "ic-status", text: "Calling…" });
    const timer = el("p", { class: "ic-timer", text: "00:00" });
    timer.hidden = true;
    const btn =(label, icon, cls) => el("button", { type: "button", class: "ic-btn" + (cls ? " " + cls : ""), "aria-label": label, html: icon });
    const labelled = (label, button) => el("div", { class: "ic-cell" }, [button, el("span", { class: "ic-label", text: label })]);
    const speakerBtn = btn("Speaker", CI.speaker);
    const muteBtn = btn("Mute", CI.mic);
    const videoBtn = btn("Camera off", CI.videoOff);
    const flipBtn = btn("Flip camera", CI.flip);
    const recBtn = btn("Record call", CI.record);
    const cells = [labelled("speaker", speakerBtn), labelled("mute", muteBtn), labelled("record", recBtn)];
    if (call.video) cells.splice(2, 0, labelled("camera", videoBtn), labelled("flip", flipBtn));
    const endBtn = el("button", { type: "button", class: "ic-end", "aria-label": "End call", html: CI.hang });
    const overlay = el("div", { class: "ic-call" + (call.video ? " is-video" : " is-voice"), role: "dialog", "aria-label": call.video ? "Video call" : "Voice call" }, [
      remoteVideo,
      localVideo,
      el("div", { class: "ic-top" }, [kicker, name, status, timer]),
      avatar,
      el("div", { class: "ic-pad" }),
      el("div", { class: "ic-controls" }, cells),
      el("div", { class: "ic-endrow" }, [endBtn]),
    ]);
    call.overlay = overlay;
    call.refs = { remoteVideo, localVideo, avatar, status, timer, speakerBtn, muteBtn, videoBtn, flipBtn, recBtn };
    speakerBtn.addEventListener("click", () => toggleSpeaker(call));
    muteBtn.addEventListener("click", () => toggleMute(call));
    if (call.video) {
      videoBtn.addEventListener("click", () => toggleCamera(call));
      flipBtn.addEventListener("click", () => flipCamera(call));
    }
    recBtn.addEventListener("click", () => toggleRecording(call));
    endBtn.addEventListener("click", () => finishCall("", true)); // immediate: the screen closes before the server hears
    return overlay;
  }

  function paintCall(call) {
    if (!call.refs) return;
    const r = call.refs;
    r.muteBtn.classList.toggle("on", !!call.muted);
    r.muteBtn.innerHTML = call.muted ? CI.micOff : CI.mic;
    r.speakerBtn.classList.toggle("on", !!call.speaker);
    r.recBtn.classList.toggle("on", !!(call.rec && call.rec.recorder));
    r.recBtn.innerHTML = call.rec && call.rec.recorder ? CI.stop : CI.record;
    if (r.videoBtn) {
      r.videoBtn.classList.toggle("on", !call.cameraOn);
      r.videoBtn.innerHTML = call.cameraOn ? CI.video : CI.videoOff;
    }
    const liveVideo = call.video && call.connectedAt && call.cameraOn;
    r.avatar.hidden = !!(call.video && call.connectedAt);
    r.localVideo.hidden = !liveVideo;
  }

  function toggleMute(call) {
    call.muted = !call.muted;
    if (call.local) call.local.getAudioTracks().forEach((t) => { t.enabled = !call.muted; });
    paintCall(call);
  }

  function toggleCamera(call) {
    call.cameraOn = !call.cameraOn;
    if (call.local) call.local.getVideoTracks().forEach((t) => { t.enabled = call.cameraOn; });
    paintCall(call);
  }

  // Speaker: turns the other person's voice up to full. A web page cannot switch a phone between earpiece and loudspeaker.
  function toggleSpeaker(call) {
    call.speaker = !call.speaker;
    if (call.audio) {
      call.audio.volume = call.speaker ? 1 : 0.6;
      if (call.speaker && typeof call.audio.setSinkId === "function") call.audio.setSinkId("").catch(() => {});
    }
    paintCall(call);
  }

  async function flipCamera(call) {
    call.facing = call.facing === "user" ? "environment" : "user";
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: call.facing } } });
      const track = fresh.getVideoTracks()[0];
      const old = call.local.getVideoTracks()[0];
      if (old) { call.local.removeTrack(old); old.stop(); }
      call.local.addTrack(track);
      track.enabled = call.cameraOn;
      const sender = call.pc && call.pc.getSenders().find((s) => s.track === null || (s.track && s.track.kind === "video"));
      if (sender) await sender.replaceTrack(track);
      call.refs.localVideo.srcObject = call.local;
    } catch (_) {
      notifyProfile("This camera cannot be switched.");
    }
  }

  // Records the whole call (your voice and theirs) to a file on this phone
  function toggleRecording(call) {
    if (call.rec && call.rec.recorder) { stopRecording(call); return; }
    if (!window.MediaRecorder) { notifyProfile("This browser cannot record calls."); return; }
    if (!call.connectedAt) { notifyProfile("You can record once the call is connected."); return; }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const dest = ctx.createMediaStreamDestination();
    if (call.local && call.local.getAudioTracks().length) ctx.createMediaStreamSource(new MediaStream(call.local.getAudioTracks())).connect(dest);
    if (call.remote && call.remote.getAudioTracks().length) ctx.createMediaStreamSource(new MediaStream(call.remote.getAudioTracks())).connect(dest);
    const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || "";
    const recorder = type ? new MediaRecorder(dest.stream, { mimeType: type }) : new MediaRecorder(dest.stream);
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    recorder.onstop = () => {
      ctx.close().catch(() => {});
      const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
      const url = URL.createObjectURL(blob);
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
      const a = el("a", { href: url, download: `zynk-call-${String(call.name).replace(/\W+/g, "-")}-${stamp}.webm` });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      notifyProfile("Recording saved to your downloads.");
    };
    recorder.start(1000);
    call.rec = { recorder, chunks, ctx };
    paintCall(call);
  }

  function stopRecording(call) {
    if (!call.rec || !call.rec.recorder) return;
    const recorder = call.rec.recorder;
    call.rec.recorder = null;
    if (recorder.state !== "inactive") recorder.stop();
    paintCall(call);
  }

  // The call timer: mm:ss, or h:mm:ss once the call passes an hour
  function callClock(call) {
    const secs = Math.max(0, Math.round((Date.now() - call.connectedAt) / 1000));
    const h = Math.floor(secs / 3600);
    const m = String(Math.floor((secs % 3600) / 60)).padStart(2, "0");
    const s = String(secs % 60).padStart(2, "0");
    return h ? `${h}:${m}:${s}` : `${m}:${s}`;
  }
  function paintClock(call) {
    if (call.refs && call.connectedAt) call.refs.timer.textContent = callClock(call);
  }

  // Phones often block sound until the person taps. If the first play is refused, the next tap on the call screen starts it.
  function playRemote(call) {
    if (!call.audio) return;
    call.audio.play().catch(() => {
      if (call.overlay) call.overlay.addEventListener("click", () => { if (call.audio) call.audio.play().catch(() => {}); }, { once: true });
    });
  }

  function makePeer(call) {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    call.pc = pc;
    call.remote = new MediaStream();
    call.pendingIce = [];
    call.local.getTracks().forEach((t) => pc.addTrack(t, call.local));
    pc.onicecandidate = (e) => { if (e.candidate) sendSignal("ice", JSON.stringify(e.candidate.toJSON())); };
    pc.ontrack = (e) => {
      call.remote.addTrack(e.track);
      if (e.track.kind === "audio") {
        if (!call.audio) {
          call.audio = el("audio", { autoplay: "", playsinline: "" });
          call.audio.volume = call.speaker ? 1 : 0.6;
          document.body.append(call.audio);
        }
        call.audio.srcObject = call.remote;
        playRemote(call);
      }
      if (e.track.kind === "video" && call.refs) call.refs.remoteVideo.srcObject = call.remote;
    };
    // If the two phones cannot reach each other, say so instead of waiting on "Connecting…" forever
    call.connectTimer = setTimeout(() => {
      if (live !== call || call.connectedAt) return;
      if (call.refs) call.refs.status.textContent = "Couldn't connect. Check that both phones are online.";
      setTimeout(() => { if (live === call && !call.connectedAt) finishCall("The call could not connect.", true); }, 4000);
    }, 30000);
    pc.onconnectionstatechange = () => {
      if (!live || live !== call) return;
      if (pc.connectionState === "connected") {
        clearTimeout(call.connectTimer);
        stopTone();
        if (!call.connectedAt) {
          call.connectedAt = Date.now();
          call.clock = setInterval(() => paintClock(call), 1000);
        }
        if (call.refs) { call.refs.status.textContent = "Ongoing call"; call.refs.timer.hidden = false; }
        paintClock(call);
        paintCall(call);
      }
      if (pc.connectionState === "disconnected" && call.refs) call.refs.status.textContent = "Reconnecting…";
      if (pc.connectionState === "failed") finishCall("The connection was lost.", true);
    };
    return pc;
  }

  async function applySignal(call, sig) {
    if (sig.kind === "end") { finishCall("Call ended.", false); return; }
    const pc = call.pc;
    if (sig.kind === "ice") {
      const candidate = JSON.parse(sig.payload);
      if (pc && pc.remoteDescription) await pc.addIceCandidate(candidate).catch(() => {});
      else call.pendingIce.push(candidate);
      return;
    }
    if (!pc) return;
    if (sig.kind === "offer" && call.role === "callee") {
      await pc.setRemoteDescription(JSON.parse(sig.payload));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      sendSignal("answer", JSON.stringify(pc.localDescription));
    } else if (sig.kind === "answer" && call.role === "caller") {
      await pc.setRemoteDescription(JSON.parse(sig.payload));
    }
    if (pc.remoteDescription) {
      while (call.pendingIce.length) await pc.addIceCandidate(call.pendingIce.shift()).catch(() => {});
    }
  }

  // Watches the call: the other phone's answer and network details, and whether the call is still on
  function watchCall(call) {
    call.lastId = 0;
    call.poll = setInterval(async () => {
      if (live !== call) return;
      let data;
      try {
        data = await api(`/calls/${call.id}/poll?after=${call.lastId}`);
      } catch (_) {
        return; // a dropped request is tried again next second
      }
      if (live !== call) return;
      if (["missed", "declined", "ended", "cancelled"].includes(data.status) && !call.connectedAt) {
        const reason = { missed: "No answer.", declined: "The call was declined.", cancelled: "The call was cancelled.", ended: "The call ended." }[data.status];
        finishCall(reason, false);
        return;
      }
      if (data.status === "active" && call.role === "caller" && !call.offered) {
        call.offered = true;
        stopTone(); // they picked up: the ringing stops at once
        if (call.refs) call.refs.status.textContent = "Connecting…";
        const pc = call.pc || makePeer(call);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        sendSignal("offer", JSON.stringify(pc.localDescription));
      }
      for (const sig of data.signals) {
        call.lastId = Math.max(call.lastId, sig.id);
        await applySignal(call, sig).catch(() => {});
        if (live !== call) return;
      }
    }, CALL_POLL_MS);
  }

  // You call a friend. Their phone rings; the call screen waits until they answer.
  async function openCall(name, video, username) {
    if (live || ringing || gcall) return;
    if (!username) {
      // Zynk AI has its own voice conversation; the camera buttons do not start a call with it.
      if (window.zynkAiCall && !video) window.zynkAiCall();
      else notifyProfile("Zynk AI talks by voice. Use the call button.");
      return;
    }
    const call = { name, username, video: !!video, role: "caller", startedAt: Date.now(), cameraOn: !!video, muted: false, speaker: false, facing: "user", id: 0 };
    live = call;
    document.body.classList.add("in-call");
    try {
      call.local = await localMedia(!!video);
    } catch (err) {
      live = null;
      document.body.classList.remove("in-call");
      notifyProfile(err.message);
      return;
    }
    call.avatar = null;
    await loadIce();
    const overlay = buildCallScreen(call);
    document.body.append(overlay);
    try {
      const data = await api(`/calls/${encodeURIComponent(username)}`, { method: "POST", body: JSON.stringify({ video: !!video }) });
      if (live !== call) return;
      call.id = data.call.id;
      call.avatar = data.call.callee.avatar;
      call.name = data.call.callee.name || name;
      if (call.refs) call.refs.status.textContent = "Ringing…";
      startTone("ringback");
      watchCall(call);
    } catch (err) {
      finishCall(err.message, false);
    }
  }

  // ---- Ringing: the caller hears a ringback tone until the call is answered; the callee hears a ringtone and feels it buzz ----
  let toneTimers = [];
  let toneCtx = null;
  let toneVibe = 0;
  function stopTone() {
    toneTimers.forEach((t) => { clearTimeout(t); clearInterval(t); });
    toneTimers = [];
    if (toneVibe) { clearInterval(toneVibe); toneVibe = 0; }
    if (navigator.vibrate) navigator.vibrate(0);
    if (toneCtx) { const ctx = toneCtx; toneCtx = null; ctx.close().catch(() => {}); }
  }
  // kind: "ringback" (you are calling) or "ringtone" (someone is calling you)
  function startTone(kind) {
    stopTone();
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) {
      try {
        const ctx = new Ctx();
        toneCtx = ctx;
        ctx.resume().catch(() => {});
        const gain = ctx.createGain();
        gain.gain.value = 0;
        gain.connect(ctx.destination);
        const freqs = kind === "ringtone" ? [480, 620] : [440, 480];
        freqs.forEach((f) => { const o = ctx.createOscillator(); o.frequency.value = f; o.connect(gain); o.start(); });
        const onMs = kind === "ringtone" ? 1200 : 1000;
        const offMs = kind === "ringtone" ? 2200 : 3000;
        const beat = () => {
          if (toneCtx !== ctx) return;
          gain.gain.setTargetAtTime(0.14, ctx.currentTime, 0.01);
          toneTimers.push(setTimeout(() => { if (toneCtx === ctx) gain.gain.setTargetAtTime(0, ctx.currentTime, 0.01); }, onMs));
          toneTimers.push(setTimeout(beat, onMs + offMs));
        };
        beat();
      } catch (_) { /* audio is not available here; the screen still shows the call */ }
    }
    if (navigator.vibrate) {
      const buzz = kind === "ringtone" ? [500, 250, 500, 1200] : [60];
      navigator.vibrate(buzz);
      toneVibe = setInterval(() => navigator.vibrate(buzz), kind === "ringtone" ? 3700 : 4000);
    }
  }

  // Someone is calling this phone: slide right to answer, slide left to decline. No buttons.
  function showRinging(call) {
    startTone("ringtone");
    const caller = call.caller;
    const who = caller.name || caller.username;
    const track = el("div", { class: "ic-slide ic-swipe" });
    const handle = el("div", { class: "ic-handle", "aria-label": "Slide right to answer, left to decline", role: "slider", tabindex: "0" }, [el("span", { html: CI.chevrons })]);
    const hintLeft = el("span", { class: "ic-hint ic-hint-left", text: "decline" });
    const hintRight = el("span", { class: "ic-hint ic-hint-right", text: "answer" });
    track.append(hintLeft, hintRight, handle);
    const overlay = el("div", { class: "ic-call is-incoming" + (call.video ? " is-video" : " is-voice"), role: "dialog", "aria-label": "Incoming call" }, [
      el("div", { class: "ic-top" }, [
        el("p", { class: "ic-kicker", text: call.video ? "Incoming video call" : "Incoming voice call" }),
        el("h2", { class: "ic-name", text: who }),
        el("p", { class: "ic-status", text: "Zynk" }),
      ]),
      el("div", { class: "ic-avatar" }, [avatarEl(caller.avatar || null, who, 150)]),
      el("div", { class: "ic-pad" }),
      track,
    ]);
    ringing = { call, overlay };
    document.body.append(overlay);
    document.body.classList.add("in-call");

    const pad = 4;
    const size = () => handle.offsetWidth || 64;
    const centre = () => Math.max(pad, (track.clientWidth - size()) / 2);
    const far = () => Math.max(pad, track.clientWidth - size() - pad);
    requestAnimationFrame(() => { handle.style.left = centre() + "px"; });
    const showHints = (x) => {
      const c = centre();
      hintRight.style.opacity = String(Math.max(0, Math.min(1, (x - c) / Math.max(1, far() - c))));
      hintLeft.style.opacity = String(Math.max(0, Math.min(1, (c - x) / Math.max(1, c - pad))));
    };
    let drag = null;
    handle.addEventListener("pointerdown", (e) => {
      drag = { x: e.clientX, base: parseFloat(handle.style.left) || centre(), id: e.pointerId };
      handle.setPointerCapture(e.pointerId);
      handle.classList.add("dragging");
    });
    handle.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const x = Math.min(far(), Math.max(pad, drag.base + (e.clientX - drag.x)));
      handle.style.left = x + "px";
      showHints(x);
    });
    const release = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const x = parseFloat(handle.style.left) || centre();
      drag = null;
      handle.classList.remove("dragging");
      const c = centre();
      if (x >= c + (far() - c) * 0.8) answerCall(call);
      else if (x <= c - (c - pad) * 0.8) dismissRinging(true);
      else { handle.style.left = c + "px"; showHints(c); }
    };
    handle.addEventListener("pointerup", release);
    handle.addEventListener("pointercancel", release);
  }

  function dismissRinging(declineIt) {
    stopTone();
    if (!ringing) return;
    const { call, overlay } = ringing;
    ringing = null;
    overlay.remove();
    document.body.classList.remove("in-call");
    if (declineIt) api(`/calls/${call.id}/decline`, { method: "POST", body: "{}" }).catch(() => {});
  }

  // You slid to answer: connect your microphone (and camera), then the caller's offer arrives and you reply
  async function answerCall(incoming) {
    stopTone();
    if (live) return;
    const call = { id: incoming.id, name: incoming.caller.name || incoming.caller.username, username: incoming.caller.username, avatar: incoming.caller.avatar, video: incoming.video, role: "callee", startedAt: Date.now(), cameraOn: !!incoming.video, muted: false, speaker: false, facing: "user" };
    try {
      await api(`/calls/${incoming.id}/accept`, { method: "POST", body: "{}" });
    } catch (err) {
      dismissRinging(false);
      notifyProfile(err.message);
      return;
    }
    try {
      call.local = await localMedia(!!incoming.video);
    } catch (err) {
      api(`/calls/${incoming.id}/end`, { method: "POST", body: "{}" }).catch(() => {});
      dismissRinging(false);
      notifyProfile(err.message);
      return;
    }
    await loadIce();
    dismissRinging(false);
    live = call;
    document.body.classList.add("in-call");
    const overlay = buildCallScreen(call);
    call.refs.status.textContent = "Connecting…";
    document.body.append(overlay);
    makePeer(call);
    watchCall(call);
  }

  // Looks every few seconds for a call ringing this phone
  async function checkRinging() {
    if (!session() || live || gcall || !document.body) return;
    let data;
    try {
      data = await api("/calls/state");
    } catch (_) {
      return;
    }
    if (ringing && !(data && data.incoming)) {
      // The caller gave up before you answered: that is a missed call.
      const gone = ringing.call;
      dismissRinging(false);
      recordMissed(gone.caller, gone.video);
      return;
    }
    const inc = data && data.incoming;
    if (inc && inc.caller && !ringing && !live) showRinging(inc);
  }

  function startRingWatch() {
    if (ringTimer) return;
    ringTimer = setInterval(checkRinging, RING_CHECK_MS);
  }
  startRingWatch();

  // ---------- Call log: calls you end are kept on this device ----------
  const CALLLOG_KEY = "zynk.calllog";
  function readCallLog() {
    try { const v = JSON.parse(localStorage.getItem(CALLLOG_KEY) || "[]"); return Array.isArray(v) ? v : []; } catch (_) { return []; }
  }
  function saveCallLog(list) {
    try { localStorage.setItem(CALLLOG_KEY, JSON.stringify(list.slice(0, 200))); } catch (_) { /* storage blocked */ }
  }
  function recordCall(name, video, startedAt, secs) {
    const list = readCallLog();
    list.unshift({ name: String(name), video: !!video, at: startedAt, secs: secs || 0 });
    saveCallLog(list);
  }
  function recordMissed(caller, video) {
    const list = readCallLog();
    list.unshift({ name: String(caller.name || caller.username), video: !!video, at: Date.now(), secs: 0, missed: true });
    saveCallLog(list);
  }
  function fmtCallWhen(ts) {
    const d = new Date(ts);
    const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return d.toDateString() === new Date().toDateString() ? time : d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + time;
  }
  function openCallLog() {
    const list = readCallLog();
    const body = el("div", { class: "soc-calllog" });
    // Contacts to call straight from here
    const people = el("div", { class: "soc-call-people" });
    if (!convos.length) {
      people.append(el("p", { class: "soc-note", text: "Add a contact with the + on Chats, then call them from here." }));
    } else {
      convos.forEach((friend) => {
        const name = displayName(friend);
        const voiceCall = el("button", { type: "button", class: "soc-call-start", "aria-label": "Voice call " + name, title: "Voice call", html: ICON_PHONE });
        const videoCall = el("button", { type: "button", class: "soc-call-start", "aria-label": "Video call " + name, title: "Video call", html: ICON_CAMERA });
        voiceCall.addEventListener("click", () => openCall(name, false, friend.username));
        videoCall.addEventListener("click", () => openCall(name, true, friend.username));
        people.append(el("div", { class: "soc-call-person" }, [
          avatarEl(friend.avatar, name, 42),
          el("span", { class: "soc-call-person-name", text: name }),
          voiceCall,
          videoCall,
        ]));
      });
    }
    body.append(el("p", { class: "soc-label", text: "Call someone" }), people);

    if (!list.length) {
      body.append(el("p", { class: "soc-note", text: "No calls yet. Calls you make will be listed here." }));
    } else {
      body.append(el("div", { class: "soc-action-list" }, list.map((c) => el("div", { class: "soc-call-entry" }, [
        el("span", { class: "soc-call-entry-icon", html: ICON_PHONE }),
        el("span", { class: "soc-call-entry-text" }, [
          el("strong", { class: c.missed ? "soc-call-missed" : "", text: c.name }),
          el("small", { class: c.missed ? "soc-call-missed" : "", text: (c.missed ? "Missed · " : "") + fmtCallWhen(c.at) + (c.missed ? "" : " · " + fmtClock(c.secs || 0)) }),
        ]),
      ]))));
      const clear = el("button", { type: "button", class: "soc-btn soc-danger", text: "Clear call log" });
      clear.addEventListener("click", () => { saveCallLog([]); openCallLog(); });
      body.append(clear);
    }
    openSheetWith("Calls", body);
  }
  function openStorage() {
    const count = (key) => {
      try {
        const v = JSON.parse(localStorage.getItem(key) || "null");
        return Array.isArray(v) ? v.length : v && typeof v === "object" ? Object.keys(v).length : 0;
      } catch (_) { return 0; }
    };
    const body = el("div", { class: "soc-storage" }, [
      el("p", { class: "soc-note", text: `Saved on this device: ${count(CALLLOG_KEY)} calls, ${count("zynk.drafts")} drafts, ${count("zynk.pinned")} pinned chats, ${count("zynk.archived")} archived chats.` }),
    ]);
    const clearLog = el("button", { type: "button", class: "soc-btn soc-ghost", text: "Clear call log" });
    clearLog.addEventListener("click", () => { saveCallLog([]); openStorage(); });
    const clearDrafts = el("button", { type: "button", class: "soc-btn soc-ghost", text: "Clear saved drafts" });
    clearDrafts.addEventListener("click", () => { try { localStorage.removeItem("zynk.drafts"); } catch (_) { /* blocked */ } openStorage(); });
    body.append(clearLog, clearDrafts);
    openSheetWith("Storage & Data", body);
  }
  // The search bar is always shown, so the header has no search or call-log icon. The plus sits beside the search bar.
  function renderHeaderActions() {
    const wrap = document.querySelector(".search-wrap");
    if (wrap && !wrap.querySelector(".soc-search-plus")) {
      const plus = el("button", { type: "button", class: "soc-search-plus", "aria-label": "Add contact", title: "Add contact", html: ICON_PLUS });
      plus.addEventListener("click", () => openPeople());
      plus.classList.toggle("has-request", requestCount > 0);
      wrap.append(plus);
    }
  }

  // A small purple dot on the "+" while someone has sent a friend request and it is still waiting.
  let requestCount = 0;
  function paintRequestDots() {
    document.querySelectorAll(".soc-search-plus").forEach((btn) => {
      btn.classList.toggle("has-request", requestCount > 0);
      btn.setAttribute("aria-label", requestCount > 0 ? "Add contact, friend requests waiting" : "Add contact");
    });
  }
  async function refreshRequestDot() {
    if (!session()) { requestCount = 0; paintRequestDots(); return; }
    try {
      const data = await api("/friends");
      requestCount = (data.incoming || []).length;
    } catch (_) { return; }
    paintRequestDots();
  }
  setInterval(() => { if (!document.hidden) refreshRequestDot(); }, 15000);

  function wireCallButtons() {
    const vb = $("video-btn");
    if (vb && !vb.dataset.wired) {
      vb.dataset.wired = "1";
      vb.addEventListener("click", () => openCall("zynk_ai", true));
    }
    const cb = $("call-btn");
    if (cb && !cb.dataset.wired) {
      cb.dataset.wired = "1";
      cb.addEventListener("click", () => openCall("zynk_ai", false));
    }
  }

  // Swipe from the left edge goes back, like the back arrow.
  function wireEdgeBack() {
    let startX = 0;
    let startY = 0;
    let edge = false;
    document.addEventListener("touchstart", (event) => {
      const touch = event.touches[0];
      edge = touch.clientX < 24;
      startX = touch.clientX;
      startY = touch.clientY;
    }, { passive: true });
    document.addEventListener("touchend", (event) => {
      if (!edge) return;
      edge = false;
      const touch = event.changedTouches[0];
      if (touch.clientX - startX < 70 || Math.abs(touch.clientY - startY) > 60) return;
      const app = document.querySelector(".app.show-chat");
      if (!app) return;
      const pane = document.querySelector(".soc-pane");
      const back = pane ? pane.querySelector(".back-btn") : document.getElementById("back-btn");
      if (back) back.click();
    }, { passive: true });
  }

  function openArchived() {
    const keys = [...readSet(ARCHIVE_KEY)];
    if (!keys.length) {
      openSheetWith("Archived chats", el("p", { class: "soc-note", text: "No archived chats." }));
      return;
    }
    openSheetWith("Archived chats", el("div", { class: "soc-action-list" }, keys.map((key) => {
      const friend = convos.find((f) => "dm:" + f.username === key);
      const group = groupsData.find((g) => "group:" + g.id === key);
      const name = friend ? displayName(friend) : group ? group.name : key;
      const btn = el("button", { type: "button", class: "soc-action-btn", text: "Unarchive " + name });
      btn.addEventListener("click", () => { toggleIn(ARCHIVE_KEY, key); renderConvos(); openArchived(); });
      return btn;
    })));
  }

  function renderTabBar() {
    const sidebar = document.querySelector(".sidebar");
    if (!sidebar || $("soc-tabs")) return;
    const chatsTab = el("button", { class: "soc-tab active", type: "button", "aria-label": "Chats" }, [
      el("span", { class: "soc-tab-icon", html: ICON_CHATS }), el("span", { text: "Chats" }),
    ]);
    const profileTab = el("button", { class: "soc-tab", type: "button", id: "profile-btn", "aria-label": "Profile" }, [
      el("span", { class: "soc-tab-icon", html: ICON_PROFILE }), el("span", { text: "Profile" }),
    ]);
    chatsTab.addEventListener("click", () => { closeDm(); document.querySelector(".app").classList.remove("show-chat"); window.scrollTo(0, 0); });
    const groupsTab = el("button", { class: "soc-tab", type: "button", "aria-label": "Groups" }, [
      el("span", { class: "soc-tab-icon", html: ICON_GROUPS }), el("span", { text: "Groups" }),
    ]);
    const updatesTab = el("button", { class: "soc-tab", type: "button", "aria-label": "Updates" }, [
      el("span", { class: "soc-tab-icon", html: ICON_UPDATES }), el("span", { text: "Updates" }),
    ]);
    const callsTab = el("button", { class: "soc-tab", type: "button", "aria-label": "Calls" }, [
      el("span", { class: "soc-tab-icon", html: ICON_PHONE }), el("span", { text: "Calls" }),
    ]);
    const tabs = el("nav", { class: "soc-tabs", id: "soc-tabs", "aria-label": "Main" }, [chatsTab, groupsTab, updatesTab, callsTab, profileTab]);
    document.body.append(tabs);
    setupLiquidTabs(tabs);
    // Closing the Profile sheet by any means (its own rows, a backdrop tap) moves the bar back to Chats.
    // Pressing another tab also closes the sheet, but that tab is already active, so nothing changes.
    const sheetEl = $("sheet");
    if (sheetEl && window.MutationObserver) {
      new MutationObserver(() => {
        const active = tabs.querySelector(".soc-tab.active");
        if (!tabSwitching && sheetEl.hidden && active && active.getAttribute("aria-label") === "Profile") showChatsTab();
      }).observe(sheetEl, { attributes: true, attributeFilter: ["hidden"] });
    }
    refreshMyAvatar();
  }

  // ---------- Bottom bar: one liquid pill that stretches and flows to the tab you press ----------

  let liquidLast = null;
  const PILL_PAD = 6;
  const reduceMotion = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // True while a tab press is closing the open sheet, so that close does not count as leaving the Profile
  let tabSwitching = false;
  function selectTab(tab) {
    tab.parentElement.querySelectorAll(".soc-tab").forEach((t) => t.classList.toggle("active", t === tab));
    const label = tab.getAttribute("aria-label");
    document.body.classList.toggle("in-profile", label === "Profile");
    document.body.classList.toggle("in-calls", label === "Calls");
  }

  function moveLiquid(tabsEl, animate) {
    const blob = tabsEl.querySelector(".soc-liquid-blob");
    const active = tabsEl.querySelector(".soc-tab.active");
    if (!blob || !active) return;
    // The pill sits a little inside its tab, so it never runs out to the edge of the bar
    const to = { left: active.offsetLeft + PILL_PAD, width: active.offsetWidth - PILL_PAD * 2 };
    const from = liquidLast || to;
    liquidLast = to;
    blob.style.left = to.left + "px";
    blob.style.width = to.width + "px";
    if (!animate || reduceMotion() || (from.left === to.left && from.width === to.width)) return;
    // The pill first stretches across the gap, then gathers into the new tab, like liquid running over.
    const left = Math.min(from.left, to.left);
    const right = Math.max(from.left + from.width, to.left + to.width);
    blob.animate(
      [
        { left: from.left + "px", width: from.width + "px" },
        { left: left + "px", width: right - left + "px", offset: 0.42 },
        { left: to.left + "px", width: to.width + "px" },
      ],
      { duration: 380, easing: "cubic-bezier(.2,.85,.25,1)" }
    );
  }

  // Back on the chat list: the pill slides back to Chats.
  function showChatsTab() {
    const tabsEl = $("soc-tabs");
    const chats = tabsEl && tabsEl.querySelector(".soc-tab[aria-label='Chats']");
    if (chats && !chats.classList.contains("active")) {
      selectTab(chats);
      moveLiquid(tabsEl, true);
    }
  }

  function setupLiquidTabs(tabsEl) {
    const liquid = el("span", { class: "soc-liquid", "aria-hidden": "true" }, [el("span", { class: "soc-liquid-blob" })]);
    tabsEl.prepend(liquid);
    liquidLast = null;
    moveLiquid(tabsEl, false);
    const blob = () => tabsEl.querySelector(".soc-liquid-blob");
    const tabsList = () => Array.from(tabsEl.querySelectorAll(".soc-tab"));
    let drag = null;

    // Press: the pill squashes like liquid under a finger. Drag: it follows the finger. Release: it flows to the nearest tab.
    tabsEl.addEventListener("pointerdown", (e) => {
      if (!e.target.closest(".soc-tab")) return;
      const b = blob();
      drag = { id: e.pointerId, moved: false, captured: false };
      b.style.transition = "none";
      b.classList.add("pressed");
    });
    tabsEl.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const b = blob();
      const rect = tabsEl.getBoundingClientRect();
      const width = b.offsetWidth;
      const x = e.clientX - rect.left;
      const left = Math.max(6, Math.min(rect.width - width - 6, x - width / 2));
      if (!drag.captured) {
        // Capture only for a real drag: capturing on press would move the click to the bar and the tap would do nothing.
        try { tabsEl.setPointerCapture(e.pointerId); drag.captured = true; } catch (_) { /* not needed */ }
      }
      drag.moved = true;
      b.style.left = left + "px";
    });
    const finish = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const b = blob();
      const wasMoved = drag.moved;
      drag = null;
      b.classList.remove("pressed");
      b.style.transition = "";
      if (!wasMoved) return; // a plain tap: the click handler below moves it
      const center = b.offsetLeft + b.offsetWidth / 2;
      let nearest = null;
      let best = Infinity;
      for (const t of tabsList()) {
        const d = Math.abs(t.offsetLeft + t.offsetWidth / 2 - center);
        if (d < best) { best = d; nearest = t; }
      }
      if (nearest && !nearest.classList.contains("active")) {
        selectTab(nearest);
        moveLiquid(tabsEl, true);
        openTab(nearest);
      } else {
        moveLiquid(tabsEl, true);
      }
    };
    tabsEl.addEventListener("pointerup", finish);
    tabsEl.addEventListener("pointercancel", finish);

    tabsEl.addEventListener("click", (e) => {
      const tab = e.target.closest(".soc-tab");
      if (!tab || tab.classList.contains("active")) return;
      selectTab(tab);
      moveLiquid(tabsEl, true);
      openTab(tab);
    });
    // Each tab's own action (open the list, the groups, the profile) runs whichever way it was chosen.
    function openTab(tab) {
      const icon = tab.querySelector(".soc-tab-icon");
      if (icon && icon.animate && !reduceMotion()) {
        icon.animate([{ transform: "scale(.8)" }, { transform: "scale(1.14)" }, { transform: "scale(1)" }], {
          duration: 460,
          easing: "ease-out",
        });
      }
      const label = tab.getAttribute("aria-label");
      const live = document.querySelector(".soc-call .soc-call-btn.end");
      if (live) live.click(); // leaving for another tab hangs up, so no call is left running behind it
      tabSwitching = true;
      closeOverlays();
      if (label === "Chats") { /* the chat list is already in view */ }
      else if (label === "Groups") openGroups();
      else if (label === "Updates") openUpdates();
      else if (label === "Calls") openCallLog();
      else if (label === "Profile") openProfile();
      tabSwitching = false;
    }
    if (window.ResizeObserver) new ResizeObserver(() => moveLiquid(tabsEl, false)).observe(tabsEl);
  }

  function refreshMyAvatar() {
    const btn = $("profile-btn");
    if (!btn) return;
    const icon = avatarEl(me && me.avatar, me ? me.name : session() ? session().name : "", 26);
    if (statusData.mine && statusData.mine.length) icon.classList.add("soc-ringed", "fresh");
    btn.querySelector(".soc-tab-icon").replaceChildren(icon);
  }

  // ---------- Sheet helpers (the sheet is shared with app.js) ----------

  function openSheetWith(title, body) {
    if (window.zynkSetSheetBack) window.zynkSetSheetBack(null);
    // Icons that belong to one sheet (such as the Profile's QR and edit) do not carry over to the next one.
    const sheetHead = $("sheet").querySelector(".sheet-head");
    if (sheetHead) {
      sheetHead.classList.remove("soc-sheet-head-profile");
      sheetHead.querySelectorAll(".soc-head-actions").forEach((node) => node.remove());
    }
    $("sheet-title").textContent = title;
    $("sheet-body").replaceChildren(body);
    $("sheet").hidden = false;
    // Panels opened from the Profile return to the Profile with the back arrow, not to the chats
    if (document.body.classList.contains("in-profile") && title !== "Profile" && window.zynkSetSheetBack) {
      window.zynkSetSheetBack(openProfile);
    }
  }

  // zynk_ai Settings, drawn inside the Profile: custom prompts, voice replies and memory
  function zynkSettingsPanel() {
    const wrap = el("div", { class: "soc-profile soc-zynk-settings" });
    const readKey = (key) => { try { return localStorage.getItem(key) || ""; } catch (_) { return ""; } };

    const promptBox = el("textarea", { class: "soc-zynk-prompt", rows: "4", maxlength: "1200", placeholder: "For example: answer in short sentences, in plain English." });
    promptBox.value = readKey("zynk.prompt");
    const promptStatus = el("p", { class: "soc-note" });
    const savePrompt = el("button", { type: "button", class: "soc-btn", text: "Save instructions" });
    savePrompt.addEventListener("click", () => {
      try { localStorage.setItem("zynk.prompt", promptBox.value.trim()); promptStatus.textContent = "Saved. Zynk follows these in every chat."; }
      catch (_) { promptStatus.textContent = "Could not save on this device."; }
    });

    const voiceOn = () => readKey("zynk.voice") === "on";
    const voice = el("button", { type: "button", class: "soc-btn soc-ghost" });
    const paintVoice = () => {
      voice.textContent = voiceOn() ? "Read replies aloud: on" : "Read replies aloud: off";
      voice.setAttribute("aria-pressed", String(voiceOn()));
    };
    voice.addEventListener("click", () => {
      try { localStorage.setItem("zynk.voice", voiceOn() ? "off" : "on"); } catch (_) { /* storage blocked */ }
      paintVoice();
    });
    paintVoice();

    const memNote = el("p", { class: "soc-note", text: "Loading memory…" });
    const memList = el("div", { class: "soc-memory-list" });
    const forgetAll = el("button", { type: "button", class: "soc-btn soc-ghost", text: "Forget everything" });
    forgetAll.hidden = true;
    forgetAll.addEventListener("click", async () => {
      try {
        await api("/memory", { method: "DELETE" });
        memList.replaceChildren();
        forgetAll.hidden = true;
        memNote.textContent = "Nothing yet. Tell Zynk about yourself and it will remember.";
      } catch (err) { memNote.textContent = err.message; }
    });
    api("/memory").then((data) => {
      if (!data.enabled) { memNote.textContent = "Memory is off. Add a database to turn it on."; return; }
      if (!data.facts || !data.facts.length) { memNote.textContent = "Nothing yet. Tell Zynk about yourself and it will remember."; return; }
      memNote.textContent = "Zynk remembers these things about you. Forget any you do not want kept.";
      forgetAll.hidden = false;
      data.facts.forEach((item) => {
        const forget = el("button", { type: "button", class: "soc-btn soc-ghost soc-memory-forget", text: "Forget" });
        const row = el("div", { class: "soc-memory-row" }, [el("span", { text: item.fact }), forget]);
        forget.addEventListener("click", async () => {
          try { await api(`/memory/${item.id}`, { method: "DELETE" }); row.remove(); }
          catch (err) { memNote.textContent = err.message; }
        });
        memList.append(row);
      });
    }).catch(() => { memNote.textContent = "Memory is not available right now."; });

    const section = (title, note, children) => el("div", { class: "soc-zynk-section" }, [el("h4", { text: title }), note, ...children]);
    // The assistant's name: change it to anything you like. The letter in its avatar stays Z.
    const nameField = el("input", { type: "text", maxlength: "24", placeholder: "zynk_ai", "aria-label": "Assistant name" });
    nameField.value = readKey("zynk.aiName");
    const nameStatus = el("p", { class: "soc-note" });
    const saveName = el("button", { type: "button", class: "soc-btn", text: "Save name" });
    saveName.addEventListener("click", () => {
      const clean = nameField.value.trim().slice(0, 24);
      try {
        if (clean) localStorage.setItem("zynk.aiName", clean);
        else localStorage.removeItem("zynk.aiName");
        nameStatus.textContent = clean ? "Saved. Your assistant is now " + clean + "." : "Reset to zynk_ai.";
        window.dispatchEvent(new CustomEvent("zynk:bot-name"));
      } catch (_) { nameStatus.textContent = "Could not save on this device."; }
    });
    wrap.append(
      section("Assistant name", el("p", { class: "soc-note", text: "Name shown on your assistant's chat. Leave it empty to use zynk_ai." }), [nameField, saveName, nameStatus]),
      section("Custom prompts", el("p", { class: "soc-note", text: "Tell Zynk how to answer. Zynk follows these instructions in every chat on this device." }), [promptBox, savePrompt, promptStatus]),
      section("Voice", el("p", { class: "soc-note", text: "When this is on, each reply from Zynk is read aloud on this device." }), [voice]),
      section("Memory", memNote, [memList, forgetAll]),
    );
    return wrap;
  }

  function signedOutNote() {
    return el("p", { class: "soc-note", text: "Sign in to add friends and send messages." });
  }

  // ---------- Your profile ----------

  // Resizes a background picture to fit the profile upload limit
  function shrinkCover(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("That picture could not be opened."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Choose a picture (JPEG, PNG or WebP)."));
        img.onload = () => {
          const scale = Math.min(1, 960 / Math.max(img.width, img.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
          let url = canvas.toDataURL("image/jpeg", 0.72);
          if (url.length > 380000) url = canvas.toDataURL("image/jpeg", 0.5);
          if (url.length > 400000) reject(new Error("That picture is too large. Choose a smaller one."));
          else resolve(url);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  // Picks a new profile picture or background picture, saves it, and redraws the Profile
  function pickProfilePicture(kind) {
    const input = el("input", { type: "file", accept: "image/*", hidden: "" });
    document.body.append(input);
    input.addEventListener("change", async () => {
      const file = input.files && input.files[0];
      input.remove();
      if (!file) return;
      try {
        const url = kind === "cover" ? await shrinkCover(file) : await shrinkPhoto(file);
        const data = await api("/me/profile", { method: "PUT", body: JSON.stringify(kind === "cover" ? { cover: url } : { avatar: url }) });
        me = data.profile;
        refreshMyAvatar();
        openProfile();
      } catch (err) {
        notifyProfile(err.message);
      }
    });
    input.click();
  }

  // A short message over the Profile, for a failed upload
  function notifyProfile(text) {
    const note = el("div", { class: "zy-toast", role: "status", text });
    document.body.append(note);
    setTimeout(() => note.remove(), 2800);
  }

  function openProfile() {
    if (!session()) {
      const guestBody = el("div", { class: "soc-profile" }, [signedOutNote()]);
      openSheetWith("Your profile", guestBody);
      attachPrivacy(guestBody);
      return;
    }
    const who = session();
    const stat = (value, label) => el("span", { class: "soc-stat-pill" }, [el("strong", { text: String(value) }), el("span", { text: " " + label })]);
    // Full-width background picture across the top; the profile picture sits on its lower left.
    // Tap the background to change it, tap the picture to change it.
    const cover = el("div", { class: "soc-cover", role: "button", "aria-label": "Change background picture", title: "Change background picture" });
    if (me && me.cover) cover.style.backgroundImage = `url("${me.cover}")`;
    cover.addEventListener("click", () => pickProfilePicture("cover"));
    const picture = el("div", { class: "soc-hero2-avatar", role: "button", "aria-label": "Change profile picture", title: "Change profile picture" }, [
      avatarEl(me && me.avatar, me ? me.name : who.name, 112),
    ]);
    picture.addEventListener("click", () => pickProfilePicture("avatar"));
    const hero = el("div", { class: "soc-hero2" }, [
      cover,
      picture,
      el("div", { class: "soc-hero2-name" }, [
        el("h3", { class: "soc-hero2-title", text: me ? me.name : who.name }),
        headIcon("Edit name", ICON_PENCIL, () => openEditProfile()),
      ]),
      el("p", { class: "soc-hero2-handle", text: "@" + who.username }),
      el("div", { class: "soc-hero2-stats" }, [
        stat(convos.length, "Chats"),
        stat(groupsData.length, "Groups"),
        stat((statusData.mine || []).length, "Updates"),
      ]),
    ]);
    const settings = el("div", { class: "soc-settings-card" }, [
      profileRow(ICON_LOCK, "Account & Security", localStorage.getItem(LOCK_KEY) ? "PIN lock is on" : "PIN lock is off", () => openSheetWith("Account & Security", el("div", { class: "soc-account-panel" }, [appLockPanel(), logoutButton()]))),
      profileRow(ICON_EYE, "Privacy", "Last seen, disappearing messages, location", () => openSheetWith("Privacy", privacyPanel())),
      profileRow(ICON_BRUSH, "Appearance", "Theme, accent colour, wallpaper, text size", () => openSheetWith("Appearance", appearancePanel())),
      profileRow(ICON_PEOPLE, "Accounts", "Switch or add an account", () => { $("sheet").hidden = true; const b = $("accounts-btn"); if (b) b.click(); if (window.zynkSetSheetBack) window.zynkSetSheetBack(openProfile); }),
      profileRow(ICON_GEAR, "Settings", "App settings", () => { $("sheet").hidden = true; const b = $("settings-btn"); if (b) b.click(); if (window.zynkSetSheetBack) window.zynkSetSheetBack(openProfile); }),
      profileRow(ICON_DB, "Archived chats", "Chats you put away", openArchived),
      profileRow(ICON_SPARK, "zynk_ai Settings", "Custom prompts, voice, memory", () => openSheetWith("zynk_ai Settings", zynkSettingsPanel())),
      profileRow(ICON_BELL, "Notifications & Sounds", "Alerts, tones, vibration", () => openSheetWith("Notifications & Sounds", notifyPanel())),
      profileRow(ICON_DB, "Storage & Data", "Call log, drafts, saved data", () => openStorage()),
    ]);
    openSheetWith("Profile", el("div", { class: "soc-profile soc-profile-home" }, [hero, settings]));
    const head = $("sheet").querySelector(".sheet-head");
    if (head) {
      head.classList.add("soc-sheet-head-profile");
      head.append(el("div", { class: "soc-head-actions" }, [
        headIcon("Show your handle", ICON_QR, () => openSheetWith("Your handle", el("p", { class: "soc-note", text: `Friends can find you with @${who.username}.` }))),
        headIcon("Edit profile", ICON_PENCIL, () => openEditProfile()),
      ]));
    }
  }

  function openEditProfile() {
    if (!session()) {
      const guestBody = el("div", { class: "soc-profile" }, [signedOutNote()]);
      openSheetWith("Your profile", guestBody);
      attachPrivacy(guestBody);
      return;
    }
    const body = el("div", { class: "soc-profile" });
    const preview = el("div", { class: "soc-big" });
    const fileInput = el("input", { type: "file", accept: "image/*", hidden: "" });
    const nameInput = el("input", { type: "text", maxlength: "40", value: me ? me.name : "", placeholder: "Your name" });
    const status = el("p", { class: "soc-note" });

    const paintPreview = () => preview.replaceChildren(avatarEl(me && me.avatar, me ? me.name : "", 96));

    async function save(avatar, label) {
      status.textContent = label;
      try {
        const data = await api("/me/profile", { method: "PUT", body: JSON.stringify({ avatar }) });
        me = data.profile;
        paintPreview();
        refreshMyAvatar();
        status.textContent = "Saved.";
      } catch (err) {
        status.textContent = err.message;
      }
    }

    fileInput.addEventListener("change", async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      status.textContent = "Preparing photo…";
      try {
        const url = await shrinkPhoto(file);
        await save(url, "Uploading…");
      } catch (err) {
        status.textContent = err.message;
      }
      fileInput.value = "";
    });

    const presetGrid = el("div", { class: "soc-presets" }, PRESETS.map((_, i) => {
      const btn = el("button", { type: "button", class: "soc-preset", "aria-label": `Avatar ${i + 1}` });
      btn.append(avatarEl(`preset:${i + 1}`, "", 48));
      btn.addEventListener("click", () => save(`preset:${i + 1}`, "Saving…"));
      return btn;
    }));

    const nameSave = el("button", { type: "button", class: "soc-btn", text: "Save name" });
    nameSave.addEventListener("click", async () => {
      status.textContent = "Saving…";
      try {
        const data = await api("/me/profile", { method: "PUT", body: JSON.stringify({ name: nameInput.value }) });
        me = data.profile;
        const updated = session();
        if (updated) {
          const list = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || "[]").map((a) =>
            String(a.id) === String(updated.id) ? { ...a, name: me.name } : a
          );
          localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list));
        }
        status.textContent = "Saved. zynk_ai will use this name.";
      } catch (err) {
        status.textContent = err.message;
      }
    });

    const choose = el("button", { type: "button", class: "soc-btn", text: "Choose a photo from gallery" });
    choose.addEventListener("click", () => fileInput.click());
    const remove = el("button", { type: "button", class: "soc-btn soc-ghost", text: "Remove picture" });
    remove.addEventListener("click", () => save("", "Removing…"));

    body.append(
      preview,
      el("div", { class: "soc-row" }, [choose, remove]),
      el("p", { class: "soc-label", text: "Or pick an avatar" }),
      presetGrid,
      el("p", { class: "soc-label", text: "Your name" }),
      nameInput,
      nameSave,
      status,
      locationBlock(),
      fileInput,
    );
    paintPreview();
    openSheetWith("Edit profile", body);
  }


  // Privacy: last seen, disappearing messages and location, then the account section and the privacy notice
  function privacyPanel() {
    const body = el("div", { class: "soc-profile soc-privacy-panel" });
    let state = { last_seen_visible: true, disappear_seconds: 0 };
    const status = el("p", { class: "soc-note", role: "status" });
    const seenRow = el("div", { class: "theme-choice", role: "group", "aria-label": "Last seen" });
    const timerRow = el("div", { class: "theme-choice", role: "group", "aria-label": "Disappearing messages" });
    const paint = () => {
      seenRow.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.value === String(state.last_seen_visible))));
      timerRow.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.value) === Number(state.disappear_seconds))));
    };
    const save = (patch) => {
      const before = state;
      state = { ...state, ...patch };
      paint();
      api("/me/privacy", { method: "PUT", body: JSON.stringify(patch) })
        .then((data) => { state = data; paint(); status.textContent = ""; })
        .catch((err) => { state = before; paint(); status.textContent = err.message; });
    };
    [["true", "Everyone"], ["false", "Nobody"]].forEach(([value, label]) => {
      const b = el("button", { type: "button", class: "theme-choice-btn", text: label });
      b.dataset.value = value;
      b.addEventListener("click", () => save({ last_seen_visible: value === "true" }));
      seenRow.append(b);
    });
    [["0", "Off"], ["86400", "24 hours"], ["604800", "7 days"], ["7776000", "90 days"]].forEach(([value, label]) => {
      const b = el("button", { type: "button", class: "theme-choice-btn", text: label });
      b.dataset.value = value;
      b.addEventListener("click", () => save({ disappear_seconds: Number(value) }));
      timerRow.append(b);
    });
    body.append(
      el("p", { class: "soc-label", text: "Last seen" }),
      el("p", { class: "soc-note", text: "Who can see when you were last online. Choosing Nobody also hides it from everyone." }),
      seenRow,
      el("p", { class: "soc-label", text: "Disappearing messages" }),
      el("p", { class: "soc-note", text: "New messages you send disappear after this time. Messages already sent stay until their time runs out." }),
      timerRow,
      status,
      locationBlock(),
    );
    attachPrivacy(body);
    paint();
    if (session()) api("/me/privacy").then((data) => { state = data; paint(); }).catch(() => {});
    return body;
  }

  // Appearance: theme, accent colour, text size, bubble corners and wallpaper, with a live preview
  const BUBBLE_KEY = "zynk.bubbles";
  function setBubbleStyle(value) {
    const style = value === "square" ? "square" : "round";
    document.documentElement.setAttribute("data-bubble", style);
    try { localStorage.setItem(BUBBLE_KEY, style); } catch (_) { /* storage blocked */ }
  }
  function bubbleStyle() {
    try { return localStorage.getItem(BUBBLE_KEY) === "square" ? "square" : "round"; } catch (_) { return "round"; }
  }
  setBubbleStyle(bubbleStyle());

  function appearancePanel() {
    const A = window.zynkAppearance;
    const body = el("div", { class: "soc-profile soc-appearance-panel" });
    const look = el("div", { class: "soc-look", "aria-hidden": "true" }, [
      el("div", { class: "soc-look-in", text: "How does this look?" }),
      el("div", { class: "soc-look-out", text: "Looks good to me." }),
    ]);
    const choiceRow = (label, options, current, onPick) => {
      const row = el("div", { class: "theme-choice", role: "group", "aria-label": label });
      const paint = () => row.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.value === String(current()))));
      options.forEach(([value, text]) => {
        const b = el("button", { type: "button", class: "theme-choice-btn", text });
        b.dataset.value = String(value);
        b.addEventListener("click", () => { onPick(value); paint(); });
        row.append(b);
      });
      paint();
      return row;
    };
    const swatches = el("div", { class: "swatch-row", role: "group", "aria-label": "Accent colour" });
    const paintSwatches = () => swatches.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.value === A.chatColour())));
    A.CHAT_COLOURS.forEach((option) => {
      const b = el("button", { type: "button", class: "swatch", "aria-label": option.name, title: option.name });
      b.dataset.value = option.name;
      b.style.background = option.value;
      b.addEventListener("click", () => { A.setChatColour(option.name); paintSwatches(); });
      swatches.append(b);
    });
    paintSwatches();
    body.append(
      look,
      el("p", { class: "soc-label", text: "Theme" }),
      el("p", { class: "soc-note", text: "Light, dark, or the same as your phone." }),
      choiceRow("Theme", [["system", "System"], ["light", "Light"], ["dark", "Dark"]], () => A.themeChoice(), (v) => A.applyTheme(v)),
      el("p", { class: "soc-label", text: "Accent colour" }),
      el("p", { class: "soc-note", text: "Colour of your messages and the send button." }),
      swatches,
      el("p", { class: "soc-label", text: "Text size" }),
      choiceRow("Text size", [[14, "Small"], [16, "Medium"], [18, "Large"], [20, "Largest"]], () => A.chatFontSize(), (v) => A.setChatFontSize(Number(v))),
      el("p", { class: "soc-label", text: "Bubble corners" }),
      choiceRow("Bubble corners", [["round", "Rounded"], ["square", "Square"]], () => bubbleStyle(), (v) => setBubbleStyle(v)),
      el("p", { class: "soc-label", text: "Chat wallpaper" }),
      wallpaperBox(),
    );
    return body;
  }

  // The account section and the privacy notice. The notice is plain text at the bottom, not in a box.
  function attachPrivacy(container) {
    const account = session();
    if (account) {
      const box = el("div", { class: "soc-delete-box" });
      const note = el("p", { class: "soc-note", text: "Deleting your account removes your chats, statuses, photos, voice notes and location from Zynk. This cannot be undone." });
      const field = el("input", { type: "text", autocomplete: "off", autocapitalize: "characters", placeholder: "Type DELETE", "aria-label": "Type DELETE to confirm" });
      const status = el("p", { class: "soc-note", role: "status" });
      const go = el("button", { type: "button", class: "soc-btn soc-danger", text: "Delete my account" });
      go.addEventListener("click", async () => {
        status.textContent = "Deleting…";
        try {
          await api("/me", { method: "DELETE", body: JSON.stringify({ confirm: field.value }) });
        } catch (err) {
          status.textContent = err.message;
          return;
        }
        forgetAccountOnDevice(account.id);
        location.reload();
      });
      box.append(note, field, go, status);
      container.append(box);
    }
    container.append(el("p", { class: "soc-privacy-foot" }, [el("a", { href: "/privacy", target: "_blank", rel: "noopener", text: "Privacy and cookies" })]));
  }

  // Removes an account and its local copy of the chats from this browser.
  function forgetAccountOnDevice(id) {
    try {
      const list = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || "[]").filter((a) => String(a.id) !== String(id));
      localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list));
      if (String(localStorage.getItem(ACTIVE_KEY)) === String(id)) localStorage.removeItem(ACTIVE_KEY);
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith("zynk.") && key.endsWith(`:${id}`)) localStorage.removeItem(key);
      }
    } catch (_) { /* storage blocked: the server copy is already gone */ }
  }

  // ---------- People: search, requests and friends ----------

  // A full-screen page with its own header; the body scrolls inside it.
  function closeScreen() {
    document.querySelectorAll(".soc-screen").forEach((node) => node.remove());
  }

  // Everything opened over the app (screens, sheet, photos, status, comments) closes when a tab is pressed.
  let activeStoryClose = null;
  function closeOverlays() {
    closeScreen();
    document.querySelectorAll(".soc-photo").forEach((node) => node.remove());
    if (activeStoryClose) activeStoryClose();
    const sheetEl = $("sheet");
    if (sheetEl && !sheetEl.hidden) { sheetEl.hidden = true; $("sheet-body").innerHTML = ""; }
  }

  // Drag down to close a full-screen layer, the way a sheet is closed on a phone.
  function swipeDownToClose(node, onClose) {
    let startY = null;
    let startX = 0;
    node.addEventListener("pointerdown", (e) => { startY = e.clientY; startX = e.clientX; });
    node.addEventListener("pointerup", (e) => {
      if (startY === null) return;
      const dy = e.clientY - startY;
      const dx = Math.abs(e.clientX - startX);
      startY = null;
      if (dy > 110 && dx < 70) onClose();
    });
  }

  // Tapping someone's picture: their update if they have one, otherwise the photo full size.
  function tapToView(box, user) {
    box.style.cursor = "pointer";
    box.addEventListener("click", (event) => {
      event.stopPropagation();
      const entry = (statusData.friends || []).find((f) => f.user.username === user.username);
      if (entry) openStory(entry.items, 0, entry.user);
      else openPhoto(user);
    });
    return box;
  }

  function openPhoto(user) {
    document.querySelectorAll(".soc-photo").forEach((node) => node.remove());
    const name = displayName(user);
    const frame = el("div", { class: "soc-photo-frame" }, [avatarEl(user.avatar, name, Math.min(320, window.innerWidth - 48))]);
    const overlay = el("div", { class: "soc-photo", role: "dialog", "aria-label": name }, [
      frame, el("p", { class: "soc-photo-name", text: name }), el("p", { class: "soc-photo-handle", text: "@" + user.username }),
    ]);
    const shut = () => overlay.remove();
    overlay.addEventListener("click", (event) => { if (event.target === overlay) shut(); });
    document.body.append(overlay);
  }

  // Every full-screen page has a back arrow on the left that returns to the page underneath.
  function screenBack() {
    const b = el("button", { type: "button", class: "icon-btn soc-screen-back", "aria-label": "Back", title: "Back", html: BACK_SVG });
    b.addEventListener("click", () => closeScreen());
    return b;
  }

  function openScreen(title, body) {
    document.querySelectorAll(".soc-screen").forEach((node) => node.remove());
    const screen = el("section", { class: "soc-screen", role: "dialog", "aria-label": title }, [
      el("header", { class: "soc-screen-head" }, [screenBack(), el("h2", { class: "soc-screen-title", text: title })]),
      el("div", { class: "soc-screen-body" }, [body]),
    ]);
    document.body.append(screen);
    return screen;
  }

  async function openPeople() {
    if (!session()) {
      openScreen("Contacts", signedOutNote());
      return;
    }
    const body = el("div", { class: "soc-people" });
    let friendNames = new Set();
    const searchInput = el("input", { type: "search", placeholder: "Search by username", autocapitalize: "none", autocorrect: "off", spellcheck: "false" });
    const results = el("div", { class: "soc-list" });
    const lists = el("div", { class: "soc-lists", text: "Loading…" });
    body.append(el("div", { class: "soc-search" }, searchInput), results, lists);
    openScreen("Contacts", body);

    async function reload() {
      try {
        const data = await api("/friends");
        requestCount = (data.incoming || []).length;
        paintRequestDots();
        friendNames = new Set((data.friends || []).map((user) => user.username));
        lists.replaceChildren(
          section("Requests for you", data.incoming, (user) => [
            button("Accept", async () => { await api("/friends/respond", { method: "POST", body: JSON.stringify({ username: user.username, accept: true }) }); reload(); }),
            button("Decline", async () => { await api("/friends/respond", { method: "POST", body: JSON.stringify({ username: user.username, accept: false }) }); reload(); }, true),
          ]),
          section("Friends", data.friends, (user) => [
            button("Message", () => { closeScreen(); openDm(user); }),
            button("Remove", async () => { await api("/friends/remove", { method: "POST", body: JSON.stringify({ username: user.username }) }); reload(); }, true),
          ]),
          section("Sent requests", data.outgoing, () => [el("span", { class: "soc-pending", text: "Waiting" })]),
        );
      } catch (err) {
        lists.replaceChildren(
          el("p", { class: "soc-note", text: err.message }),
          button("Try again", () => { lists.textContent = "Loading…"; return reload(); }),
        );
      }
    }

    function section(title, users, actions) {
      if (!users || users.length === 0) return el("div", { class: "soc-section" }, [el("p", { class: "soc-label", text: title }), el("p", { class: "soc-note", text: "None yet." })]);
      return el("div", { class: "soc-section" }, [
        el("p", { class: "soc-label", text: title }),
        ...users.map((user) => userRow(user, actions(user))),
      ]);
    }

    function button(label, onClick, ghost = false) {
      const btn = el("button", { type: "button", class: ghost ? "soc-btn soc-ghost" : "soc-btn", text: label });
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try { await onClick(); } catch (err) { results.textContent = err.message; }
        btn.disabled = false;
      });
      return btn;
    }

    let timer = null;
    let searchSeq = 0;
    searchInput.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const q = searchInput.value.trim();
        const seq = ++searchSeq;
        if (q.length < 2) {
          results.replaceChildren();
          lists.hidden = false;
          return;
        }
        // While a search is on, only its results show: the friends lists wait underneath.
        lists.hidden = true;
        results.replaceChildren(el("p", { class: "soc-note", text: "Searching…" }));
        try {
          const data = await api(`/users/search?q=${encodeURIComponent(q)}`);
          if (seq !== searchSeq) return; // a newer search has been typed since
          results.replaceChildren(
            ...(data.users.length
              ? data.users.map((user) => userRow(user, friendNames.has(user.username) ? [button("Message", () => { closeScreen(); openDm(user); })] : [button("Add", async () => {
                  const res = await api("/friends/request", { method: "POST", body: JSON.stringify({ username: user.username }) });
                  results.textContent = res.status === "accepted" ? `You and ${user.username} are now friends.` : `Request sent to ${user.username}.`;
                  reload();
                })]))
              : [el("p", { class: "soc-note", text: "No one found with that name." })]),
          );
        } catch (err) {
          if (seq === searchSeq) {
            results.replaceChildren(
              el("p", { class: "soc-note", text: err.message }),
              button("Try again", () => searchInput.dispatchEvent(new Event("input"))),
            );
          }
        }
      }, 120);
    });

    reload();
  }

  function userRow(user, actions) {
    return el("div", { class: "soc-row-user" }, [
      presenceAvatar(tapToView(ringAvatar(avatarEl(user.avatar, displayName(user), 44), user.username), user), user),
      el("div", { class: "soc-meta" }, [
        el("div", { class: "soc-name", text: displayName(user) }),
        el("div", { class: "soc-handle", text: "@" + user.username }),
      ]),
      el("div", { class: "soc-actions" }, actions),
    ]);
  }

  // ---------- Direct messages with a friend: the same layout as Zynk's chat ----------
  // The chat opens in the chat panel, with Zynk's header, bubbles and composer.

  let dm = null; // the open conversation: {user, pane, list, input, error, timer, stopRecording}
  const msgCache = {}; // username -> the last messages loaded, so a chat opens instantly

  // The name you see for someone: your own name for them, otherwise their name, otherwise their username.
  function displayName(person) {
    return (person && (person.nickname || person.name || person.username)) || "";
  }

  function timeOf(iso) {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  // ---------- Shared chat pieces: rows, photos and videos, reactions, voice notes, sending ----------
  const REACTION_EMOJI = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
  const MORE_REACTIONS = ["🔥", "👏", "🎉", "😡", "🤔", "💯", "😍", "😎", "🥳", "🙌", "👌", "🤣", "😭", "💀", "✅", "❌", "🤝", "🫡"];
  const ICON_VIDEO = svg('<rect x="3" y="7" width="12" height="10" rx="2"/><path d="M15 11l6-3.5v9L15 13"/>');
  const ICON_CAMERA = svg('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>');
  const CHAT_POLL_MS = 2000;
  let reactPop = null;
  let lastHoldAt = 0; // a hold that opened the reactions must not also open a photo

  function closeReactPop() {
    if (reactPop) {
      reactPop.remove();
      reactPop = null;
    }
  }
  document.addEventListener("pointerdown", (event) => {
    if (reactPop && !reactPop.contains(event.target)) closeReactPop();
  }, true);

  function msgSignature(msg) {
    return [msg.id, msg.read ? 1 : 0, msg.pending ? 1 : 0, msg.progress || "", JSON.stringify(msg.reactions || []), msg.reply ? msg.reply.text : ""].join("|");
  }

  // Paints a chat, reusing each row until its content changes, so polling never rebuilds the whole list.
  function makeThread(list, build) {
    let built = new Map();
    return function paint(messages) {
      const next = new Map();
      const nodes = messages.map((msg) => {
        const sig = msgSignature(msg);
        const hit = built.get(msg.id);
        const node = hit && hit.sig === sig ? hit.node : build(msg);
        next.set(msg.id, { sig, node });
        return node;
      });
      built = next;
      if (nodes.length !== list.children.length || nodes.some((node, i) => node !== list.children[i])) {
        list.replaceChildren(...nodes);
      }
    };
  }

  function reactionChips(msg, pick) {
    if (!msg.reactions || !msg.reactions.length) return null;
    return el("div", { class: "soc-reacts" }, msg.reactions.map((r) => {
      const chip = el("button", { type: "button", class: "soc-react" + (r.mine ? " mine" : ""), text: `${r.emoji} ${r.count}` });
      chip.addEventListener("click", (event) => { event.stopPropagation(); pick(r.emoji); });
      return chip;
    }));
  }

  // What a reply shows of the message it answers.
  function quoteText(msg) {
    if (msg.kind === "voice") return "Voice note";
    if (msg.kind === "image") return "Photo";
    if (msg.kind === "video") return "Video";
    return String(msg.text || "").slice(0, 140);
  }

  function showReactPop(anchor, msg, pick, reply, menuItems = []) {
    closeReactPop();
    const choose = (emoji) => { closeReactPop(); pick(emoji); };
    const emojiButton = (emoji) => {
      const btn = el("button", { type: "button", class: "soc-react-opt", text: emoji, "aria-label": `React ${emoji}` });
      btn.addEventListener("click", (event) => { event.stopPropagation(); choose(emoji); });
      return btn;
    };
    const quick = REACTION_EMOJI.map(emojiButton);
    const more = el("button", { type: "button", class: "soc-react-opt soc-react-plus", text: "+", "aria-label": "More reactions" });
    const extra = el("div", { class: "soc-react-more", hidden: "" }, MORE_REACTIONS.map(emojiButton));
    const replyBtn = el("button", { type: "button", class: "soc-react-reply", text: "Reply" });
    replyBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      closeReactPop();
      if (reply) reply(msg);
    });
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      extra.hidden = !extra.hidden;
      place();
    });
    const pop = el("div", { class: "soc-react-pop", role: "menu", "aria-label": "React to this message" },
      [...quick, more, replyBtn, ...menuItems.map(menuButton), extra]);
    document.body.append(pop);
    reactPop = pop;
    function place() {
      const box = anchor.getBoundingClientRect();
      const width = pop.offsetWidth;
      const left = Math.max(8, Math.min(window.innerWidth - width - 8, msg.mine ? box.right - width : box.left));
      pop.style.left = `${left}px`;
      pop.style.top = `${Math.max(8, box.top - pop.offsetHeight - 10)}px`;
    }
    place();
  }

  // One gesture layer per message row: hold for 2 seconds for reactions,
  // or swipe the message to the right to reply to it.
  function holdToReact(row, bubble, msg, pick, reply, menuItems = []) {
    let timer = 0;
    let down = null; // {x, y, dx} while a finger is on the row
    const cancel = () => { clearTimeout(timer); timer = 0; };
    row.addEventListener("pointerdown", (event) => {
      if (msg.pending || event.target.closest("button, audio, video, .soc-voice, .soc-react")) { down = null; return; }
      down = { x: event.clientX, y: event.clientY, dx: 0 };
      cancel();
      timer = setTimeout(() => {
        timer = 0;
        down = null;
        lastHoldAt = Date.now();
        showReactPop(bubble, msg, pick, reply, menuItems.map((item) => ({ label: item.label, run: () => item.run(row, bubble) })));
        if (navigator.vibrate) navigator.vibrate(15);
      }, 2000);
    });
    row.addEventListener("pointermove", (event) => {
      if (!down) return;
      const dx = event.clientX - down.x;
      const dy = event.clientY - down.y;
      if (Math.abs(dx) > 10 || Math.abs(dy) > 10) cancel(); // moving means it is not a hold
      if (Math.abs(dy) > Math.abs(dx) + 6) { down = null; bubble.style.transform = ""; return; } // scrolling
      if (dx > 0) {
        down.dx = Math.min(dx, 90);
        bubble.style.transform = `translateX(${down.dx}px)`;
      }
    });
    const finish = () => {
      cancel();
      if (!down) return;
      const moved = down.dx;
      down = null;
      bubble.style.transform = "";
      if (moved >= 60 && reply) {
        reply(msg);
        if (navigator.vibrate) navigator.vibrate(10);
      }
    };
    row.addEventListener("pointerup", finish);
    row.addEventListener("pointercancel", finish);
    row.addEventListener("pointerleave", finish);
    row.addEventListener("contextmenu", (event) => event.preventDefault());
    row.addEventListener("selectstart", (event) => event.preventDefault()); // no text highlight on a long press
    row.addEventListener("dragstart", (event) => event.preventDefault());
  }

  function openMediaView(src, kind) {
    const media = kind === "video"
      ? el("video", { src, controls: "", playsinline: "", autoplay: "" })
      : el("img", { src, alt: "" });
    const overlay = el("div", { class: "soc-photo soc-photo-media", role: "dialog", "aria-label": "Photo or video" }, [media]);
    const shut = () => overlay.remove();
    overlay.addEventListener("click", (event) => { if (event.target === overlay) shut(); });
    document.body.append(overlay);
  }

  function mediaBubble(msg) {
    const wrap = el("div", { class: "soc-media" + (msg.pending ? " pending" : "") });
    if (msg.kind === "video") {
      wrap.append(el("video", { class: "soc-media-video", src: msg.text, controls: "", playsinline: "", preload: "metadata" }));
    } else {
      const img = el("img", { class: "soc-media-img", src: msg.text, alt: "Photo", loading: "lazy" });
      img.addEventListener("click", () => {
        if (!msg.pending && Date.now() - lastHoldAt > 600) openMediaView(msg.text, "image");
      });
      wrap.append(img);
    }
    if (msg.pending) wrap.append(el("span", { class: "soc-media-note", text: msg.progress || "Sending…" }));
    return wrap;
  }

  // One message as a row. Voice notes keep their player; photos and videos show inline.
  function quoteBlock(reply) {
    return el("div", { class: "soc-quote" }, [
      el("div", { class: "soc-quote-name", text: reply.name || "" }),
      el("div", { class: "soc-quote-text", text: reply.text || "" }),
    ]);
  }

  // A status comment in the chat: the status it was made on (photo, video or words), then the comment.
  function statusCard(msg) {
    const st = msg.status || {};
    const head = el("div", {
      class: "soc-status-head",
      text: st.gone ? "On a status that has passed" : msg.mine ? "You commented on their status" : "Commented on your status",
    });
    let thumb;
    if (st.gone) {
      thumb = el("div", { class: "soc-status-thumb soc-status-gone", text: "This status has gone" });
    } else if (st.kind === "video") {
      thumb = el("video", { class: "soc-status-thumb", src: st.content, muted: "", playsinline: "", preload: "metadata" });
      thumb.addEventListener("click", () => openMediaView(st.content, "video"));
    } else if (st.kind === "image") {
      thumb = el("img", { class: "soc-status-thumb", src: st.content, alt: "Status photo", loading: "lazy" });
      thumb.addEventListener("click", () => openMediaView(st.content, "image"));
    } else {
      thumb = el("div", { class: "soc-status-thumb soc-status-words", text: String(st.content || "").slice(0, 140) });
    }
    return el("div", { class: "soc-status-card" }, [head, thumb, el("div", { class: "soc-status-comment", text: msg.text })]);
  }

  function messageRow(msg, opts) {
    if (readSet(HIDDEN_KEY).has(String(msg.id))) return el("div", { hidden: "" });
    if (msg.kind === "added") {
      return el("div", { class: "soc-event", text: opts.eventText ? opts.eventText(msg) : "" });
    }
    if (msg.kind === "event") return el("div", { class: "soc-event", text: `${msg.sender} ${msg.text}` });
    if (msg.kind === "deleted") {
      return el("div", { class: "msg-row " + (msg.mine ? "out" : "in") }, [
        el("div", { class: "bubble" }, [
          el("span", { class: "soc-deleted", text: "This message was deleted" }),
          el("div", { class: "footer" }, [el("span", { text: timeOf(msg.at) })]),
        ]),
      ]);
    }
    let body;
    if (msg.kind === "voice") {
      if (!voiceNodes.has(msg.id)) {
        if (voiceNodes.size > 80) voiceNodes.delete(voiceNodes.keys().next().value);
        voiceNodes.set(msg.id, voicePlayer(msg.text, msg.mine));
      }
      body = voiceNodes.get(msg.id);
    } else if (msg.kind === "image" || msg.kind === "video") {
      body = mediaBubble(msg);
    } else if (msg.kind === "status") {
      body = statusCard(msg);
    } else {
      body = el("span", { class: "text", text: msg.text });
    }
    const pick = (emoji) => opts.react(msg, emoji);
    const mine = msg.kind === "bot" ? false : !!msg.mine;
    const ticks = mine
      ? el("span", { class: msg.pending ? "ticks pending" : msg.read ? "ticks read" : "ticks", text: msg.pending ? "✓" : msg.read ? "✓✓" : "✓" })
      : null;
    const bubble = el("div", { class: "bubble" }, [
      msg.kind === "bot" ? el("div", { class: "soc-sender", text: "zynk_ai" })
        : opts.showSender && !mine ? el("div", { class: "soc-sender", text: msg.sender }) : null,
      msg.reply ? quoteBlock(msg.reply) : null,
      body,
      reactionChips(msg, pick),
      el("div", { class: "footer" }, [msg.edited ? el("span", { class: "soc-edited", text: "edited" }) : null, el("span", { text: timeOf(msg.at) }), ticks].filter(Boolean)),
    ].filter(Boolean));
    const row = el("div", { class: "msg-row " + (mine ? "out" : "in") + (msg.pending ? " pending" : "") }, [bubble]);
    if (readSet(MSGPIN_KEY).has(String(msg.id))) bubble.classList.add("soc-msg-pinned");
    holdToReact(row, bubble, msg, pick, opts.reply, messageMenu(msg, opts));
    let lastTap = 0;
    row.addEventListener("click", (event) => {
      if (msg.pending || event.target.closest("button, audio, video, .soc-voice, .soc-react")) return;
      const now = Date.now();
      if (now - lastTap < 320) { lastTap = 0; burstHeart(bubble); pick("❤️"); return; }
      lastTap = now;
    });
    return row;
  }

  // Keeps one chat's messages: shows what you send at once, then swaps in the saved copy, and merges polls.
  function chatEngine(config) {
    const state = { messages: [], seq: 0, replyTo: null, replyChanged: null, peerName: config.peerName || "" };
    const setReplyTo = (msg) => {
      state.replyTo = msg;
      if (state.replyChanged) state.replyChanged(msg);
    };
    const rowOpts = Object.assign({}, config, { reply: (msg) => setReplyTo(msg) });
    const paint = makeThread(config.list, (msg) => messageRow(msg, rowOpts));
    const isOpen = () => (config.isOpen ? config.isOpen() : true);

    function render() {
      const nearBottom = config.list.scrollHeight - config.list.scrollTop - config.list.clientHeight < 120;
      paint(state.messages);
      if (nearBottom) config.list.scrollTop = config.list.scrollHeight;
    }
    function addPending(kind, content, extra) {
      state.seq += 1;
      const msg = {
        id: `tmp-${state.seq}`, mine: true, kind, text: content, at: new Date().toISOString(),
        read: false, reactions: [], pending: true, ...(extra || {}),
      };
      state.messages.push(msg);
      render();
      return msg;
    }
    function replacePending(local, real) {
      const i = state.messages.indexOf(local);
      if (i >= 0) state.messages[i] = real;
      render();
    }
    function dropPending(local) {
      state.messages = state.messages.filter((m) => m !== local);
      render();
    }
    async function sendNow(kind, content) {
      const target = state.replyTo;
      const quote = target ? { name: target.mine ? "You" : (target.sender || state.peerName), text: quoteText(target) } : null;
      setReplyTo(null);
      const local = addPending(kind, content, quote ? { reply: quote } : {});
      try {
        replacePending(local, await config.postMessage(kind, content, target ? target.id : null));
        return true;
      } catch (err) {
        dropPending(local);
        reportError(config.error, err);
        return false;
      }
    }
    async function sendFile(file, kind) {
      const local = addPending(kind, URL.createObjectURL(file), { progress: "Sending 0%" });
      try {
        const url = await uploadMedia(file, (share) => {
          local.progress = `Sending ${Math.round(share * 100)}%`;
          render();
        });
        replacePending(local, await config.postMessage(kind, url));
      } catch (err) {
        dropPending(local);
        reportError(config.error, err);
      }
    }
    async function refresh() {
      if (!isOpen()) return;
      try {
        const saved = await config.fetchMessages();
        if (!isOpen()) return;
        state.messages = [...saved, ...state.messages.filter((m) => m.pending)];
        if (config.onFetched) config.onFetched(saved);
        config.error.textContent = "";
        render();
      } catch (err) {
        reportError(config.error, err);
      }
    }
    return { state, render, sendNow, sendFile, refresh, setReplyTo };
  }

  // A lost connection shows one glass pop-up instead of red text above the composer.
  const OFFLINE_TEXT = "Offline, please connect to internet";
  let offlineTimer = null;
  let offlineShownAt = 0;
  function isOffline(err) {
    const text = String((err && err.message) || "");
    return navigator.onLine === false || /failed to fetch|networkerror|load failed/i.test(text);
  }
  function showOfflinePopup() {
    const toast = $("toast");
    if (!toast) return;
    // Repeated polls while offline share one pop-up instead of stacking.
    if (Date.now() - offlineShownAt < 8000 && toast.classList.contains("show")) return;
    offlineShownAt = Date.now();
    $("toast-text").textContent = OFFLINE_TEXT;
    toast.dataset.dm = "";
    toast.classList.add("show");
    clearTimeout(offlineTimer);
    offlineTimer = setTimeout(() => toast.classList.remove("show"), 4500);
  }
  function reportError(target, err) {
    if (isOffline(err)) {
      target.textContent = "";
      showOfflinePopup();
      return;
    }
    target.textContent = err.message;
  }

  async function reactTo(engine, error, staleMsg, emoji, url) {
    // Polls replace message objects, so work on the current copy of this message.
    const msg = engine.state.messages.find((m) => m.id === staleMsg.id) || staleMsg;
    // Show the change at once, then take the saved state from the server.
    const list = (msg.reactions || []).map((r) => ({ ...r }));
    const hit = list.find((r) => r.emoji === emoji);
    if (hit && hit.mine) { hit.mine = false; hit.count -= 1; }
    else if (hit) { hit.mine = true; hit.count += 1; }
    else list.push({ emoji, count: 1, mine: true });
    msg.reactions = list.filter((r) => r.count > 0);
    engine.render();
    try {
      const data = await api(url, { method: "POST", body: JSON.stringify({ emoji }) });
      msg.reactions = data.reactions;
    } catch (err) {
      error.textContent = err.message;
    }
    engine.render();
  }

  // Records a voice note while the button is held down, and sends it when tapped again.
  function createVoiceRecorder({ button, timeEl, errorEl, onNote }) {
    let recorder = null;
    let chunks = [];
    let stream = null;
    let timer = 0;
    let started = 0;
    // While recording: the clock, and a wave that moves with the voice coming in
    const clock = el("span", { class: "soc-rec-clock" });
    const bars = Array.from({ length: 16 }, () => el("span", { class: "soc-rec-bar" }));
    const wave = el("span", { class: "soc-rec-wave" }, bars);
    let analyser = null;
    let audioCtx = null;
    let level = new Uint8Array(0);
    let waveTimer = 0;
    const drawWave = () => {
      if (!analyser) return;
      analyser.getByteTimeDomainData(level);
      let peak = 0;
      for (let i = 0; i < level.length; i += 1) peak = Math.max(peak, Math.abs(level[i] - 128));
      const loud = Math.min(1, peak / 30);
      bars.forEach((bar, i) => {
        const wobble = 0.3 + 0.7 * Math.abs(Math.sin(Date.now() / 110 + i * 0.9));
        bar.style.height = `${Math.max(12, Math.round(loud * wobble * 100))}%`;
      });
    };
    const stopWave = () => {
      clearInterval(waveTimer);
      waveTimer = 0;
      if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
      analyser = null;
    };

    const stop = () => {
      if (recorder && recorder.state !== "inactive") recorder.stop();
      button.classList.remove("recording");
      clearInterval(timer);
      timer = 0;
      stopWave();
      timeEl.hidden = true;
      timeEl.replaceChildren();
    };
    const tick = () => {
      const secs = Math.floor((Date.now() - started) / 1000);
      clock.textContent = `● ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
      if (secs >= 60) stop();
    };
    const toDataUrl = (blob) => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("The voice note could not be saved."));
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(blob);
    });

    async function start() {
      errorEl.textContent = "";
      if (!navigator.mediaDevices || !window.MediaRecorder) {
        errorEl.textContent = "Voice notes are not supported on this browser.";
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (_) {
        errorEl.textContent = "Allow microphone access to send voice notes.";
        return;
      }
      const type = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg"]
        .find((t) => MediaRecorder.isTypeSupported(t)) || "";
      recorder = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 24000 } : { audioBitsPerSecond: 24000 });
      chunks = [];
      recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks, { type: recorder.mimeType || type || "audio/webm" });
        recorder = null;
        if (blob.size < 1000) return; // a tap too short to be a note
        button.disabled = true;
        try {
          const dataUrl = await toDataUrl(blob);
          if (dataUrl.length > 400000) throw new Error("That voice note is too long. Keep it under a minute.");
          await onNote(dataUrl);
        } catch (err) {
          errorEl.textContent = err.message;
        } finally {
          button.disabled = false;
        }
      };
      recorder.start();
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        audioCtx = new AC();
        const source = audioCtx.createMediaStreamSource(stream);
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        level = new Uint8Array(analyser.fftSize);
        waveTimer = setInterval(drawWave, 100);
      } catch (_) {
        stopWave(); // no wave on this phone; the clock still shows
      }
      button.classList.add("recording");
      started = Date.now();
      timeEl.replaceChildren(clock, wave);
      timeEl.hidden = false;
      tick();
      timer = setInterval(tick, 500);
    }

    button.addEventListener("click", () => (recorder ? stop() : start()));
    return { stop };
  }

  // The composer under a chat, in one row: message, camera, voice note, send.
  function buildComposer() {
    const recTime = el("span", { class: "soc-rec-time", hidden: "" });
    const input = el("textarea", { rows: "1", placeholder: "Message" });
    const camera = el("button", { class: "soc-camera", type: "button", "aria-label": "Camera", title: "Camera", html: ICON_CAMERA });
    const mic = el("button", { class: "soc-mic", type: "button", "aria-label": "Record a voice note", title: "Voice note", html: ICON_MIC });
    const send = el("button", { class: "send-btn", type: "button", "aria-label": "Send", html: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" aria-hidden="true"><path d="M4 12l16-8-5 16-3-7z"/></svg>' });
    // Hidden pickers: one opens the camera, the other the photo and video gallery.
    const fileCam = el("input", { type: "file", accept: "image/*", capture: "environment", hidden: "" });
    const fileIn = el("input", { type: "file", accept: "image/*,video/*", hidden: "" });
    const composer = el("form", { class: "composer soc-form" }, [recTime, input, camera, mic, send, fileCam, fileIn]);
    input.addEventListener("input", () => composer.classList.toggle("has-text", input.value.trim().length > 0));
    return { recTime, camera, fileCam, fileIn, input, mic, send, composer };
  }

  // Tapping the camera offers taking a photo or choosing one from the phone (the shared glass pop-up).
  function openCameraSheet(parts) {
    window.openCameraPopup([
      { label: "Take photo", icon: "camera", onClick: () => parts.fileCam.click() },
      { label: "Choose photo or video", icon: "photo", onClick: () => parts.fileIn.click() },
    ]);
  }

  function wireComposer(parts, engine, error) {
    const { camera, fileCam, fileIn, input, mic, send, composer, recTime } = parts;
    const voice = createVoiceRecorder({
      button: mic, timeEl: recTime, errorEl: error,
      onNote: (dataUrl) => engine.sendNow("voice", dataUrl),
    });
    // While a picture or video is being sent, the camera button pulses so the user can see it.
    let sending = 0;
    function sendPicked(file) {
      if (!file) return;
      sending += 1;
      camera.classList.add("busy");
      engine.sendFile(file, file.type.startsWith("video/") ? "video" : "image").finally(() => {
        sending = Math.max(0, sending - 1);
        if (!sending) camera.classList.remove("busy");
      });
    }
    camera.addEventListener("click", () => openCameraSheet(parts));
    fileCam.addEventListener("change", () => {
      const file = fileCam.files && fileCam.files[0];
      fileCam.value = "";
      sendPicked(file);
    });
    fileIn.addEventListener("change", () => {
      const file = fileIn.files && fileIn.files[0];
      fileIn.value = "";
      sendPicked(file);
    });
    const submit = () => {
      const text = input.value.trim();
      if (!text) return;
      input.value = "";
      input.style.height = "";
      engine.sendNow("text", text).then((ok) => { if (!ok && !input.value) input.value = text; });
    };
    send.addEventListener("click", (e) => { e.preventDefault(); submit(); });
    composer.addEventListener("submit", (e) => { e.preventDefault(); submit(); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); }
    });
    input.addEventListener("input", () => {
      input.style.height = "auto";
      input.style.height = Math.min(input.scrollHeight, 140) + "px";
    });
    return voice;
  }

  function openDm(user) {
    closeDm();
    closeGroup();
    closeScreen();
    const app = $("app");
    const pane = el("section", { class: "chat soc-pane", "aria-label": `Chat with ${displayName(user)}` });

    const back = el("button", { class: "icon-btn back-btn", type: "button", "aria-label": "Back", html: BACK_SVG });
    const nameEl = el("div", { class: "name", text: displayName(user) });
    const handleEl = el("div", { class: "status", text: "@" + user.username });
    const menuBtn = el("button", { class: "icon-btn", type: "button", "aria-label": "Contact options", title: "Contact options", html: '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="12" cy="19" r="1.9"/></svg>' });
    const avatarBox = presenceAvatar(tapToView(ringAvatar(avatarEl(user.avatar, displayName(user), 38), user.username), user), user);
    const callBtn = el("button", { class: "icon-btn", type: "button", "aria-label": "Voice call", title: "Voice call", html: ICON_PHONE });
    callBtn.addEventListener("click", () => openCall(displayName(user), false, user.username));
    const videoBtn = el("button", { class: "icon-btn", type: "button", "aria-label": "Video call", title: "Video call", html: ICON_VIDEO });
    videoBtn.addEventListener("click", () => openCall(displayName(user), true, user.username));
    const header = el("header", { class: "chat-header" }, [
      back,
      avatarBox,
      el("div", { class: "chat-title" }, [nameEl, handleEl]),
      callBtn,
      videoBtn,
      menuBtn,
    ]);
    const list = el("main", { class: "messages" });
    const error = el("p", { class: "error-text" });
    const parts = buildComposer();
    wireDraft(parts.input, "dm:" + user.username, parts.composer);
    // The chat's parts go into the pane before the extras (suggestions, jump-to-latest) are placed around the composer
    pane.append(header, list, error, parts.composer);
    applyChatWallpaper(user.username, list);

    attachAssist(pane, list, parts);
    app.append(pane);
    app.classList.add("show-chat", "soc-open");

    const enc = encodeURIComponent(user.username);
    const engine = chatEngine({
      list, error, peerName: displayName(user),
      isOpen: () => !!dm && dm.pane === pane,
      eventText: (msg) => (msg.mine ? `You added ${displayName(user)}` : `${displayName(user)} added you`),
      react: (msg, emoji) => reactTo(engine, error, msg, emoji, `/dm/messages/${msg.id}/react`),
      editMessage: (id, text) => api(`/dm/messages/${id}`, { method: "PUT", body: JSON.stringify({ text }) }),
      deleteMessage: (id) => api(`/dm/messages/${id}`, { method: "DELETE" }),
      scope: "dm", reportTo: user.username, changed: () => engine.refresh(),
      fetchMessages: () => api(`/dm/${enc}`).then((d) => d.messages),
      postMessage: (kind, content, replyTo) => api(`/dm/${enc}`, { method: "POST", body: JSON.stringify({ kind, text: content, reply_to: replyTo || null }) }).then((d) => d.message),
      onFetched: (saved) => {
        if (!saved.length) return;
        msgCache[user.username] = saved.slice(-60);
        persistMessages(user.username, msgCache[user.username]);
        markSeen(user.username, saved[saved.length - 1].id);
        notifiedUpTo[user.username] = Math.max(notifiedUpTo[user.username] || 0, saved[saved.length - 1].id);
        renderConvos();
      },
    });
    const sendPlain = engine.sendNow;
    engine.sendNow = async (kind, content) => {
      const ok = await sendPlain(kind, content);
      if (ok && kind === "text" && ZYNK_CALL.test(content)) askZynk(engine, error, user, content);
      return ok;
    };
    const typing = attachTyping(parts.input, parts.composer, "dm", user.username);
    attachReply(parts.composer, engine, parts.input);
    const blockNote = el("div", { class: "soc-blocked-note", hidden: "" }, [
      el("span", { text: "You blocked this person." }),
    ]);
    const unblockBtn = el("button", { type: "button", class: "soc-link", text: "Unblock" });
    unblockBtn.addEventListener("click", () => {
      api(`/blocks/${enc}`, { method: "DELETE" }).then(() => refreshInbox()).catch((err) => { error.textContent = err.message; });
    });
    blockNote.append(unblockBtn);
    parts.composer.before(blockNote);
    const refreshHeader = () => paintHeader(user, avatarBox, handleEl, parts.composer, blockNote);
    refreshHeader();
    const voice = wireComposer(parts, engine, error);
    back.addEventListener("click", closeDm);
    menuBtn.addEventListener("click", () => openChatOptions(user, (name) => { nameEl.textContent = name; }));

    dm = { user, pane, list, input: parts.input, error, timer: 0, stopRecording: voice.stop };
    // Show what we already have straight away (from memory or the device cache); then keep it fresh.
    if (!msgCache[user.username]) {
      const saved = cacheRead("msgs");
      if (saved && saved[user.username]) msgCache[user.username] = saved[user.username];
    }
    if (msgCache[user.username]) {
      engine.state.messages = msgCache[user.username].slice();
      engine.render();
      list.scrollTop = list.scrollHeight;
    }
    engine.refresh();
    dm.timer = setInterval(() => { if (document.hidden) return; engine.refresh(); refreshHeader(); typing.refresh(); }, CHAT_POLL_MS);
    parts.input.focus();
  }

  function closeDm() {
    flushDraft();
    if (!dm) return;
    clearInterval(dm.timer);
    if (dm.stopRecording) dm.stopRecording();
    closeReactPop();
    dm.pane.remove();
    $("app").classList.remove("soc-open", "show-chat");
    dm = null;
  }

  // Your own name for a friend. Only you see it; they stay identified by their username.
  function editContact(user, onSaved) {
    const input = el("input", { type: "text", maxlength: "40", value: user.nickname || "", placeholder: user.name || user.username });
    const status = el("p", { class: "soc-note" });
    const save = el("button", { type: "button", class: "soc-btn", text: "Save" });
    save.addEventListener("click", async () => {
      save.disabled = true;
      try {
        await api("/friends/nickname", { method: "PUT", body: JSON.stringify({ username: user.username, nickname: input.value }) });
        user.nickname = input.value.trim();
        if (onSaved) onSaved(displayName(user));
        $("sheet").hidden = true;
        refreshInbox();
      } catch (err) {
        status.textContent = err.message;
      }
      save.disabled = false;
    });
    openSheetWith("Edit contact name", el("div", { class: "soc-profile" }, [
      el("p", { class: "soc-note", text: `Only you see this name. They are @${user.username} on Zynk.` }),
      el("p", { class: "soc-label", text: "Contact name" }),
      input,
      save,
      status,
    ]));
  }

  // ---------- Friends in the chat list, with new-activity alerts ----------
  // Each friend gets a row above your Zynk chats. Adds and new messages show there, and a banner
  // (plus a phone notification when the app is in the background) tells the other person.

  let convos = [];
  let seen = {};        // username -> newest message id you have seen (drives the "unread" marks)
  let notifiedUpTo = {}; // username -> newest message id already announced with a banner
  let seenLoaded = false;

  function seenKey() {
    const account = session();
    return account ? `zynk.dmseen.${account.id}` : null;
  }

  function loadSeen() {
    try {
      const key = seenKey();
      return key ? JSON.parse(localStorage.getItem(key) || "null") : null;
    } catch (_) {
      return null;
    }
  }

  function markSeen(username, id) {
    if (!id || (seen[username] || 0) >= id) return;
    seen[username] = id;
    try {
      const key = seenKey();
      if (key) localStorage.setItem(key, JSON.stringify(seen));
    } catch (_) { /* storage blocked: unread marks reset on reload */ }
  }

  // ---------- Voice note player, app style: round play button, waveform, duration ----------
  // The note is decoded with Web Audio, which gives an exact length and a real waveform, and plays
  // even where the browser's <audio> element struggles with recordings that have no length header.
  const PLAY_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
  const PAUSE_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>';
  const BAR_COUNT = 34;
  const decodeCache = new Map();
  let voiceCtx = null;
  const voiceNodes = new Map(); // message id -> player, so polling does not rebuild a playing note

  function dataUrlBytes(dataUrl) {
    const raw = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    return bytes.buffer;
  }

  function decodeCached(dataUrl) {
    if (!decodeCache.has(dataUrl)) {
      if (decodeCache.size > 60) decodeCache.delete(decodeCache.keys().next().value);
      decodeCache.set(dataUrl, (async () => {
        try {
          const AC = window.AudioContext || window.webkitAudioContext;
          voiceCtx = voiceCtx || new AC();
          const buffer = await voiceCtx.decodeAudioData(dataUrlBytes(dataUrl));
          return { buffer, ctx: voiceCtx };
        } catch (_) {
          return null;
        }
      })());
    }
    return decodeCache.get(dataUrl);
  }

  function voicePlayer(dataUrl, mine) {
    const playBtn = el("button", { class: "soc-voice-play", type: "button", "aria-label": "Play voice note", html: PLAY_SVG });
    const barEls = Array.from({ length: BAR_COUNT }, () => el("span", { class: "soc-voice-bar" }));
    const bars = el("div", { class: "soc-voice-bars" }, barEls);
    const time = el("span", { class: "soc-voice-time", text: "0:00" });
    const speedBtn = el("button", { class: "soc-voice-speed", type: "button", "aria-label": "Playback speed", text: "1x" });
    let rate = 1;
    speedBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      rate = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
      speedBtn.textContent = rate + "x";
      if (source) source.playbackRate.value = rate;
      if (fallback) fallback.playbackRate = rate;
    });
    const box = el("div", { class: "soc-voice" + (mine ? " mine" : "") }, [playBtn, bars, time, speedBtn]);

    let buffer = null;
    let ctx = null;
    let fallback = null; // an <audio> element, used only if the browser cannot decode the note
    let source = null;
    let startedAt = 0;
    let offset = 0;
    let length = 0;
    let playing = false;
    let raf = 0;

    const fmt = (secs) => `${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, "0")}`;
    const position = () => {
      if (buffer) return playing ? Math.min(length, (ctx.currentTime - startedAt) * rate) : offset;
      return fallback ? fallback.currentTime : offset;
    };
    function paint(pos) {
      const share = length ? pos / length : 0;
      barEls.forEach((bar, i) => bar.classList.toggle("done", (i + 0.5) / BAR_COUNT <= share));
      time.textContent = fmt(playing || offset > 0 ? pos : length);
    }
    function setIcon(on) {
      playBtn.innerHTML = on ? PAUSE_SVG : PLAY_SVG;
      playBtn.setAttribute("aria-label", on ? "Pause voice note" : "Play voice note");
    }
    function drawBars(data) {
      const samples = data.getChannelData(0);
      const block = Math.max(1, Math.floor(samples.length / BAR_COUNT));
      const peaks = [];
      for (let i = 0; i < BAR_COUNT; i += 1) {
        let max = 0;
        for (let j = i * block; j < Math.min(samples.length, (i + 1) * block); j += 8) max = Math.max(max, Math.abs(samples[j]));
        peaks.push(max);
      }
      const top = Math.max(...peaks, 0.001);
      barEls.forEach((bar, i) => { bar.style.height = `${Math.max(14, Math.round((peaks[i] / top) * 100))}%`; });
    }
    function tick() {
      cancelAnimationFrame(raf);
      const loop = () => {
        if (!playing) return;
        paint(position());
        raf = requestAnimationFrame(loop);
      };
      loop();
    }
    function stopSource() {
      if (source) {
        source.onended = null;
        try { source.stop(); } catch (_) { /* already stopped */ }
        source = null;
      }
    }
    function pause() {
      offset = position();
      playing = false;
      stopSource();
      if (fallback) fallback.pause();
      cancelAnimationFrame(raf);
      setIcon(false);
      paint(offset);
    }
    function finish() {
      playing = false;
      offset = 0;
      stopSource();
      cancelAnimationFrame(raf);
      setIcon(false);
      paint(0);
    }
    function playFrom(pos) {
      if (buffer) {
        stopSource();
        if (ctx.state === "suspended") ctx.resume();
        const node = ctx.createBufferSource();
        node.buffer = buffer;
        node.playbackRate.value = rate;
        node.connect(ctx.destination);
        node.onended = () => { if (source === node) finish(); };
        source = node;
        startedAt = ctx.currentTime - pos / rate;
        node.start(0, pos);
      } else if (fallback) {
        fallback.playbackRate = rate;
        fallback.currentTime = pos;
        fallback.play().catch(finish);
      }
      playing = true;
      setIcon(true);
      tick();
    }

    const ready = decodeCached(dataUrl).then((decoded) => {
      if (decoded) {
        buffer = decoded.buffer;
        ctx = decoded.ctx;
        length = buffer.duration;
        drawBars(buffer);
      } else {
        fallback = new Audio(dataUrl);
        fallback.preload = "auto";
        fallback.addEventListener("ended", finish);
        fallback.addEventListener("loadedmetadata", () => {
          if (Number.isFinite(fallback.duration)) length = fallback.duration;
          paint(0);
        });
      }
      paint(0);
    });

    playBtn.addEventListener("click", async (event) => {
      event.stopPropagation();
      await ready;
      if (playing) return pause();
      if (buffer && ctx.state === "suspended") await ctx.resume();
      playFrom(offset >= length && length > 0 ? 0 : offset);
    });
    bars.addEventListener("click", async (event) => {
      event.stopPropagation();
      await ready;
      const rect = bars.getBoundingClientRect();
      offset = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * length;
      if (playing) playFrom(offset);
      else paint(offset);
    });
    return box;
  }

  function lineFor(friend, last) {
    const name = displayName(friend);
    if (last.kind === "added") return last.mine ? `You added ${name}` : `${name} added you`;
    if (last.kind === "bot") return "zynk_ai: " + last.text;
    if (last.kind === "deleted") return (last.mine ? "You: " : "") + "This message was deleted";
    if (last.kind === "voice") return (last.mine ? "You: " : "") + "Voice note";
    if (last.kind === "image") return (last.mine ? "You: " : "") + "Photo";
    if (last.kind === "video") return (last.mine ? "You: " : "") + "Video";
    return (last.mine ? "You: " : "") + last.text;
  }

  function shortTime(iso) {
    const date = new Date(iso);
    const sameDay = date.toDateString() === new Date().toDateString();
    return sameDay
      ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : date.toLocaleDateString([], { day: "numeric", month: "short" });
  }

  function convoRow(friend) {
    const key = "dm:" + friend.username;
    const last = friend.last;
    const unread = friend.unread || 0;
    const muted = isMuted(key);
    const pinned = isPinned(key);
    const draft = getDraft(key);
    const badge = unread > 0 && !muted ? el("span", { class: "soc-badge", text: unread > 99 ? "99+" : String(unread) }) : null;
    const line = friend.typing ? typingDots()
      : draft ? el("span", { class: "soc-draft", text: "Draft: " + draft })
      : last && last.kind === "deleted" ? el("span", { text: (last.mine ? "You: " : "") + "This message was deleted" })
      : last && last.kind === "voice" ? el("span", { html: (last.mine ? "You: " : "") + MIC_INLINE + " Voice note" })
      : el("span", { text: last ? lineFor(friend, last) : "Say hello" });
    const row = el("button", { class: "soc-convo" + (unread > 0 ? " unseen" : "") + (pinned ? " pinned" : ""), type: "button", "data-search": `${displayName(friend)} ${friend.username}`.toLowerCase() }, [
      presenceAvatar(tapToView(ringAvatar(avatarEl(friend.avatar, displayName(friend), 56), friend.username), friend), friend),
      el("div", { class: "soc-convo-body" }, [
        el("div", { class: "soc-convo-top" }, [
          el("span", { class: "soc-convo-name", text: displayName(friend) }),
          pinned ? el("span", { class: "soc-pin", html: ICON_PIN, "aria-label": "Pinned" }) : null,
          muted ? el("span", { class: "soc-mute", html: ICON_MUTE, "aria-label": "Muted" }) : null,
          friend.blocked ? el("span", { class: "soc-blocked-tag", text: "Blocked" }) : null,
        ]),
        el("div", { class: "soc-convo-line" }, [line]),
      ]),
      el("div", { class: "soc-convo-side" }, [
        el("span", { class: "soc-convo-time", text: last ? shortTime(last.at) : "" }),
        badge,
      ]),
    ]);
    rowPress(row, key, displayName(friend), () => openFriend(friend));
    return row;
  }

  // Friends and groups in one list. Pinned chats float to the top.
  function renderConvos() {
    const list = $("chat-list");
    if (!list) return;
    let box = $("soc-convos");
    if (!box) {
      box = el("section", { class: "soc-convos", id: "soc-convos" });
      list.after(box); // friends come after Zynk's own chats
    }
    box.hidden = !session() || (convos.length === 0 && groupsData.length === 0);
    const rows = [
      ...groupsData.map((group) => ({ key: "group:" + group.id, node: groupRow(group) })),
      ...convos.map((friend) => ({ key: "dm:" + friend.username, node: convoRow(friend) })),
    ];
    const archived = readSet(ARCHIVE_KEY);
    const shown = rows.filter((row) => !archived.has(row.key));
    shown.sort((a, b) => (isPinned(b.key) ? 1 : 0) - (isPinned(a.key) ? 1 : 0));
    box.replaceChildren(...shown.map((row) => row.node));
  }

  function openFriend(friend) {
    markSeen(friend.username, friend.last && friend.last.id);
    renderConvos();
    openDm(friend);
  }


  // In-app drop-down: a glass card slides down from the top when a message arrives while Zynk is open.
  // Tap it to open the chat; it leaves by itself after a few seconds.
  function dropNote(title, body, onTap) {
    document.querySelectorAll(".zy-drop").forEach((n) => n.remove());
    const note = el("div", { class: "zy-drop", role: "status" }, [
      el("div", { class: "zy-drop-title", text: title }),
      el("div", { class: "zy-drop-body", text: body }),
    ]);
    note.addEventListener("click", () => { note.remove(); if (onTap) onTap(); });
    document.body.append(note);
    requestAnimationFrame(() => requestAnimationFrame(() => note.classList.add("show")));
    setTimeout(() => {
      note.classList.remove("show");
      setTimeout(() => note.remove(), 400);
    }, 4500);
  }

  // A phone notification when the app is in the background and notifications are switched on.
  async function systemNotify(title, body, key) {
    try {
      if (!document.hidden || localStorage.getItem("zynk.notify") !== "on") return;
      if (key && isMuted(key)) return; // muted chats stay quiet
      if (!("Notification" in window) || Notification.permission !== "granted") return;
      const reg = await navigator.serviceWorker.ready;
      await reg.showNotification(title, { body: body.slice(0, 140), icon: "/static/icon.svg", tag: "zynk-friend" });
    } catch (_) { /* blocked or unsupported: the chat list still shows it */ }
  }

  // Per-account copies of the chat list and recent messages, so they show at once after login or reload.
  function cacheRead(name) {
    const account = session();
    if (!account) return null;
    try { return JSON.parse(localStorage.getItem(`zynk.${name}:${account.id}`) || "null"); } catch (_) { return null; }
  }
  function cacheWrite(name, value) {
    const account = session();
    if (!account) return;
    try { localStorage.setItem(`zynk.${name}:${account.id}`, JSON.stringify(value)); } catch (_) { /* storage full or blocked */ }
  }
  function restoreCache() {
    const saved = cacheRead("convos");
    convos = Array.isArray(saved) ? saved : [];
    const groups = cacheRead("groups");
    groupsData = Array.isArray(groups) ? groups : [];
  }
  const persistedLast = {}; // username -> newest message id already written to the cache
  function persistMessages(username, list) {
    if (!list || !list.length) return;
    const newest = list[list.length - 1].id;
    if (persistedLast[username] === newest) return;
    persistedLast[username] = newest;
    const all = cacheRead("msgs") || {};
    all[username] = list.slice(-30);
    const names = Object.keys(all);
    if (names.length > 20) for (const name of names.slice(0, names.length - 20)) delete all[name];
    cacheWrite("msgs", all);
  }

  async function refreshInbox() {
    if (!session()) {
      convos = [];
      renderConvos();
      return;
    }
    let data;
    try {
      data = await api("/dm/inbox");
    } catch (_) {
      renderConvos(); // offline: keep showing the last friends list
      return; // try again on the next tick
    }
    convos = data.friends;
    cacheWrite("convos", convos.slice(0, 200));
    renderConvos();
    prefetch(convos.slice(0, 5));
    if (!seenLoaded) {
      // First look on this device: treat what is already there as seen, so old chats do not alert.
      seenLoaded = true;
      const stored = loadSeen();
      if (stored) {
        seen = stored;
      } else {
        seen = {};
        for (const friend of convos) if (friend.last) seen[friend.username] = friend.last.id;
        try { localStorage.setItem(seenKey(), JSON.stringify(seen)); } catch (_) { /* ignore */ }
      }
      for (const friend of convos) notifiedUpTo[friend.username] = seen[friend.username] || 0;
    }
    for (const friend of convos) {
      const last = friend.last;
      if (!last || last.mine) continue;
      if (last.id <= (notifiedUpTo[friend.username] || 0)) continue;
      notifiedUpTo[friend.username] = last.id;
      if (last.id <= (seen[friend.username] || 0)) continue; // already read on this device: no banner again
      if (dm && dm.user.username === friend.username) {
        markSeen(friend.username, last.id); // already on screen
        continue;
      }
      const name = displayName(friend);
      const text = last.kind === "added" ? `${name} added you`
        : last.kind === "voice" ? `${name} sent a voice note`
        : `${name}: ${last.text}`;
      if (!document.hidden && !isMuted("dm:" + friend.username)) dropNote(name, text.replace(name + ": ", ""), () => openDm(friend));
      systemNotify("Zynk", text, "dm:" + friend.username);
    }
    renderConvos();
  }

  // Loads recent messages for the top chats quietly, so opening them shows content at once.
  function prefetch(friends) {
    for (const friend of friends) {
      if (msgCache[friend.username]) continue;
      api(`/dm/${encodeURIComponent(friend.username)}`)
        .then((data) => { msgCache[friend.username] = data.messages.slice(-60); persistMessages(friend.username, msgCache[friend.username]); })
        .catch(() => { /* not critical */ });
    }
  }

  function wireSearch() {
    const input = $("search");
    if (!input || input.dataset.socWired) return;
    input.dataset.socWired = "1";
    input.placeholder = "Search Chats";
    // The search field stays hidden until the search icon in the header is tapped.
    const sidebar = $("sidebar");
    const toggle = $("search-btn");
    if (toggle && sidebar && !toggle.dataset.socWired) {
      toggle.dataset.socWired = "1";
      toggle.addEventListener("click", () => {
        const open = !sidebar.classList.contains("search-open");
        sidebar.classList.toggle("search-open", open);
        toggle.setAttribute("aria-expanded", String(open));
        if (open) input.focus(); else { input.value = ""; input.dispatchEvent(new Event("input")); }
      });
    }
    input.addEventListener("input", () => {
      const q = input.value.trim().toLowerCase();
      for (const row of document.querySelectorAll(".soc-convo")) {
        row.hidden = Boolean(q) && !row.dataset.search.includes(q);
      }
    });
  }

  function startInbox() {
    restoreCache();
    renderConvos();
    refreshInbox();
    setInterval(() => { if (!document.hidden) refreshInbox(); }, 4000);
  }

  // The colour presets were removed. Clear any the app-dark choice a preset left behind.
  function applyDarkClass() {
    try { localStorage.removeItem(TG_KEY); } catch (_) { /* ignore */ }
    document.documentElement.classList.remove("jv-dark");
  }

  // ---------- Updates: photos and videos that last 24 hours, with a green ring when someone has one ----------
  let statusData = { mine: [], friends: [] };
  const statusState = new Map(); // username -> "new" (unseen) or "seen"
  let storyTimer = null;
  let storyNode = null;
  let storyRelease = null; // ends a press on the open status, wherever the finger lifts
  let postInput = null;

  function timeAgo(iso) {
    const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes}m ago`;
    return `${Math.round(minutes / 60)}h ago`;
  }

  async function refreshStatuses() {
    if (!session()) return;
    let data;
    try {
      data = await api("/status");
    } catch (_) {
      return; // try again on the next tick
    }
    statusData = data;
    statusState.clear();
    for (const entry of data.friends) statusState.set(entry.user.username, entry.all_viewed ? "seen" : "new");
    refreshMyAvatar();
    renderConvos();
    const screen = document.querySelector(".soc-screen-updates");
    if (screen) paintUpdates(screen.querySelector(".soc-screen-body"));
  }

  // Adds the green ring (or a grey ring once seen) when this person has an update.
  function ringAvatar(box, username) {
    const state = statusState.get(username);
    if (state) box.classList.add("soc-ringed", state === "seen" ? "seen" : "fresh");
    return box;
  }

  function openUpdates() {
    if (!session()) {
      openScreen("Updates", signedOutNote());
      return;
    }
    const screen = openScreen("Updates", el("div", { class: "soc-updates" }));
    screen.classList.add("soc-screen-updates");
    const head = screen.querySelector(".soc-screen-head");
    head.append(el("div", { class: "soc-head-actions" }, [
      headIcon("Add an update", ICON_CAMERA, () => pickUpdate()),
      headIcon("Search updates", ICON_SEARCH, () => {
        const box = screen.querySelector(".soc-group-search");
        if (box) { box.hidden = !box.hidden; if (!box.hidden) box.focus(); }
      }),
    ]));
    paintUpdates(screen.querySelector(".soc-screen-body"));
    refreshStatuses();
  }

  function channelCards() {
    return CHANNELS.map((channel) => {
      const follow = el("button", { type: "button", class: "soc-follow", text: "Follow" });
      const paint = () => {
        const on = readSet(FOLLOW_KEY).has(channel.id);
        follow.textContent = on ? "Following" : "Follow";
        follow.classList.toggle("on", on);
      };
      follow.addEventListener("click", () => { toggleIn(FOLLOW_KEY, channel.id); paint(); });
      paint();
      return el("div", { class: "soc-channel" }, [
        el("span", { class: "soc-channel-icon", html: channel.icon }),
        el("div", { class: "soc-channel-body" }, [el("strong", { text: channel.name }), el("span", { text: channel.desc }), el("small", { text: channel.followers })]),
        follow,
      ]);
    });
  }

  function paintUpdates(body) {
    if (!body) return;
    const mine = statusData.mine || [];
    const who = session();
    const profile = me || who || {};
    const friends = statusData.friends || [];
    const nameOf = (user) => user.name || user.username;
    // WhatsApp-style: "My status" first, with a plus on the avatar, then the recent updates as a plain list.
    const mineRow = el("button", { type: "button", class: "soc-wa-row" }, [
      el("span", { class: "soc-wa-avatar" }, [
        el("span", { class: "soc-wa-ring mine" }, [avatarEl(profile.avatar, profile.name || (who && who.name) || "", 60)]),
        el("span", { class: "soc-wa-add", html: ICON_PLUS }),
      ]),
      el("span", { class: "soc-wa-text" }, [
        el("strong", { class: "soc-wa-title", text: "My status" }),
        el("span", { class: "soc-wa-sub", text: mine.length ? "Tap to view your updates" : "Tap to add status update" }),
      ]),
    ]);
    mineRow.addEventListener("click", () => (mine.length ? openStory(mine, 0, profile) : pickUpdate()));
    const feed = el("div", { class: "soc-glass-card" });
    const search = el("input", { type: "search", class: "soc-group-search", placeholder: "Search updates", hidden: "", value: updatesQuery });
    const paintFeed = () => {
      const shown = friends.filter((entry) => !updatesQuery || nameOf(entry.user).toLowerCase().includes(updatesQuery));
      feed.replaceChildren(...(shown.length ? shown.map((entry) => {
        const newest = entry.items[entry.items.length - 1];
        const row = el("button", { class: "soc-update-row", type: "button" }, [
          ringAvatar(avatarEl(entry.user.avatar, nameOf(entry.user), 52), entry.user.username),
          el("div", { class: "soc-convo-body" }, [
            el("div", { class: "soc-convo-top" }, [
              el("span", { class: "soc-convo-name", text: nameOf(entry.user) }),
              el("span", { class: "soc-convo-time", text: newest ? timeAgo(newest.at) : "" }),
            ]),
            el("div", { class: "soc-convo-line" }, [el("span", { text: `${entry.items.length} update${entry.items.length === 1 ? "" : "s"}` })]),
          ]),
        ]);
        row.addEventListener("click", () => openStory(entry.items, 0, entry.user));
        return row;
      }) : [el("p", { class: "soc-note", text: friends.length ? "No updates match." : "No updates from friends yet. Photos and videos disappear after 24 hours." })]));
    };
    search.addEventListener("input", () => { updatesQuery = search.value.trim().toLowerCase(); paintFeed(); });
    paintFeed();
    body.replaceChildren(
      mineRow,
      search,
      el("p", { class: "soc-label", text: "Recent updates" }),
      feed,
    );
  }

  function pickUpdate() {
    if (!postInput) {
      postInput = el("input", { type: "file", accept: "image/*,video/*", hidden: "" });
      postInput.addEventListener("change", () => {
        const file = postInput.files && postInput.files[0];
        postInput.value = "";
        if (file) previewUpdate(file);
      });
      document.body.append(postInput);
    }
    postInput.click();
  }

  // Reads the picture or video, then shows it before anything is posted.
  // ---------- Photos and videos: sent in parts, so large files never hit a request size limit ----------
  const MAX_MEDIA_MB = 25;
  const PART_BYTES = 2100000; // divisible by 3, so the parts join cleanly on the server

  function randomToken() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
      reader.onerror = () => reject(new Error("That file could not be read."));
      reader.readAsDataURL(blob);
    });
  }

  // Uploads a photo or video and resolves to its address, e.g. /media/<token>.
  async function uploadMedia(file, onProgress) {
    if (file.size > MAX_MEDIA_MB * 1024 * 1024) {
      throw new Error(`Pick a file under ${MAX_MEDIA_MB} MB. Shorter videos upload faster.`);
    }
    if (!/^(image|video)\//.test(file.type)) throw new Error("Pick a photo or a video.");
    const token = randomToken();
    const count = Math.max(1, Math.ceil(file.size / PART_BYTES));
    const queue = Array.from({ length: count }, (_, index) => index);
    let done = 0;
    const worker = async () => {
      while (queue.length) {
        const index = queue.shift();
        const data = await blobToBase64(file.slice(index * PART_BYTES, (index + 1) * PART_BYTES));
        await api("/media/part", { method: "POST", body: JSON.stringify({ token, index, mime: file.type, data }) });
        done += 1;
        if (onProgress) onProgress(done / count);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    const result = await api("/media/finish", { method: "POST", body: JSON.stringify({ token, count }) });
    return result.url;
  }

  function previewUpdate(file) {
    const isVideo = file.type.startsWith("video/");
    const overlay = el("div", { class: "soc-preview", role: "dialog", "aria-label": "Preview your update" });
    const status = el("p", { class: "soc-note" });
    const cancel = el("button", { type: "button", class: "soc-btn soc-ghost", text: "Cancel" });
    const post = el("button", { type: "button", class: "soc-btn", text: "Post update" });
    const stage = el("div", { class: "soc-preview-stage", text: "Preparing…" });
    overlay.append(stage, status, el("div", { class: "soc-preview-actions" }, [cancel, post]));
    document.body.append(overlay);
    let payload = null;
    cancel.addEventListener("click", () => overlay.remove());

    (async () => {
      try {
        if (isVideo) {
          if (file.size > MAX_MEDIA_MB * 1024 * 1024) throw new Error(`Pick a video under ${MAX_MEDIA_MB} MB.`);
          stage.replaceChildren(el("video", { controls: "", playsinline: "", src: URL.createObjectURL(file) }));
          payload = { kind: "video", file };
        } else {
          const content = await shrinkPicture(file, 1080);
          payload = { kind: "image", content };
          stage.replaceChildren(el("img", { src: content, alt: "" }));
        }
        status.textContent = "";
      } catch (err) {
        stage.textContent = "";
        status.textContent = err.message;
      }
    })();

    post.addEventListener("click", async () => {
      if (!payload) return;
      post.disabled = true;
      cancel.disabled = true;
      try {
        let content = payload.content;
        if (payload.kind === "video") {
          status.textContent = "Uploading 0%";
          content = await uploadMedia(payload.file, (share) => { status.textContent = `Uploading ${Math.round(share * 100)}%`; });
        }
        status.textContent = "Posting…";
        await api("/status", { method: "POST", body: JSON.stringify({ kind: payload.kind, content }) });
        overlay.remove();
        await refreshStatuses();
      } catch (err) {
        status.textContent = err.message;
        post.disabled = false;
        cancel.disabled = false;
      }
    });
  }

  function readAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("That file could not be read."));
      reader.readAsDataURL(file);
    });
  }

  // Shrinks a picture so it stays small enough to post.
  function shrinkPicture(file, maxSide) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.8));
      };
      img.onerror = () => reject(new Error("That picture could not be opened."));
      img.src = URL.createObjectURL(file);
    });
  }

  function closeStory() {
    clearTimeout(storyTimer);
    if (storyNode) storyNode.remove();
    storyNode = null;
    storyRelease = null;
    refreshStatuses();
  }

  // Full-screen viewer: progress bars, tap left or right to move, 5 seconds for a photo, the whole length for a video.
  const HEART_SVG = (on) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="${on ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-9.3-9.1C1.6 8.4 3.6 5 7 5c2 0 3.6 1.1 5 3 1.4-1.9 3-3 5-3 3.4 0 5.4 3.4 4.3 6.4C19.5 15.9 12 20.5 12 20.5z"/></svg>`;

  function openStory(items, startAt, owner) {
    if (!items || !items.length) return;
    if (storyNode) storyNode.remove();
    clearTimeout(storyTimer);
    const isMine = items === statusData.mine;
    let index = Math.max(0, Math.min(startAt, items.length - 1));
    let video = null;
    let remaining = 0;
    let startedAt = 0;
    let pressedAt = 0;
    let suppressClick = false;
    const reasons = new Set(); // why the story is paused: a finger on it, or the comments sheet
    const isFrozen = () => reasons.size > 0;

    const bars = el("div", { class: "soc-story-bars" }, items.map(() => el("div", { class: "soc-story-bar" }, [el("span")])));
    const head = el("div", { class: "soc-story-head" }, [
      avatarEl(owner && owner.avatar, owner ? (owner.name || owner.username) : "", 36),
      el("div", { class: "soc-story-meta" }, [
        el("div", { class: "soc-story-name", text: isMine ? "My update" : (owner.name || owner.username) }),
        el("div", { class: "soc-story-time" }),
      ]),
    ]);
    const stage = el("div", { class: "soc-story-stage" });
    const foot = el("div", { class: "soc-story-foot" });
    const left = el("button", { type: "button", class: "soc-story-zone left", "aria-label": "Previous" });
    const right = el("button", { type: "button", class: "soc-story-zone right", "aria-label": "Next" });
    const node = el("div", { class: "soc-story", role: "dialog", "aria-label": "Update" }, [stage, bars, head, left, right, foot]);
    storyNode = node;
    activeStoryClose = () => closeStory();
    swipeDownToClose(node, () => closeStory());
    document.body.append(node);
    left.addEventListener("click", () => { if (suppressClick) { suppressClick = false; return; } show(index - 1); });
    right.addEventListener("click", () => { if (suppressClick) { suppressClick = false; return; } show(index + 1); });

    // Holding a status pauses it; letting go carries on from the same place.
    function pauseStory() {
      if (video) video.pause();
      else if (storyTimer) {
        clearTimeout(storyTimer);
        storyTimer = null;
        remaining = Math.max(0, remaining - (Date.now() - startedAt));
      }
    }
    function resumeStory() {
      if (video) video.play().catch(() => {});
      else if (!storyTimer && remaining > 0 && storyNode === node) {
        startedAt = Date.now();
        storyTimer = setTimeout(() => show(index + 1), remaining);
      }
    }
    function addReason(reason) {
      const was = isFrozen();
      reasons.add(reason);
      if (!was) pauseStory();
    }
    function removeReason(reason) {
      const was = isFrozen();
      reasons.delete(reason);
      if (was && !isFrozen()) resumeStory();
    }
    function schedule(ms) {
      remaining = ms;
      startedAt = Date.now();
      clearTimeout(storyTimer);
      storyTimer = isFrozen() ? null : setTimeout(() => show(index + 1), ms);
    }

    node.addEventListener("pointerdown", (event) => {
      if (event.target.closest(".soc-story-close, .soc-story-delete, .soc-story-like, .soc-story-comment, .soc-comments")) return;
      pressedAt = Date.now();
      addReason("press");
    });
    const release = () => {
      if (!reasons.has("press")) return;
      if (Date.now() - pressedAt > 250) suppressClick = true; // a hold is not a tap
      removeReason("press");
      setTimeout(() => { suppressClick = false; }, 0);
    };
    storyRelease = release;

    function show(next) {
      clearTimeout(storyTimer);
      storyTimer = null;
      if (next < 0) next = 0;
      if (next >= items.length) return closeStory();
      index = next;
      video = null;
      const item = items[index];
      bars.replaceChildren(...items.map((_, n) => el("div", {
        class: "soc-story-bar" + (n < index ? " done" : n === index ? " active" : ""),
      }, [el("span")])));
      head.querySelector(".soc-story-time").textContent = timeAgo(item.at);
      foot.replaceChildren(...footFor(item));
      if (!isMine && !item.viewed) {
        item.viewed = true;
        api(`/status/${item.id}/view`, { method: "POST" }).catch(() => {});
      }
      const activeBar = bars.children[index].firstChild;
      if (item.kind === "video") {
        const player = el("video", { src: item.content, playsinline: "", autoplay: "", preload: "auto" });
        video = player;
        player.addEventListener("loadedmetadata", () => {
          activeBar.style.setProperty("--dur", `${Math.max(1, player.duration)}s`);
        });
        player.addEventListener("ended", () => show(index + 1));
        player.addEventListener("error", () => show(index + 1));
        stage.replaceChildren(player);
        activeBar.style.setProperty("--dur", "30s");
        if (!isFrozen()) player.play().catch(() => {});
      } else {
        stage.replaceChildren(el("img", { src: item.content, alt: "" }));
        activeBar.style.setProperty("--dur", "5s");
        schedule(5000);
      }
    }

    function footFor(item) {
      if (isMine) {
        const views = el("span", { text: `${item.views || 0} view${item.views === 1 ? "" : "s"}` });
        const comments = el("button", { type: "button", class: "soc-story-comment", text: `Comments ${item.comments || 0}` });
        comments.addEventListener("click", (event) => { event.stopPropagation(); openComments(item, comments); });
        return [views, comments, deleteButton(item)];
      }
      const likeCount = el("span", { class: "soc-story-count", text: item.likes ? String(item.likes) : "" });
      const like = el("button", { type: "button", class: "soc-story-like" + (item.liked ? " on" : ""), "aria-label": "Like" });
      const paintLike = () => {
        like.classList.toggle("on", !!item.liked);
        like.innerHTML = HEART_SVG(!!item.liked);
        like.append(likeCount);
        likeCount.textContent = item.likes ? String(item.likes) : "";
      };
      paintLike();
      like.addEventListener("click", async (event) => {
        event.stopPropagation();
        const before = { liked: !!item.liked, likes: item.likes || 0 };
        item.liked = !before.liked;
        item.likes = Math.max(0, before.likes + (item.liked ? 1 : -1));
        paintLike();
        try {
          const data = await api(`/status/${item.id}/like`, { method: "POST" });
          item.liked = data.liked;
          item.likes = data.likes;
        } catch (_) {
          item.liked = before.liked;
          item.likes = before.likes;
        }
        paintLike();
      });
      const comments = el("button", { type: "button", class: "soc-story-comment", text: `Comments${item.comments ? " " + item.comments : ""}` });
      comments.addEventListener("click", (event) => { event.stopPropagation(); openComments(item, comments); });
      return [like, comments];
    }

    // The comments sheet: opening it pauses the story.
    function openComments(item, counter) {
      if (node.querySelector(".soc-comments")) return;
      addReason("sheet");
      const list = el("div", { class: "soc-comment-list" }, [el("p", { class: "soc-note", text: "Loading…" })]);
      const input = el("input", { type: "text", maxlength: "300", placeholder: "Write a comment", "aria-label": "Write a comment" });
      const send = el("button", { type: "submit", class: "soc-btn", text: "Send" });
      const note = el("p", { class: "soc-note" });
      const form = el("form", { class: "soc-comments-form" }, [input, send]);
      const sheet = el("div", { class: "soc-comments", role: "dialog", "aria-label": "Comments" }, [
        el("div", { class: "soc-comments-head" }, [el("span", { text: "Comments" })]),
        list, note, form,
      ]);
      node.append(sheet);
      const shut = () => { sheet.remove(); removeReason("sheet"); };
      swipeDownToClose(sheet, shut);
      const row = (c) => el("div", { class: "soc-comment" + (c.mine ? " mine" : "") }, [
        el("div", { class: "soc-comment-name", text: c.name }),
        el("div", { class: "soc-comment-text", text: c.text }),
      ]);
      api(`/status/${item.id}/comments`).then((data) => {
        list.replaceChildren(...(data.comments.length ? data.comments.map(row) : [el("p", { class: "soc-note", text: "No comments yet." })]));
      }).catch((err) => { note.textContent = err.message; });
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        send.disabled = true;
        try {
          const data = await api(`/status/${item.id}/comments`, { method: "POST", body: JSON.stringify({ text }) });
          input.value = "";
          note.textContent = "";
          list.querySelector(".soc-note")?.remove();
          list.append(row(data.comment));
          item.comments = (item.comments || 0) + 1;
          counter.textContent = `Comments ${item.comments}`;
        } catch (err) {
          note.textContent = err.message;
        } finally {
          send.disabled = false;
        }
      });
    }

    function deleteButton(item) {
      const btn = el("button", { type: "button", class: "soc-story-delete", text: "Delete" });
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await api(`/status/${item.id}`, { method: "DELETE" });
          items.splice(items.indexOf(item), 1);
          if (!items.length) closeStory();
          else show(Math.min(index, items.length - 1));
          refreshStatuses();
        } catch (err) {
          btn.disabled = false;
        }
      });
      return btn;
    }

    show(index);
  }

  // ---------- Groups: a name, friends as members, and admins who can change the group ----------
  let groupsData = [];
  let gp = null; // the open group chat
  const CLOSE_SVG = '<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>';
  const MORE_SVG = '<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>';
  const SEND_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><path d="M2 21l21-9L2 3v7l15 2-15 2z"/></svg>';

  async function refreshGroups() {
    if (!session()) return;
    try {
      const data = await api("/groups");
      groupsData = data.groups;
      cacheWrite("groups", groupsData.slice(0, 200));
    } catch (_) {
      return;
    }
    renderConvos();
    const screen = document.querySelector(".soc-screen-groups");
    if (screen) paintGroups(screen.querySelector(".soc-screen-body"));
  }

  // Three moving dots, shown in place of the last message while someone is typing.
  function typingDots() {
    return el("span", { class: "typing-bubble soc-row-typing", role: "status", "aria-label": "Typing" }, [el("i"), el("i"), el("i")]);
  }

  function groupRow(group) {
    const key = "group:" + group.id;
    const muted = isMuted(key);
    const pinned = isPinned(key);
    const draft = getDraft(key);
    const unread = group.unread || 0;
    const badge = unread > 0 && !muted ? el("span", { class: "soc-badge", text: unread > 99 ? "99+" : String(unread) }) : null;
    const line = group.typing ? typingDots()
      : draft ? el("span", { class: "soc-draft", text: "Draft: " + draft })
      : el("span", { text: group.last || "No messages yet" });
    const row = el("button", { class: "soc-convo soc-group-row" + (unread > 0 ? " unseen" : "") + (pinned ? " pinned" : ""), type: "button", "data-search": String(group.name).toLowerCase() }, [
      avatarEl(null, group.name, 56),
      el("div", { class: "soc-convo-body" }, [
        el("div", { class: "soc-convo-top" }, [
          el("span", { class: "soc-convo-name", text: group.name }),
          pinned ? el("span", { class: "soc-pin", html: ICON_PIN, "aria-label": "Pinned" }) : null,
          muted ? el("span", { class: "soc-mute", html: ICON_MUTE, "aria-label": "Muted" }) : null,
        ]),
        el("div", { class: "soc-members", text: `${group.members} members` }),
        el("div", { class: "soc-convo-line" }, [line]),
      ]),
      el("div", { class: "soc-convo-side" }, [
        el("span", { class: "soc-convo-time", text: group.at ? shortTime(group.at) : "" }),
        badge,
      ]),
    ]);
    rowPress(row, key, group.name, () => openGroup(group.id));
    return row;
  }

  function openGroups() {
    if (!session()) {
      openScreen("Groups", signedOutNote());
      return;
    }
    const screen = openScreen("Groups", el("div", { class: "soc-groups" }));
    screen.classList.add("soc-screen-groups");
    const head = screen.querySelector(".soc-screen-head");
    head.append(el("div", { class: "soc-head-actions" }, [
      headIcon("Search groups", ICON_SEARCH, () => {
        const box = screen.querySelector(".soc-group-search");
        if (box) { box.hidden = !box.hidden; if (!box.hidden) box.focus(); }
      }),
      headIcon("Create group", ICON_GROUP_ADD, () => openNewGroup()),
    ]));
    paintGroups(screen.querySelector(".soc-screen-body"));
    refreshGroups();
  }

  function paintGroups(body) {
    if (!body) return;
    const chips = el("div", { class: "soc-chips soc-screen-chips" }, [["all", "All"], ["pinned", "Pinned"], ["muted", "Muted"]].map(([key, label]) => {
      const btn = el("button", { type: "button", class: "soc-chip", text: label });
      btn.setAttribute("aria-pressed", String(groupFilter === key));
      btn.addEventListener("click", () => { groupFilter = key; paintGroups(body); });
      return btn;
    }));
    const search = el("input", { type: "search", class: "soc-group-search", placeholder: "Search groups", hidden: "", value: groupQuery });
    const list = el("div", { class: "soc-group-list" });
    const matches = (group) => {
      const key = "group:" + group.id;
      if (groupQuery && !String(group.name).toLowerCase().includes(groupQuery)) return false;
      if (groupFilter === "pinned") return isPinned(key);
      if (groupFilter === "muted") return isMuted(key);
      return true;
    };
    const paintList = () => {
      const shown = groupsData.filter(matches);
      list.replaceChildren(...(shown.length ? shown.map(groupRow) : [
        el("p", { class: "soc-note", text: groupsData.length ? "No groups match this filter." : "No groups yet. Create one with your friends." }),
      ]));
    };
    search.addEventListener("input", () => { groupQuery = search.value.trim().toLowerCase(); paintList(); });
    const create = el("button", { class: "soc-convo soc-new-group", type: "button" }, [
      el("span", { class: "soc-new-group-icon", html: ICON_PENCIL }),
      el("div", { class: "soc-convo-body" }, [
        el("div", { class: "soc-convo-top" }, [el("span", { class: "soc-convo-name", text: "New group" })]),
        el("div", { class: "soc-convo-line" }, [el("span", { text: "Choose friends. You become the admin." })]),
      ]),
    ]);
    create.addEventListener("click", openNewGroup);
    body.replaceChildren(chips, search, create, el("p", { class: "soc-label soc-recent", text: "Your groups" }), list);
    paintList();
  }

  async function openNewGroup() {
    let friends = [];
    try {
      friends = (await api("/friends")).friends;
    } catch (err) {
      openScreen("New group", el("p", { class: "soc-note", text: err.message }));
      return;
    }
    const name = el("input", { type: "text", maxlength: "60", placeholder: "Group name", autocomplete: "off" });
    const status = el("p", { class: "soc-note" });
    const picked = new Set();
    const list = el("div", { class: "soc-pick-list" }, friends.length
      ? friends.map((friend) => {
        const box = el("input", { type: "checkbox", "aria-label": `Add ${displayName(friend)}` });
        box.addEventListener("change", () => (box.checked ? picked.add(friend.username) : picked.delete(friend.username)));
        return el("label", { class: "soc-pick" }, [avatarEl(friend.avatar, displayName(friend), 40), el("span", { class: "soc-pick-name", text: displayName(friend) }), box]);
      })
      : [el("p", { class: "soc-note", text: "Add friends first, then you can put them in a group." })]);
    const create = el("button", { type: "button", class: "soc-btn", text: "Create group" });
    create.addEventListener("click", async () => {
      create.disabled = true;
      status.textContent = "";
      try {
        const data = await api("/groups", { method: "POST", body: JSON.stringify({ name: name.value, members: [...picked] }) });
        closeScreen();
        await refreshGroups();
        openGroup(data.id);
      } catch (err) {
        status.textContent = err.message;
        create.disabled = false;
      }
    });
    const body = el("div", { class: "soc-new-group-form" }, [
      el("p", { class: "soc-label", text: "Group name" }),
      name,
      el("p", { class: "soc-note", text: "You will be the admin of this group. You can make other admins later." }),
      el("p", { class: "soc-label", text: "Members" }),
      list,
      status,
      create,
    ]);
    openScreen("New group", body);
  }

  function closeGroup() {
    flushDraft();
    if (!gp) return;
    clearInterval(gp.timer);
    if (gp.stopRecording) gp.stopRecording();
    closeReactPop();
    gp.pane.remove();
    $("app").classList.remove("soc-open", "show-chat");
    gp = null;
  }

  // ---- Group calls: any member can join the group's call, and leave whenever they like. ----
  // Phones connect to each other directly. Of any two people, the one with the lower account number makes the offer.
  const GROUP_POLL_MS = 1000;
  const GROUP_BANNER_MS = 4000;
  const GROUP_LABEL = (text) => el("span", { class: "ic-label", text });
  let gcall = null;          // the group call this phone is in
  let gcBusy = false;

  function gcSend(to, kind, payload) {
    if (!gcall) return;
    api(`/group-calls/${gcall.id}/signal`, { method: "POST", body: JSON.stringify({ to, kind, payload }) }).catch(() => {});
  }

  function gcMakePeer(member) {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const peer = { id: member.id, name: member.name, pc, stream: new MediaStream(), pending: [], audio: null };
    gcall.local.getTracks().forEach((t) => pc.addTrack(t, gcall.local));
    pc.ontrack = (e) => {
      peer.stream.addTrack(e.track);
      if (e.track.kind === "audio" && !peer.audio) {
        peer.audio = el("audio", { autoplay: "", playsinline: "" });
        peer.audio.srcObject = peer.stream;
        document.body.append(peer.audio);
        peer.audio.play().catch(() => {});
      }
      gcPaint();
    };
    pc.onicecandidate = (e) => { if (e.candidate) gcSend(member.id, "ice", JSON.stringify(e.candidate)); };
    pc.onconnectionstatechange = () => { if (pc.connectionState === "failed") gcPaint(); };
    gcall.peers.set(member.id, peer);
    if (gcall.me < member.id) {
      pc.createOffer()
        .then((offer) => pc.setLocalDescription(offer))
        .then(() => gcSend(member.id, "offer", JSON.stringify(pc.localDescription)))
        .catch(() => {});
    }
    return peer;
  }

  function gcDropPeer(id) {
    const peer = gcall && gcall.peers.get(id);
    if (!peer) return;
    try { peer.pc.close(); } catch (_) { /* already closed */ }
    if (peer.audio) { peer.audio.pause(); peer.audio.srcObject = null; peer.audio.remove(); }
    gcall.peers.delete(id);
  }

  async function gcFlushPending(peer) {
    const queued = peer.pending.splice(0);
    for (const candidate of queued) {
      try { await peer.pc.addIceCandidate(candidate); } catch (_) { /* stale candidate */ }
    }
  }

  async function gcHandleSignal(sig) {
    let peer = gcall.peers.get(sig.from);
    if (!peer) {
      const member = gcall.members.find((m) => m.id === sig.from);
      if (!member) return;
      peer = gcMakePeer(member);
    }
    const pc = peer.pc;
    try {
      if (sig.kind === "ice") {
        const candidate = JSON.parse(sig.payload);
        if (pc.remoteDescription && pc.remoteDescription.type) await pc.addIceCandidate(candidate);
        else peer.pending.push(candidate);
      } else if (sig.kind === "offer") {
        await pc.setRemoteDescription(JSON.parse(sig.payload));
        await gcFlushPending(peer);
        await pc.setLocalDescription(await pc.createAnswer());
        gcSend(sig.from, "answer", JSON.stringify(pc.localDescription));
      } else if (sig.kind === "answer") {
        await pc.setRemoteDescription(JSON.parse(sig.payload));
        await gcFlushPending(peer);
      }
    } catch (_) { /* a repeated or stale signal; the next one carries on */ }
  }

  let gcTickBusy = false;
  async function gcTick() {
    if (!gcall || gcTickBusy) return;
    gcTickBusy = true;
    const mine = gcall;
    try {
      const data = await api(`/group-calls/${mine.id}/poll?after=${mine.after}`);
      if (gcall !== mine) return;
      if (data.ended) { gcFinish("The group call has ended.", false); return; }
      mine.members = data.members;
      const ids = new Set(data.members.map((m) => m.id));
      for (const m of data.members) if (m.id !== mine.me && !mine.peers.has(m.id)) gcMakePeer(m);
      for (const id of [...mine.peers.keys()]) if (!ids.has(id)) gcDropPeer(id);
      for (const sig of data.signals) {
        mine.after = Math.max(mine.after, sig.id);
        await gcHandleSignal(sig);
      }
      gcPaint();
    } catch (_) { /* try again on the next tick */ }
    finally { gcTickBusy = false; }
  }

  function gcBuild(title) {
    const video = !!gcall.video;
    const grid = el("div", { class: "gc-grid" });
    const count = el("p", { class: "ic-status", text: "" });
    const kicker = el("p", { class: "ic-kicker", text: "Group call" });
    const name = el("h2", { class: "ic-name", text: title || "Group" });
    const btn = (label, icon) => el("button", { type: "button", class: "ic-btn", "aria-label": label, html: icon });
    const cell = (label, button) => el("div", { class: "ic-cell" }, [button, GROUP_LABEL(label)]);
    const muteBtn = btn("Mute", CI.mic);
    const videoBtn = btn("Camera off", CI.videoOff);
    const flipBtn = btn("Flip camera", CI.flip);
    const cells = [cell("mute", muteBtn)];
    if (video) cells.push(cell("camera", videoBtn), cell("flip", flipBtn));
    const leaveBtn = el("button", { type: "button", class: "ic-end", "aria-label": "Leave call", html: CI.hang });
    const overlay = el("div", { class: "ic-call gc-call", role: "dialog", "aria-label": "Group call" }, [
      el("div", { class: "ic-top" }, [kicker, name, count]),
      grid,
      el("div", { class: "ic-pad" }),
      el("div", { class: "ic-controls" }, cells),
      el("div", { class: "ic-endrow" }, [leaveBtn]),
    ]);
    Object.assign(gcall, { overlay, grid, count, muteBtn, videoBtn });
    muteBtn.addEventListener("click", () => gcToggleMute());
    if (video) {
      videoBtn.addEventListener("click", () => gcToggleCamera());
      flipBtn.addEventListener("click", () => gcFlip());
    }
    leaveBtn.addEventListener("click", () => gcFinish("", true)); // immediate: the screen closes before the server hears
  }

  function gcPaint() {
    if (!gcall || !gcall.grid) return;
    const people = [{ id: gcall.me, name: "You", avatar: null, self: true }].concat(
      gcall.members.filter((m) => m.id !== gcall.me).map((m) => ({ id: m.id, name: m.name, avatar: m.avatar, self: false }))
    );
    const keep = new Set();
    for (const person of people) {
      keep.add(person.id);
      let tile = gcall.tiles.get(person.id);
      if (!tile) {
        const video = el("video", { class: "gc-video", autoplay: "", playsinline: "" });
        video.muted = true;
        const avatarBox = el("div", { class: "gc-avatar" }, [avatarEl(person.avatar || null, person.name, 76)]);
        const label = el("span", { class: "gc-name", text: person.self ? "You" : person.name });
        const node = el("div", { class: "gc-tile" + (person.self ? " is-self" : "") }, [video, avatarBox, label]);
        tile = { node, video, avatarBox, label };
        gcall.tiles.set(person.id, tile);
        gcall.grid.append(node);
      }
      const peer = person.self ? null : gcall.peers.get(person.id);
      const stream = person.self ? gcall.local : (peer ? peer.stream : null);
      if (tile.video.srcObject !== stream) tile.video.srcObject = stream;
      const hasVideo = !!stream && stream.getVideoTracks().length > 0 && (!person.self || gcall.cameraOn);
      tile.video.hidden = !hasVideo;
      tile.avatarBox.hidden = hasVideo;
      tile.node.classList.toggle("is-solo", people.length === 1);
    }
    for (const [id, tile] of gcall.tiles) {
      if (!keep.has(id)) { tile.node.remove(); gcall.tiles.delete(id); }
    }
    gcall.count.textContent = people.length === 1 ? "Waiting for others to join" : `${people.length} in the call`;
    gcall.muteBtn.classList.toggle("on", !!gcall.muted);
    gcall.muteBtn.innerHTML = gcall.muted ? CI.micOff : CI.mic;
    if (gcall.videoBtn) {
      gcall.videoBtn.classList.toggle("on", !gcall.cameraOn);
      gcall.videoBtn.innerHTML = gcall.cameraOn ? CI.video : CI.videoOff;
    }
  }

  function gcToggleMute() {
    gcall.muted = !gcall.muted;
    gcall.local.getAudioTracks().forEach((t) => { t.enabled = !gcall.muted; });
    gcPaint();
  }

  function gcToggleCamera() {
    if (!gcall.video) return;
    gcall.cameraOn = !gcall.cameraOn;
    gcall.local.getVideoTracks().forEach((t) => { t.enabled = gcall.cameraOn; });
    gcPaint();
  }

  async function gcFlip() {
    if (!gcall || !gcall.video) return;
    const next = gcall.facing === "user" ? "environment" : "user";
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: next } } });
      const track = fresh.getVideoTracks()[0];
      const old = gcall.local.getVideoTracks()[0];
      if (old) { gcall.local.removeTrack(old); old.stop(); }
      gcall.local.addTrack(track);
      track.enabled = gcall.cameraOn;
      gcall.facing = next;
      gcall.peers.forEach((p) => p.pc.getSenders().forEach((s) => {
        if (s.track && s.track.kind === "video") s.replaceTrack(track).catch(() => {});
      }));
    } catch (_) {
      notifyProfile("Could not switch the camera.");
    }
    gcPaint();
  }

  // Ends the group call on this phone at once. The server is told in the background.
  function gcFinish(reason, tellServer) {
    const mine = gcall;
    if (!mine) return;
    gcall = null;
    clearInterval(mine.poll);
    mine.peers.forEach((p) => {
      try { p.pc.close(); } catch (_) { /* already closed */ }
      if (p.audio) { p.audio.pause(); p.audio.srcObject = null; p.audio.remove(); }
    });
    mine.local.getTracks().forEach((t) => t.stop());
    if (mine.overlay) mine.overlay.remove();
    document.body.classList.remove("in-call");
    if (tellServer) api(`/groups/${mine.gid}/call/leave`, { method: "POST" }).catch(() => {});
    if (reason) notifyProfile(reason);
  }

  // Anyone in the group can join. Joining never rings anyone: the call is open to the whole group.
  async function joinGroupCall(groupId, video, title) {
    if (gcall) { notifyProfile("You are already in a group call."); return; }
    if (live || ringing) { notifyProfile("Finish your current call first."); return; }
    if (gcBusy) return;
    gcBusy = true;
    let local = null;
    try {
      local = await localMedia(!!video);
      const data = await api(`/groups/${groupId}/call/join`, { method: "POST", body: JSON.stringify({ video: !!video }) });
      const call = data.call;
      gcall = {
        gid: groupId, id: call.id, video: !!call.video, me: Number(session().id), local,
        members: call.members, peers: new Map(), tiles: new Map(), after: 0,
        muted: false, cameraOn: !!call.video, facing: "user", poll: 0,
      };
    } catch (err) {
      if (local) local.getTracks().forEach((t) => t.stop());
      notifyProfile(err.message || "Could not join the group call.");
      return;
    } finally {
      gcBusy = false;
    }
    gcBuild(title);
    document.body.classList.add("in-call");
    document.body.append(gcall.overlay);
    gcall.poll = setInterval(gcTick, GROUP_POLL_MS);
    gcPaint();
    gcTick();
  }

  // The banner at the top of a group chat: a call that is running now, and a way to join it.
  async function paintGroupBanner(groupId, banner, title) {
    let data;
    try { data = await api(`/groups/${groupId}/call`); } catch (_) { return; }
    const call = data && data.call;
    banner.hidden = !call;
    if (!call) { banner.replaceChildren(); return; }
    const names = call.members.map((m) => (m.name || m.username).split(" ")[0]);
    const shown = names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "");
    const joined = !!call.joined;
    const join = el("button", { type: "button", class: "gc-join", text: joined ? "Joined" : "Join" });
    join.disabled = joined;
    join.addEventListener("click", () => joinGroupCall(groupId, call.video, title));
    banner.replaceChildren(
      el("span", { class: "gc-banner-text", text: `${call.video ? "Video" : "Group"} call in progress · ${shown}` }),
      join,
    );
  }

  async function openGroup(id) {
    closeDm();
    closeGroup();
    closeScreen();
    const app = $("app");
    const pane = el("section", { class: "chat soc-pane soc-group-pane", "aria-label": "Group chat" });
    const back = el("button", { class: "icon-btn back-btn", type: "button", "aria-label": "Back", html: BACK_SVG });
    const title = el("div", { class: "name", text: "Group" });
    const sub = el("div", { class: "status", text: "" });
    const more = el("button", { class: "icon-btn", type: "button", "aria-label": "Group info", title: "Group info", html: MORE_SVG });
    const callBtn = el("button", { class: "icon-btn", type: "button", "aria-label": "Group call", title: "Group call", html: ICON_PHONE });
    const videoBtn = el("button", { class: "icon-btn", type: "button", "aria-label": "Group video call", title: "Group video call", html: ICON_VIDEO });
    const header = el("header", { class: "chat-header" }, [
      back, avatarEl(null, "G", 38), el("div", { class: "chat-title" }, [title, sub]), callBtn, videoBtn, more,
    ]);
    const banner = el("div", { class: "gc-banner" });
    banner.hidden = true;
    callBtn.addEventListener("click", () => joinGroupCall(id, false, title.textContent));
    videoBtn.addEventListener("click", () => joinGroupCall(id, true, title.textContent));
    const list = el("main", { class: "messages" });
    const error = el("p", { class: "error-text" });
    const parts = buildComposer();
    wireDraft(parts.input, "group:" + id, parts.composer);
    pane.append(header, banner, list, error, parts.composer);
    applyChatWallpaper("group:" + id, list);
    attachAssist(pane, list, parts);
    app.append(pane);
    app.classList.add("show-chat", "soc-open");

    gp = { id, pane, list, timer: 0, group: null, stopRecording: null };
    const engine = chatEngine({
      list, error,
      showSender: true,
      isOpen: () => !!gp && gp.id === id,
      react: (msg, emoji) => reactTo(engine, error, msg, emoji, `/groups/messages/${msg.id}/react`),
      editMessage: (id, text) => api(`/groups/messages/${id}`, { method: "PUT", body: JSON.stringify({ text }) }),
      deleteMessage: (id) => api(`/groups/messages/${id}`, { method: "DELETE" }),
      scope: "group", changed: () => engine.refresh(),
      fetchMessages: () => api(`/groups/${id}/messages`).then((d) => d.messages),
      postMessage: (kind, content, replyTo) => api(`/groups/${id}/messages`, { method: "POST", body: JSON.stringify({ kind, text: content, reply_to: replyTo || null }) }).then((d) => d.message),
    });
    const voice = wireComposer(parts, engine, error);
    gp.stopRecording = voice.stop;
    const typing = attachTyping(parts.input, parts.composer, "group", String(id));
    attachReply(parts.composer, engine, parts.input);
    back.addEventListener("click", closeGroup);
    more.addEventListener("click", () => openGroupInfo(id));

    async function loadHeader() {
      try {
        const info = await api(`/groups/${id}`);
        if (gp && gp.id === id) {
          gp.group = info;
          title.textContent = info.name;
          sub.textContent = `${info.members.length} members`;
        }
      } catch (err) {
        if (gp && gp.id === id) error.textContent = err.message;
      }
    }

    loadHeader();
    engine.refresh();
    paintGroupBanner(id, banner, title.textContent);
    gp.timer = setInterval(() => { if (document.hidden) return; engine.refresh(); typing.refresh(); }, CHAT_POLL_MS);
    gp.bannerTimer = setInterval(() => { if (!document.hidden && gp && gp.id === id) paintGroupBanner(id, banner, title.textContent); }, GROUP_BANNER_MS);
  }

  async function openGroupInfo(id) {
    let info;
    try {
      info = await api(`/groups/${id}`);
    } catch (err) {
      openScreen("Group", el("p", { class: "soc-note", text: err.message }));
      return;
    }
    const screen = openScreen(info.name, el("div", { class: "soc-group-info" }));
    screen.classList.add("soc-screen-group-info");
    paintGroupInfo(screen.querySelector(".soc-screen-body"), id);
  }

  async function paintGroupInfo(body, id) {
    let info, friends = [];
    try {
      info = await api(`/groups/${id}`);
      friends = (await api("/friends")).friends;
    } catch (err) {
      body.replaceChildren(el("p", { class: "soc-note", text: err.message }));
      return;
    }
    const isAdmin = info.my_role === "admin";
    const status = el("p", { class: "soc-note" });
    const run = async (fn) => {
      status.textContent = "";
      try {
        await fn();
        await paintGroupInfo(body, id);
        refreshGroups();
        if (gp && gp.id === id) gp.group = null;
      } catch (err) {
        status.textContent = err.message;
      }
    };
    const actionBtn = (label, onClick, ghost = false) => {
      const btn = el("button", { type: "button", class: ghost ? "soc-btn soc-ghost" : "soc-btn", text: label });
      btn.addEventListener("click", () => run(onClick));
      return btn;
    };

    const nameInput = el("input", { type: "text", maxlength: "60", value: info.name, disabled: isAdmin ? null : "" });
    const saveName = actionBtn("Save name", () => api(`/groups/${id}`, { method: "PUT", body: JSON.stringify({ name: nameInput.value }) }));
    const memberRows = info.members.map((m) => {
      const badge = m.role === "admin" ? el("span", { class: "soc-badge-admin", text: "Admin" }) : null;
      const actions = [];
      if (isAdmin && m.id !== info.my_id) {
        actions.push(actionBtn(m.role === "admin" ? "Remove admin" : "Make admin",
          () => api(`/groups/${id}/role`, { method: "POST", body: JSON.stringify({ username: m.username, role: m.role === "admin" ? "member" : "admin" }) }), true));
        actions.push(actionBtn("Remove", () => api(`/groups/${id}/members/remove`, { method: "POST", body: JSON.stringify({ username: m.username }) }), true));
      }
      return el("div", { class: "soc-row-user" }, [
        avatarEl(m.avatar, m.name || m.username, 44),
        el("div", { class: "soc-meta" }, [
          el("div", { class: "soc-name" }, [el("span", { text: m.id === info.my_id ? "You" : (m.name || m.username) }), badge]),
          el("div", { class: "soc-handle", text: "@" + m.username }),
        ]),
        el("div", { class: "soc-actions" }, actions),
      ]);
    });
    const inGroup = new Set(info.members.map((m) => m.username));
    const addable = friends.filter((f) => !inGroup.has(f.username));
    const addSection = isAdmin ? el("div", { class: "soc-section" }, [
      el("p", { class: "soc-label", text: "Add friends" }),
      ...(addable.length ? addable.map((f) => el("div", { class: "soc-row-user" }, [
        avatarEl(f.avatar, displayName(f), 40),
        el("div", { class: "soc-meta" }, [el("div", { class: "soc-name", text: displayName(f) }), el("div", { class: "soc-handle", text: "@" + f.username })]),
        el("div", { class: "soc-actions" }, [actionBtn("Add", () => api(`/groups/${id}/members`, { method: "POST", body: JSON.stringify({ username: f.username }) }))]),
      ])) : [el("p", { class: "soc-note", text: "All your friends are in this group." })]),
    ]) : null;
    const leave = actionBtn("Leave group", async () => {
      await api(`/groups/${id}/leave`, { method: "POST" });
      closeScreen();
      closeGroup();
      refreshGroups();
    }, true);
    leave.classList.add("soc-danger");

    const groupSearch = el("button", { type: "button", class: "soc-btn soc-ghost", text: "Search in chat" });
    groupSearch.addEventListener("click", () => { closeScreen(); if (gp && gp.id === id) startChatSearch(gp.pane, gp.list); });
    const groupWall = el("button", { type: "button", class: "soc-btn soc-ghost", text: "Wallpaper for this chat" });
    groupWall.addEventListener("click", () => { closeScreen(); if (gp && gp.id === id) openChatWallpaper("group:" + id, gp.list); });
    body.replaceChildren(
      el("div", { class: "soc-section" }, [groupSearch, groupWall]),
      el("p", { class: "soc-label", text: "Group name" }),
      el("div", { class: "soc-name-row" }, [nameInput, isAdmin ? saveName : el("span", { class: "soc-note", text: "Only admins can rename the group." })]),
      el("p", { class: "soc-label soc-recent", text: `${info.members.length} members` }),
      ...memberRows,
      ...(addSection ? [addSection] : []),
      el("div", { class: "soc-section" }, [leave]),
      status,
    );
  }

  // ---------- Notifications that reach the phone even when the app is closed ----------
  // On as soon as the browser has permission. No separate switch: messages should always reach the phone.
  function notifyOn() {
    try {
      return "Notification" in window && Notification.permission === "granted";
    } catch (_) {
      return false;
    }
  }

  // Asks once, from a tap (browsers only show the permission prompt after a tap).
  function showNotifyBanner() {
    try {
      if (!session() || !("Notification" in window) || !("PushManager" in window)) return;
      if (Notification.permission !== "default") return;
    } catch (_) { return; }
    if ($("soc-notify-bar")) return;
    const btn = el("button", { class: "soc-notify-btn", type: "button", text: "Turn on" });
    const close = el("button", { class: "soc-notify-x", type: "button", "aria-label": "Dismiss", html: svg('<path d="M18 6 6 18M6 6l12 12"/>') });
    close.addEventListener("click", () => bar.remove());
    const bar = el("div", { class: "soc-notify-bar", id: "soc-notify-bar", role: "status" }, [
      el("span", { text: "Turn on notifications so new messages reach you when Zynk is closed." }),
      btn,
      close,
    ]);
    btn.addEventListener("click", async () => {
      try {
        const permission = await Notification.requestPermission();
        if (permission === "granted") subscribeToPush();
      } catch (_) { /* the browser refused: nothing else to do */ }
      bar.remove();
    });
    document.body.append(bar);
  }

  function base64UrlToBytes(text) {
    const padded = text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
    const raw = atob(padded);
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }

  function bytesToBase64Url(buffer) {
    const bytes = new Uint8Array(buffer);
    let text = "";
    for (const byte of bytes) text += String.fromCharCode(byte);
    return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  async function subscribeToPush() {
    if (!session() || !("PushManager" in window) || !notifyOn()) return;
    try {
      const reg = await navigator.serviceWorker.ready;
      const keyRes = await fetch("/push/key");
      const { key } = await keyRes.json();
      if (!key) return;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(key) });
      }
      await api("/push/subscribe", {
        method: "POST",
        body: JSON.stringify({
          endpoint: sub.endpoint,
          keys: { p256dh: bytesToBase64Url(sub.getKey("p256dh")), auth: bytesToBase64Url(sub.getKey("auth")) },
        }),
      });
    } catch (_) {
      // Push is not available here (for example iPhone outside the Home Screen app): the app still works.
    }
  }

  // ---------- Chat wallpaper: plain by default, or a suggested picture, or one from the gallery ----------
  const WALLPAPER_KEY = "zynk.wallpaper";
  const WALLPAPERS = [
    { name: "Plain", value: "" },
    { name: "Aurora", value: "radial-gradient(900px 600px at 15% 10%, rgba(31,111,107,0.85), transparent 60%), radial-gradient(800px 700px at 95% 95%, rgba(43,47,122,0.8), transparent 55%), linear-gradient(#0d1b22, #0d1b22)" },
    { name: "Ocean dusk", value: "linear-gradient(170deg, #0f2027 0%, #203a43 50%, #2c5364 100%)" },
    { name: "Velvet", value: "radial-gradient(700px 500px at 80% 0%, rgba(120,70,170,0.55), transparent 60%), linear-gradient(170deg, #1a1033 0%, #2d1f4f 100%)" },
    { name: "Forest mist", value: "radial-gradient(700px 500px at 20% 90%, rgba(70,140,100,0.45), transparent 60%), linear-gradient(170deg, #0f2b1e 0%, #1c4a37 100%)" },
    { name: "Linen", value: "radial-gradient(600px 400px at 90% 10%, rgba(200,170,130,0.22), transparent 60%), linear-gradient(170deg, #2b2620 0%, #3f362d 100%)" },
    { name: "Graphite", value: "linear-gradient(160deg, #14171c 0%, #232a33 60%, #1a1f26 100%)" },
  ];

  function wallpaperValue(stored) {
    if (!stored) return "";
    if (stored.startsWith("data:image/")) return `url("${stored}")`;
    const preset = WALLPAPERS.find((item) => item.name === stored);
    return preset ? preset.value : "";
  }

  function applyWallpaper(stored) {
    const value = wallpaperValue(stored);
    const root = document.documentElement.style;
    root.setProperty("--chat-wallpaper-image", value || "none");
  }

  function savedWallpaper() {
    try { return localStorage.getItem(WALLPAPER_KEY) || ""; } catch (_) { return ""; }
  }

  // Shrinks a picture from the gallery so it fits in storage and loads quickly.
  function shrinkWallpaper(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 1080 / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.82));
      };
      img.onerror = () => reject(new Error("That picture could not be opened."));
      img.src = URL.createObjectURL(file);
    });
  }

  function addWallpaperSection() {
    const body = $("sheet-body");
    if (!body || $("soc-wallpapers") || $("sheet-title").textContent !== "Settings") return;
    body.append(wallpaperBox());
  }

  // The chat wallpaper picker: used by Settings in the sheet and in Profile.
  function wallpaperBox() {
    if ($("soc-wallpapers")) return $("soc-wallpapers");
    const status = el("p", { class: "soc-note" });
    const fileInput = el("input", { type: "file", accept: "image/*", hidden: "" });
    const chips = el("div", { class: "soc-wp-grid" });

    function markSelected() {
      const current = savedWallpaper();
      chips.querySelectorAll(".soc-wp-chip").forEach((chip) => {
        chip.classList.toggle("selected", chip.dataset.name === (current || "Plain"));
      });
    }

    function choose(stored) {
      try {
        if (stored) localStorage.setItem(WALLPAPER_KEY, stored);
        else localStorage.removeItem(WALLPAPER_KEY);
        status.textContent = "";
      } catch (_) {
        status.textContent = "This picture is too large to keep. Try a smaller one.";
        return;
      }
      applyWallpaper(stored);
      markSelected();
    }

    for (const item of WALLPAPERS) {
      const chip = el("button", { type: "button", class: "soc-wp-chip", "data-name": item.name, "aria-label": item.name, title: item.name });
      chip.style.setProperty("background-image", item.value || "none", "important");
      chip.style.backgroundColor = "#0c1319";
      chip.append(el("span", { text: item.name }));
      chip.addEventListener("click", () => choose(item.name === "Plain" ? "" : `${item.name}`));
      chips.append(chip);
    }
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      status.textContent = "Preparing your picture…";
      try {
        choose(await shrinkWallpaper(file));
        status.textContent = "Wallpaper set.";
      } catch (err) {
        status.textContent = err.message;
      }
      fileInput.value = "";
    });
    const galleryBtn = el("button", { type: "button", class: "soc-wp-gallery", text: "Choose a picture from your gallery" });
    galleryBtn.addEventListener("click", () => fileInput.click());

    const box = el("div", { class: "soc-wallpapers", id: "soc-wallpapers" }, [
      el("p", { class: "soc-label", text: "Chat wallpaper" }),
      chips,
      galleryBtn,
      status,
      fileInput,
    ]);
    markSelected();
    return box;
  }

  // ---------- Start ----------

  // First visit: the dark glass look until the user picks another colour.
  function applyDefaultLook() {
    let saved = null;
    try { saved = localStorage.getItem(LOOK_KEY); } catch (_) { return; }
    if (saved) return;
    // The default is the dark glass look in the stylesheet: clear any inline colours.
    const style = document.documentElement.style;
    for (const name of ["--header", "--header-text", "--bubble-out", "--bubble-in", "--accent", "--chat-bg"]) style.removeProperty(name);
  }

  // The account changed: drop everything that belonged to the old one, then load the new one at once.
  function resetForAccount() {
    closeGroup();
    closeDm();
    closeScreen();
    document.querySelectorAll(".soc-photo").forEach((node) => node.remove());
    seenLoaded = false;
    seen = {};
    notifiedUpTo = {};
    convos = [];
    statusData = { mine: [], friends: [] };
    restoreCache();
    statusState.clear();
    me = null;
    renderConvos();
    refreshMyAvatar();
    loadMe().then(refreshMyAvatar);
    refreshInbox();
    refreshStatuses();
    refreshGroups();
  }

  // ---------- Online dot, shared locations, the map and @Zynk in a chat ----------
  const PING_MS = 45000;
  const ZYNK_CALL = /@zynk\b/i;
  let mapsPromise = null;
  let sharingNow = false; // am I sharing my location right now
  let myLabel = "";
  let myLat = null; // my real position, once it is found
  let myLng = null;

  // The person's picture with a green dot when they are online.
  function presenceAvatar(node, person) {
    const box = el("span", { class: "soc-presence" }, [node]);
    if (person && person.online) box.append(el("span", { class: "soc-dot", title: "Online" }));
    return box;
  }

  function placeLine(person) {
    const place = person && person.location;
    if (!place) return "";
    return place.label || `${place.lat.toFixed(3)}, ${place.lng.toFixed(3)}`;
  }

  // Keeps the chat header's dot and location line in step with the latest friends list.
  // "today at 21:14" or "3 Dec at 09:05"
  function lastSeenText(iso) {
    const d = new Date(iso);
    const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return d.toDateString() === new Date().toDateString() ? `today at ${time}` : `${d.toLocaleDateString([], { day: "numeric", month: "short" })} at ${time}`;
  }

  function paintHeader(user, avatarBox, handleEl, composer, blockNote) {
    const fresh = convos.find((f) => f.username === user.username) || user;
    const dot = avatarBox.querySelector(".soc-dot");
    if (fresh.online && !dot) avatarBox.append(el("span", { class: "soc-dot", title: "Online" }));
    if (!fresh.online && dot) dot.remove();
    const place = placeLine(fresh);
    if (fresh.blocked) {
      handleEl.textContent = `Blocked · @${user.username}`;
      handleEl.classList.remove("tappable");
      handleEl.onclick = null;
    } else {
      const status = fresh.online ? "online" : fresh.last_seen ? "last seen " + lastSeenText(fresh.last_seen) : "@" + user.username;
      handleEl.textContent = place ? `${status} · ${place}` : status;
      handleEl.classList.toggle("tappable", !!place);
      handleEl.onclick = place ? () => openMap(user.username) : null;
    }
    if (composer) composer.style.display = fresh.blocked ? "none" : "";
    if (blockNote) blockNote.hidden = !fresh.blocked;
  }

  function pingPresence() {
    if (!session()) return;
    api("/presence/ping", { method: "POST" }).catch(() => {});
  }

  // Google Maps loads only when a key is set on the server; otherwise this resolves to null.
  function loadMaps() {
    if (!mapsPromise) {
      mapsPromise = api("/maps/config").then((cfg) => {
        if (!cfg.key) { mapsPromise = null; return null; }
        if (window.google && window.google.maps) return window.google.maps;
        return new Promise((resolve, reject) => {
          const cb = "zynkMaps" + Date.now();
          window[cb] = () => resolve(window.google.maps);
          const script = document.createElement("script");
          script.src = "https://maps.googleapis.com/maps/api/js?key=" + encodeURIComponent(cfg.key) + "&callback=" + cb;
          script.async = true;
          script.onerror = () => { mapsPromise = null; reject(new Error("Google Maps could not load.")); };
          document.head.append(script);
        });
      }).catch(() => { mapsPromise = null; return null; });
    }
    return mapsPromise;
  }

  function labelFor(lat, lng) {
    const fallback = `${lat.toFixed(3)}, ${lng.toFixed(3)}`;
    return loadMaps().then((gmaps) => {
      if (!gmaps) return fallback;
      return new Promise((resolve) => {
        new gmaps.Geocoder().geocode({ location: { lat, lng } }, (results, status) => {
          const hit = status === "OK" && results && results[0];
          resolve(hit ? hit.formatted_address.slice(0, 120) : fallback);
        });
      });
    }).catch(() => fallback);
  }

  // Sends this phone's position to the server. Without withLabel, the last place name is reused.
  function pushLocation(withLabel) {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) { reject(new Error("This device cannot share its location.")); return; }
      navigator.geolocation.getCurrentPosition((pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        myLat = lat;
        myLng = lng;
        const labelReady = withLabel ? labelFor(lat, lng) : Promise.resolve(myLabel || `${lat.toFixed(3)}, ${lng.toFixed(3)}`);
        labelReady
          .then((label) => api("/me/location", { method: "PUT", body: JSON.stringify({ lat, lng, label }) })
            .then(() => { myLabel = label; sharingNow = true; resolve(label); }))
          .catch(reject);
      }, () => reject(new Error("Allow location access to share where you are.")), { timeout: 15000, maximumAge: 60000 });
    });
  }

  function refreshMyLocation() {
    if (!sharingNow || !session()) return;
    pushLocation(false).catch(() => {});
  }

  function loadSharing() {
    if (!session()) return;
    api("/map").then((data) => {
      const mine = (data.people || []).find((p) => p.me);
      sharingNow = !!mine;
      myLabel = mine ? mine.location.label : "";
      if (mine) { myLat = mine.location.lat; myLng = mine.location.lng; }
    }).catch(() => {});
  }

  // Map tiles from OpenStreetMap around the real position, with a pin on it
  function osmMap(lat, lng) {
    const z = 15;
    const n = 2 ** z;
    const xf = ((lng + 180) / 360) * n;
    const latR = (lat * Math.PI) / 180;
    const yf = ((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * n;
    const cx = Math.floor(xf);
    const cy = Math.floor(yf);
    const tiles = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        tiles.push(el("img", { src: `https://tile.openstreetmap.org/${z}/${cx + dx}/${cy + dy}.png`, alt: "", draggable: "false" }));
      }
    }
    const pin = el("span", { class: "soc-loc-pin", "aria-hidden": "true" });
    pin.style.left = ((1 + (xf - cx)) / 3) * 100 + "%";
    pin.style.top = ((1 + (yf - cy)) / 3) * 100 + "%";
    return el("div", { class: "soc-loc-tiles" }, [...tiles, pin]);
  }

  // Finds the real position on this device. Nothing reaches friends until you share it.
  function locateMe() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) { reject(new Error("This device cannot find your location.")); return; }
      navigator.geolocation.getCurrentPosition((pos) => {
        myLat = pos.coords.latitude;
        myLng = pos.coords.longitude;
        resolve();
      }, () => reject(new Error("Allow location access to see where you are.")), { timeout: 15000, maximumAge: 60000 });
    });
  }

  // The location section: the real map, find me, share, stop, and the full map
  function locationBlock() {
    const status = el("p", { class: "soc-note" });
    const mapBox = el("div", { class: "soc-loc-map" });
    const caption = el("p", { class: "soc-loc-caption" });
    const find = el("button", { type: "button", class: "soc-btn soc-ghost", text: "Find me" });
    const share = el("button", { type: "button", class: "soc-btn", text: "Share my location" });
    const stop = el("button", { type: "button", class: "soc-btn soc-ghost", text: "Stop sharing" });
    const seeMap = el("button", { type: "button", class: "soc-btn soc-ghost", text: "Open map" });
    const drawMap = () => {
      if (myLat === null || myLng === null) {
        mapBox.replaceChildren(el("p", { class: "soc-note", text: "Tap Find me to see your real position on the map." }));
        caption.textContent = "";
        return;
      }
      mapBox.replaceChildren(osmMap(myLat, myLng));
      caption.textContent = `${myLat.toFixed(5)}, ${myLng.toFixed(5)} · © OpenStreetMap contributors`;
    };
    const paint = () => {
      share.hidden = sharingNow;
      stop.hidden = !sharingNow;
      status.textContent = sharingNow
        ? `Friends can see you at ${myLabel || "your location"}.`
        : "Your location stays private until you share it.";
      drawMap();
    };
    find.addEventListener("click", () => {
      status.textContent = "Finding you…";
      locateMe().then(paint).catch((err) => { status.textContent = err.message; });
    });
    share.addEventListener("click", () => {
      status.textContent = "Finding you…";
      pushLocation(true).then(paint).catch((err) => { status.textContent = err.message; });
    });
    stop.addEventListener("click", () => {
      api("/me/location", { method: "DELETE" })
        .then(() => { sharingNow = false; myLabel = ""; paint(); })
        .catch((err) => { status.textContent = err.message; });
    });
    seeMap.addEventListener("click", () => openMap(null));
    paint();
    return el("div", { class: "soc-loc" }, [
      el("h3", { text: "Location" }),
      mapBox,
      caption,
      status,
      el("div", { class: "soc-loc-actions" }, [find, share, stop, seeMap]),
    ]);
  }

  function personPlace(person) {
    return el("div", { class: "soc-map-row" }, [
      presenceAvatar(avatarEl(person.avatar, displayName(person), 40), person),
      el("div", { class: "soc-meta" }, [
        el("div", { class: "soc-name", text: person.me ? "You" : displayName(person) }),
        el("small", { text: `${placeLine(person)} · ${timeAgo(person.location.at)}` }),
      ]),
    ]);
  }

  // The map of everyone sharing a location with you; focusUsername centres it on one person.
  // The ⋮ menu of a chat: rename the contact, or block them.
  // Colour, layout, font size and wallpaper: only from inside a chat.
  function openChatSettings() {
    const box = el("div", { class: "soc-profile-settings" });
    openSheetWith("Chat settings", box);
    window.dispatchEvent(new CustomEvent("zynk:settings-into", { detail: box }));
  }

  function openChatOptions(user, onRename) {
    const current = () => convos.find((f) => f.username === user.username) || user;
    const body = el("div", { class: "soc-options" });
    const paint = () => {
      body.replaceChildren();
      const rename = el("button", { type: "button", class: "soc-btn soc-ghost", text: "Edit contact name" });
      rename.addEventListener("click", () => { closeScreen(); editContact(user, onRename); });
      const blocked = !!current().blocked;
      const block = el("button", { type: "button", class: "soc-btn " + (blocked ? "soc-ghost" : "soc-danger"), text: blocked ? `Unblock @${user.username}` : `Block @${user.username}` });
      const note = el("p", { class: "soc-note", text: blocked
        ? "Unblock to message each other again."
        : "Blocked people cannot message you, and you cannot message them." });
      block.addEventListener("click", async () => {
        block.disabled = true;
        try {
          await api(`/blocks/${encodeURIComponent(user.username)}`, { method: blocked ? "DELETE" : "POST" });
          await refreshInbox();
          paint();
        } catch (err) {
          note.textContent = err.message;
          block.disabled = false;
        }
      });
      const look = el("button", { type: "button", class: "soc-btn soc-ghost", text: "Chat settings" });
      look.addEventListener("click", () => { closeScreen(); openChatSettings(); });
      const search = el("button", { type: "button", class: "soc-btn soc-ghost", text: "Search in chat" });
      search.addEventListener("click", () => { closeScreen(); if (dm && dm.user.username === user.username) startChatSearch(dm.pane, dm.list); });
      const wall = el("button", { type: "button", class: "soc-btn soc-ghost", text: "Wallpaper for this chat" });
      wall.addEventListener("click", () => { closeScreen(); if (dm && dm.user.username === user.username) openChatWallpaper(user.username, dm.list); });
      const report = el("button", { type: "button", class: "soc-btn soc-danger", text: `Report @${user.username}` });
      report.addEventListener("click", () => { closeScreen(); openReport({ username: user.username, scope: "dm" }); });
      body.append(search, wall, look, rename, block, note, report);
    };
    paint();
    openScreen("Chat options", body);
  }

  // ---------- Search inside one chat: highlights matching messages and moves between them ----------
  function startChatSearch(pane, list) {
    const open = pane.querySelector(".soc-chat-search");
    if (open) { open.querySelector("input").focus(); return; }
    const input = el("input", { type: "search", placeholder: "Search in this chat", autocapitalize: "none", autocorrect: "off", "aria-label": "Search in this chat" });
    const count = el("span", { class: "soc-find-count" });
    const prev = el("button", { type: "button", class: "soc-find-btn", "aria-label": "Previous match", text: "‹" });
    const next = el("button", { type: "button", class: "soc-find-btn", "aria-label": "Next match", text: "›" });
    const close = el("button", { type: "button", class: "soc-find-btn", "aria-label": "Close search", text: "✕" });
    const bar = el("div", { class: "soc-chat-search" }, [input, count, prev, next, close]);
    list.before(bar);
    let hits = [];
    let at = -1;
    const clear = () => list.querySelectorAll(".soc-hit, .soc-hit-current").forEach((n) => n.classList.remove("soc-hit", "soc-hit-current"));
    const show = () => {
      list.querySelectorAll(".soc-hit-current").forEach((n) => n.classList.remove("soc-hit-current"));
      count.textContent = hits.length ? `${at + 1} of ${hits.length}` : (input.value.trim() ? "No matches" : "");
      if (at >= 0) { hits[at].classList.add("soc-hit-current"); hits[at].scrollIntoView({ block: "center" }); }
    };
    input.addEventListener("input", () => {
      clear();
      const q = input.value.trim().toLowerCase();
      hits = q ? Array.from(list.querySelectorAll(".msg-row")).filter((row) => {
        const t = row.querySelector(".text");
        return t && t.textContent.toLowerCase().includes(q);
      }) : [];
      hits.forEach((row) => row.classList.add("soc-hit"));
      at = hits.length - 1;
      show();
    });
    prev.addEventListener("click", () => { if (hits.length) { at = (at - 1 + hits.length) % hits.length; show(); } });
    next.addEventListener("click", () => { if (hits.length) { at = (at + 1) % hits.length; show(); } });
    close.addEventListener("click", () => { clear(); bar.remove(); });
    input.focus();
  }

  // ---------- Wallpaper for one chat: overrides the Appearance wallpaper for this chat only ----------
  function chatWallKey(key) { return "zynk.chatwall." + key; }
  function applyChatWallpaper(key, list) {
    let stored = "";
    try { stored = localStorage.getItem(chatWallKey(key)) || ""; } catch (_) { stored = ""; }
    if (!stored) { list.style.removeProperty("--chat-wallpaper-image"); return; }
    if (stored === "Plain") { list.style.setProperty("--chat-wallpaper-image", "none"); return; }
    const value = wallpaperValue(stored);
    if (value) list.style.setProperty("--chat-wallpaper-image", value);
    else list.style.removeProperty("--chat-wallpaper-image");
  }
  function openChatWallpaper(key, list) {
    const grid = el("div", { class: "soc-wall-grid" });
    const choices = [{ name: "Default", value: "" }].concat(WALLPAPERS);
    choices.forEach((item) => {
      const btn = el("button", { type: "button", class: "soc-wall-choice", "aria-label": item.name, title: item.name });
      btn.style.background = item.value || "var(--body-bg)";
      btn.append(el("span", { text: item.name }));
      btn.addEventListener("click", () => {
        try {
          if (item.name === "Default") localStorage.removeItem(chatWallKey(key));
          else localStorage.setItem(chatWallKey(key), item.name);
        } catch (_) { /* storage blocked */ }
        applyChatWallpaper(key, list);
        $("sheet").hidden = true;
      });
      grid.append(btn);
    });
    openSheetWith("Chat wallpaper", el("div", {}, [el("p", { class: "soc-note", text: "Only this chat changes. Default follows Appearance." }), grid]));
  }

  function openMap(focusUsername) {
    const wrap = el("div", { class: "soc-map-wrap" }, [el("p", { class: "soc-note", text: "Loading the map…" })]);
    openScreen("Map", wrap);
    Promise.all([api("/map"), loadMaps()]).then(([data, gmaps]) => {
      const people = (data.people || []).filter((p) => p.location);
      wrap.replaceChildren();
      if (!people.length) {
        wrap.append(el("p", { class: "soc-note", text: "Nobody is sharing a location yet. Share yours from your profile." }));
        return;
      }
      if (gmaps) {
        const mapBox = el("div", { class: "soc-map" });
        wrap.append(mapBox);
        const map = new gmaps.Map(mapBox, { center: { lat: people[0].location.lat, lng: people[0].location.lng }, zoom: 12, disableDefaultUI: true, zoomControl: true });
        const bounds = new gmaps.LatLngBounds();
        people.forEach((p) => {
          const position = { lat: p.location.lat, lng: p.location.lng };
          bounds.extend(position);
          new gmaps.Marker({ map, position, title: displayName(p) });
        });
        const focus = people.find((p) => p.username === focusUsername);
        if (focus) { map.setCenter({ lat: focus.location.lat, lng: focus.location.lng }); map.setZoom(14); }
        else if (people.length > 1) map.fitBounds(bounds);
        else { map.setCenter({ lat: people[0].location.lat, lng: people[0].location.lng }); map.setZoom(14); }
      } else {
        wrap.append(el("p", { class: "soc-note", text: "The map view is not set up yet, so here is the list." }));
      }
      wrap.append(el("div", { class: "soc-map-list" }, people.map(personPlace)));
    }).catch((err) => wrap.replaceChildren(el("p", { class: "error-text", text: err.message })));
  }

  // "@Zynk <question>" in a chat: Zynk answers in the same chat, visible to both people.
  async function askZynk(engine, error, user, content) {
    const question = content.replace(/@zynk\b/gi, "").replace(/\s+/g, " ").trim();
    const thinking = {
      id: "tmp-zynk-" + Date.now(), mine: false, kind: "bot", text: "zynk_ai is thinking…",
      at: new Date().toISOString(), read: false, reactions: [], pending: true,
    };
    engine.state.messages.push(thinking);
    engine.render();
    try {
      await api(`/dm/${encodeURIComponent(user.username)}/zynk-ai`, { method: "POST", body: JSON.stringify({ question }) });
    } catch (err) {
      error.textContent = err.message;
    } finally {
      engine.state.messages = engine.state.messages.filter((m) => m !== thinking);
      engine.refresh();
    }
  }

  // The bar above the composer that says what you are replying to.
  function attachReply(composer, engine, input) {
    const who = el("strong", { class: "soc-reply-name" });
    const what = el("span", { class: "soc-reply-text" });
    const bar = el("div", { class: "soc-reply-bar", hidden: "" }, [el("div", { class: "soc-reply-meta" }, [who, what])]);
    composer.before(bar);
    engine.state.replyChanged = (msg) => {
      bar.hidden = !msg;
      if (!msg) return;
      who.textContent = msg.mine ? "Replying to yourself" : `Replying to ${msg.sender || engine.state.peerName || "them"}`;
      what.textContent = quoteText(msg);
      input.focus();
    };
    bar.addEventListener("click", () => engine.setReplyTo(null));
  }

  // "Ada is typing…" above the composer. Tells the others when you type, and shows when they do.
  function attachTyping(input, composer, scope, ref) {
    const bar = el("p", { class: "soc-typing" });
    composer.before(bar);
    let lastSent = 0;
    input.addEventListener("input", () => {
      const now = Date.now();
      if (!input.value.trim() || now - lastSent < 2500) return;
      lastSent = now;
      api("/typing", { method: "POST", body: JSON.stringify({ scope, ref }) }).catch(() => {});
    });
    let names = [];
    // Only the animated dots show while someone types: no name, no words.
    const paint = () => {
      bar.replaceChildren();
      if (names.length) bar.append(el("span", { class: "typing-bubble", role: "status", "aria-label": "Typing" }, [el("i"), el("i"), el("i")]));
    };
    return {
      refresh() {
        api(`/typing?scope=${encodeURIComponent(scope)}&ref=${encodeURIComponent(ref)}`)
          .then((data) => { names = data.typing || []; paint(); })
          .catch(() => {});
      },
    };
  }

  // Filter chips above the chat list: All, Unread, AI, Groups. The list is filtered by CSS on the sidebar.
  function renderFilterChips() {
    const list = $("chat-list");
    if (!list || $("soc-chips")) return;
    const row = el("div", { class: "soc-chips", id: "soc-chips", role: "group", "aria-label": "Filter chats" });
    const sidebar = document.querySelector(".sidebar");
    const buttons = [["all", "All"], ["unread", "Unread"], ["ai", "AI"], ["groups", "Groups"]].map(([key, label]) => {
      const b = el("button", { type: "button", class: "soc-chip", text: label });
      b.setAttribute("aria-pressed", String(key === "all"));
      b.addEventListener("click", () => {
        if (sidebar) sidebar.dataset.filter = key;
        buttons.forEach((other) => other.setAttribute("aria-pressed", String(other === b)));
      });
      return b;
    });
    row.append(...buttons);
    list.before(row);
  }

  // Every password box on the sign-in and reset forms gets an eye: tap it to see what you are typing.
  function wirePasswordEyes() {
    const eyeOpen = svg('<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>');
    const eyeShut = svg('<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path d="M3 3l18 18"/>');
    document.querySelectorAll("#auth input[type=password], #reset-form input[type=password]").forEach((input) => {
      if (input.dataset.eye) return;
      input.dataset.eye = "1";
      const wrap = el("span", { class: "soc-pass-wrap" });
      input.before(wrap);
      wrap.append(input);
      const eye = el("button", { type: "button", class: "soc-eye", "aria-label": "Show password", title: "Show password", html: eyeOpen });
      eye.addEventListener("click", () => {
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        eye.innerHTML = show ? eyeShut : eyeOpen;
        eye.setAttribute("aria-label", show ? "Hide password" : "Show password");
        eye.title = show ? "Hide password" : "Show password";
      });
      wrap.append(eye);
    });
  }

  function init() {
    refreshRequestDot();
    wirePasswordEyes();
    applyDefaultLook();
    applyDarkClass();
    applyWallpaper(savedWallpaper());
    renderTabBar();
    renderFilterChips();
    showLockIfNeeded();
    wireCallButtons();
    renderHeaderActions();
    wireEdgeBack();
    loadMe().then(refreshMyAvatar);
    const sheetObserver = new MutationObserver(() => {
      if (!$("sheet").hidden) addWallpaperSection();
    });
    sheetObserver.observe($("sheet"), { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    // Account changes (sign in, switch, log out) show up as a new session; refresh the picture then.
    window.addEventListener("pointerup", () => { if (storyRelease) storyRelease(); });
    window.addEventListener("pointercancel", () => { if (storyRelease) storyRelease(); });
    // Storage events come from other tabs; the same tab announces switches itself.
    window.addEventListener("storage", resetForAccount);
    window.addEventListener("zynk-account-changed", resetForAccount);
    // Profile draws Settings into its own box: add the wallpaper picker there too.
    window.addEventListener("zynk:settings-into", (event) => { if (event.detail) event.detail.append(wallpaperBox()); });
    startInbox();
    pingPresence();
    setInterval(() => { if (!document.hidden) pingPresence(); }, PING_MS);
    window.addEventListener("focus", pingPresence);
    loadSharing();
    setInterval(refreshMyLocation, 120000);
    window.addEventListener("zynk-account-changed", () => { sharingNow = false; myLabel = ""; setTimeout(loadSharing, 0); });
    refreshStatuses();
    refreshGroups();
    setInterval(() => { if (!document.hidden) { refreshStatuses(); refreshGroups(); } }, 15000);
    if (notifyOn()) subscribeToPush(); else showNotifyBanner();
    window.addEventListener("zynk-notify-on", subscribeToPush);
    // A device keeps one subscription; the server reassigns it to whoever is signed in now.
    window.addEventListener("zynk-account-changed", () => setTimeout(() => { if (notifyOn()) subscribeToPush(); else showNotifyBanner(); }, 400));
    wireSearch();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
