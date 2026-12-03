/* People: profile pictures, finding users by username, friends and direct messages.
   Runs after app.js and reuses its sheet. Signed-in accounts only. */

(() => {
  const ACCOUNTS_KEY = "jarvisbot.accounts";
  const ACTIVE_KEY = "jarvisbot.active";
  const LOOK_KEY = "jarvisbot.look.v1";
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
    const response = await fetch(path, { ...options, headers: { ...headers, ...(options.headers || {}) } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(typeof data.detail === "string" ? data.detail : "That did not work. Try again.");
    }
    return data;
  }

  // ---------- Elements ----------

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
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
    ["#25d366", "🦊"], ["#00a884", "🐼"], ["#34b7f1", "🦁"], ["#7c5cff", "🐯"],
    ["#ff8a65", "🐸"], ["#f06292", "🐵"], ["#4db6ac", "🐧"], ["#9575cd", "🦉"],
    ["#ffb74d", "🐙"], ["#4fc3f7", "🐬"], ["#aed581", "🦄"], ["#ef5350", "🐢"],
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

  function renderHeaderButtons() {
    const actions = document.querySelector(".sidebar-header .header-actions");
    if (!actions || $("people-btn")) return;
    const people = el("button", { class: "icon-btn", id: "people-btn", title: "People", "aria-label": "People", text: "👥" });
    people.addEventListener("click", openPeople);
    const profileBtn = el("button", { class: "icon-btn soc-me", id: "profile-btn", title: "Your profile", "aria-label": "Your profile" });
    profileBtn.addEventListener("click", openProfile);
    actions.prepend(people, profileBtn);
    refreshMyAvatar();
  }

  function refreshMyAvatar() {
    const btn = $("profile-btn");
    if (!btn) return;
    btn.replaceChildren(avatarEl(me && me.avatar, me ? me.name : session() ? session().name : "", 30));
  }

  // ---------- Sheet helpers (the sheet is shared with app.js) ----------

  function openSheetWith(title, body) {
    $("sheet-title").textContent = title;
    $("sheet-body").replaceChildren(body);
    $("sheet").hidden = false;
  }

  function signedOutNote() {
    return el("p", { class: "soc-note", text: "Sign in to add friends and send messages." });
  }

  // ---------- Your profile ----------

  function openProfile() {
    if (!session()) {
      openSheetWith("Your profile", signedOutNote());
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
        status.textContent = "Saved. Jarvis will use this name.";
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
      fileInput,
    );
    paintPreview();
    openSheetWith("Your profile", body);
  }

  // ---------- People: search, requests and friends ----------

  async function openPeople() {
    if (!session()) {
      openSheetWith("People", signedOutNote());
      return;
    }
    const body = el("div", { class: "soc-people" });
    const searchInput = el("input", { type: "search", placeholder: "Search by username", autocapitalize: "none", autocorrect: "off", spellcheck: "false" });
    const results = el("div", { class: "soc-list" });
    const lists = el("div", { class: "soc-lists", text: "Loading…" });
    body.append(el("div", { class: "soc-search" }, searchInput), results, lists);
    openSheetWith("People", body);

    async function reload() {
      try {
        const data = await api("/friends");
        lists.replaceChildren(
          section("Requests for you", data.incoming, (user) => [
            button("Accept", async () => { await api("/friends/respond", { method: "POST", body: JSON.stringify({ username: user.username, accept: true }) }); reload(); }),
            button("Decline", async () => { await api("/friends/respond", { method: "POST", body: JSON.stringify({ username: user.username, accept: false }) }); reload(); }, true),
          ]),
          section("Friends", data.friends, (user) => [
            button("Message", () => openDm(user)),
            button("Remove", async () => { await api("/friends/remove", { method: "POST", body: JSON.stringify({ username: user.username }) }); reload(); }, true),
          ]),
          section("Sent requests", data.outgoing, () => [el("span", { class: "soc-pending", text: "Waiting" })]),
        );
      } catch (err) {
        lists.textContent = err.message;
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
    searchInput.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const q = searchInput.value.trim();
        if (q.length < 2) {
          results.replaceChildren();
          return;
        }
        try {
          const data = await api(`/users/search?q=${encodeURIComponent(q)}`);
          results.replaceChildren(
            ...(data.users.length
              ? data.users.map((user) => userRow(user, [button("Add", async () => {
                  const res = await api("/friends/request", { method: "POST", body: JSON.stringify({ username: user.username }) });
                  results.textContent = res.status === "accepted" ? `You and ${user.username} are now friends.` : `Request sent to ${user.username}.`;
                  reload();
                })]))
              : [el("p", { class: "soc-note", text: "No one found with that name." })]),
          );
        } catch (err) {
          results.textContent = err.message;
        }
      }, 300);
    });

    reload();
  }

  function userRow(user, actions) {
    return el("div", { class: "soc-row-user" }, [
      avatarEl(user.avatar, user.name || user.username, 44),
      el("div", { class: "soc-meta" }, [
        el("div", { class: "soc-name", text: user.name || user.username }),
        el("div", { class: "soc-handle", text: "@" + user.username }),
      ]),
      el("div", { class: "soc-actions" }, actions),
    ]);
  }

  // ---------- Direct messages with a friend ----------

  let dm = null; // the open conversation: {user, timer, root, list, input}

  function openDm(user) {
    closeDm();
    const root = el("div", { class: "soc-dm", role: "dialog", "aria-label": `Chat with ${user.name || user.username}` });
    const back = el("button", { class: "icon-btn", type: "button", "aria-label": "Back", text: "←" });
    const title = el("div", { class: "soc-dm-title" }, [
      el("div", { class: "soc-dm-name", text: user.name || user.username }),
      el("div", { class: "soc-dm-handle", text: "@" + user.username }),
    ]);
    const header = el("header", { class: "soc-dm-head" }, [back, avatarEl(user.avatar, user.name || user.username, 36), title]);
    const list = el("main", { class: "soc-dm-list" });
    const error = el("p", { class: "soc-dm-error" });
    const input = el("textarea", { rows: "1", placeholder: "Message" });
    const send = el("button", { class: "send-btn", type: "button", "aria-label": "Send", text: "➤" });
    const composer = el("form", { class: "soc-dm-composer" }, [input, send]);
    root.append(header, list, error, composer);
    document.body.append(root);

    dm = { user, root, list, input, error, timer: null, lastId: 0 };

    async function refresh() {
      try {
        const data = await api(`/dm/${encodeURIComponent(user.username)}`);
        const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 40;
        list.replaceChildren(...data.messages.map(bubble));
        if (atBottom || !dm.didScroll) {
          list.scrollTop = list.scrollHeight;
          dm.didScroll = true;
        }
        error.textContent = "";
      } catch (err) {
        error.textContent = err.message;
      }
    }

    function bubble(msg) {
      const time = new Date(msg.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      return el("div", { class: msg.mine ? "soc-bubble mine" : "soc-bubble theirs" }, [
        el("div", { text: msg.text }),
        el("div", { class: "soc-time", text: time }),
      ]);
    }

    async function sendNow() {
      const text = input.value.trim();
      if (!text) return;
      send.disabled = true;
      try {
        await api(`/dm/${encodeURIComponent(user.username)}`, { method: "POST", body: JSON.stringify({ text }) });
        input.value = "";
        input.style.height = "";
        await refresh();
      } catch (err) {
        error.textContent = err.message;
      } finally {
        send.disabled = false;
        input.focus();
      }
    }

    composer.addEventListener("submit", (e) => { e.preventDefault(); sendNow(); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendNow(); }
    });
    input.addEventListener("input", () => {
      input.style.height = "auto";
      input.style.height = Math.min(input.scrollHeight, 120) + "px";
    });
    back.addEventListener("click", closeDm);

    refresh();
    dm.timer = setInterval(refresh, POLL_MS);
    input.focus();
  }

  function closeDm() {
    if (!dm) return;
    clearInterval(dm.timer);
    dm.root.remove();
    dm = null;
  }

  // ---------- Looks: WhatsApp iOS and other colour presets ----------
  // Saved to the same look settings app.js uses, so they apply straight away after a reload.

  const LOOKS = {
    "WhatsApp iOS": { header: "#f0f2f5", bubbleOut: "#d9fdd3", bubbleIn: "#ffffff", accent: "#00a884", chatBg: "#efeae2" },
    "WhatsApp green": { header: "#075e54", bubbleOut: "#dcf8c6", bubbleIn: "#ffffff", accent: "#00a884", chatBg: "#efeae2" },
    "Telegram blue": { header: "#517da2", bubbleOut: "#effdde", bubbleIn: "#ffffff", accent: "#2481cc", chatBg: "#d6e2ea" },
    "Midnight": { header: "#202c33", bubbleOut: "#005c4b", bubbleIn: "#202c33", accent: "#00a884", chatBg: "#0b141a" },
    "Rose": { header: "#fce4ec", bubbleOut: "#f8bbd0", bubbleIn: "#ffffff", accent: "#d81b60", chatBg: "#fdf2f6" },
  };

  function applyLookPreset(name) {
    try {
      localStorage.setItem(LOOK_KEY, JSON.stringify(LOOKS[name]));
    } catch (_) { /* storage blocked: nothing to save */ }
    location.reload();
  }

  // Adds the presets to the Look section of Settings whenever Settings is opened.
  function addLookPresets() {
    const body = $("sheet-body");
    if (!body || $("soc-looks")) return;
    if (!/colou?r/i.test(body.textContent)) return;
    const box = el("div", { class: "soc-looks", id: "soc-looks" }, [
      el("p", { class: "soc-label", text: "Colour presets" }),
      el("div", { class: "soc-look-grid" }, Object.entries(LOOKS).map(([name, values]) => {
        const chip = el("button", { type: "button", class: "soc-look", "aria-label": name, title: name });
        chip.style.background = `linear-gradient(135deg, ${values.header} 50%, ${values.bubbleOut} 50%)`;
        chip.append(el("span", { text: name }));
        chip.addEventListener("click", () => applyLookPreset(name));
        return chip;
      })),
    ]);
    body.prepend(box);
  }

  // ---------- Start ----------

  // First visit: use the WhatsApp iOS look until the user picks another colour.
  function applyDefaultLook() {
    let saved = null;
    try { saved = localStorage.getItem(LOOK_KEY); } catch (_) { return; }
    if (saved) return;
    const values = LOOKS["WhatsApp iOS"];
    const style = document.documentElement.style;
    style.setProperty("--header", values.header);
    style.setProperty("--header-text", "#111b21");
    style.setProperty("--bubble-out", values.bubbleOut);
    style.setProperty("--bubble-in", values.bubbleIn);
    style.setProperty("--accent", values.accent);
    style.setProperty("--chat-bg", values.chatBg);
  }

  function init() {
    applyDefaultLook();
    renderHeaderButtons();
    loadMe();
    const sheetObserver = new MutationObserver(() => {
      if (!$("sheet").hidden) addLookPresets();
    });
    sheetObserver.observe($("sheet"), { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    // Account changes (sign in, switch, log out) show up as a new session; refresh the picture then.
    window.addEventListener("storage", () => { loadMe().then(refreshMyAvatar); });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
