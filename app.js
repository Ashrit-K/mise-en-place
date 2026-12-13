(function () {
  "use strict";

  const Core = window.MiseCore;
  const QR = window.MiseQR;
  const VAULT_STORAGE_KEY = "mise-vault-v1";
  const THEME_STORAGE_KEY = "mise-color-scheme";
  const SAVE_DEBOUNCE_MS = 900;

  // In-memory state (credentials & PIN never persisted in plaintext)
  const state = {
    unlocked: false,
    creds: null, // { t, o, r, b, p }
    vaultEnv: null, // encrypted envelope currently active on this device
    pendingPairEnv: null, // incoming #pair= envelope awaiting PIN confirmation
    sha: null,
    baseData: null,
    data: Core.createEmptyData(),
    dirty: false,
    saving: false,
    saveTimer: null,
    lastSyncMs: 0,
    activeTab: "meals", // "meals" | "pantry"
    mealFilter: "fridge", // "fridge" | "freezer" | "all" | "past"
    pantryQuery: "",
    pantryCategory: "all",
    pantryLowOnly: false,
    activeRecipeRef: null, // { kind: "active" | "past", id }
    toastTimer: null,
    undoHandler: null,
  };

  const $ = (id) => document.getElementById(id);

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === "class") node.className = v;
        else if (k === "text") node.textContent = v;
        else if (k === "dataset") {
          for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = String(dv);
        } else if (k.startsWith("on") && typeof v === "function") {
          node.addEventListener(k.slice(2), v);
        } else if (v === true) {
          node.setAttribute(k, "");
        } else {
          node.setAttribute(k, String(v));
        }
      }
    }
    if (children !== undefined && children !== null) {
      const list = Array.isArray(children) ? children : [children];
      for (const c of list) {
        if (c === null || c === undefined || c === false) continue;
        node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
      }
    }
    return node;
  }

  // ---------- Toast ----------

  function showToast(message, opts) {
    const o = opts || {};
    const toast = $("toast");
    const msgEl = $("toast-msg");
    const actBtn = $("toast-action");

    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }
    state.undoHandler = typeof o.onAction === "function" ? o.onAction : null;
    msgEl.textContent = message;

    if (o.actionLabel && state.undoHandler) {
      actBtn.textContent = o.actionLabel;
      actBtn.hidden = false;
    } else {
      actBtn.hidden = true;
    }
    toast.hidden = false;

    const duration = o.duration || (state.undoHandler ? 6000 : 2800);
    state.toastTimer = setTimeout(() => {
      toast.hidden = true;
      state.undoHandler = null;
    }, duration);
  }

  $("toast-action").addEventListener("click", () => {
    const fn = state.undoHandler;
    state.undoHandler = null;
    $("toast").hidden = true;
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }
    if (fn) fn();
  });

  // ---------- Clipboard ----------

  async function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (e) {
        // Fallback below
      }
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (e) {
      ok = false;
    }
    ta.remove();
    return ok;
  }

  // ---------- Safe SVG Icon Helper (zero innerHTML) ----------

  const ICON_PATHS = {
    sun: ["M12 3v2M12 19v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M3 12h2M19 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41", "circle:12,12,4"],
    moon: ["M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"],
    fridge: ["M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10z", "M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"],
    freezer: ["M12 2v20M2 12h20M4.93 4.93l14.14 14.14M19.07 4.93L4.93 19.07"],
    book: ["M4 19.5A2.5 2.5 0 0 1 6.5 17H20", "M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"],
    edit: ["M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7", "M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"],
    check: ["M20 6L9 17l-5-5"],
    restock: ["M21 12a9 9 0 1 1-2.64-6.36", "M21 3v6h-6"],
  };

  function svgIcon(name) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "ico");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    for (const def of ICON_PATHS[name] || []) {
      if (def.startsWith("circle:")) {
        const [cx, cy, r] = def.slice(7).split(",");
        const c = document.createElementNS(ns, "circle");
        c.setAttribute("cx", cx);
        c.setAttribute("cy", cy);
        c.setAttribute("r", r);
        svg.appendChild(c);
      } else {
        const p = document.createElementNS(ns, "path");
        p.setAttribute("d", def);
        svg.appendChild(p);
      }
    }
    return svg;
  }

  // ---------- Dark / Light Mode Toggle (Modern Web Guidance) ----------

  function systemScheme() {
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }

  function storedScheme() {
    try {
      const v = localStorage.getItem(THEME_STORAGE_KEY);
      return v === "light" || v === "dark" ? v : null;
    } catch (e) {
      return null;
    }
  }

  function renderedScheme() {
    return storedScheme() || systemScheme();
  }

  function syncThemeUI() {
    const stored = storedScheme();
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.content = stored || "light dark";
    const active = stored || systemScheme();
    const btn = $("theme-btn");
    btn.textContent = "";
    btn.appendChild(svgIcon(active === "dark" ? "sun" : "moon"));
    btn.appendChild(el("span", { class: "hide-xs", text: active === "dark" ? "Light" : "Dark" }));
    btn.setAttribute("aria-label", active === "dark" ? "Switch to light theme" : "Switch to dark theme");
  }

  $("theme-btn").addEventListener("click", () => {
    const target = renderedScheme() === "dark" ? "light" : "dark";
    const sys = systemScheme();
    try {
      if (target === sys) localStorage.removeItem(THEME_STORAGE_KEY);
      else localStorage.setItem(THEME_STORAGE_KEY, target);
    } catch (e) {
      const meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) meta.content = target;
    }
    syncThemeUI();
  });

  window.addEventListener("storage", (e) => {
    if (e.key === THEME_STORAGE_KEY) syncThemeUI();
  });

  if (window.matchMedia) {
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    if (typeof mq.addEventListener === "function") mq.addEventListener("change", syncThemeUI);
  }

  // ---------- Dialog Helpers & Safari Fallbacks ----------

  function installDialogFallbacks() {
    // Prevent Esc from closing blocking auth dialogs in browsers without closedby="none"
    $("pin-dialog").addEventListener("cancel", (e) => {
      if (!state.unlocked) e.preventDefault();
    });
    $("setup-dialog").addEventListener("cancel", (e) => {
      if (!state.unlocked) e.preventDefault();
    });

    // Pointer-outside light dismiss fallback for dialog[closedby="any"] (Safari)
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      const outside = (e, dlg) => {
        const r = dlg.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      for (const dlg of document.querySelectorAll('dialog[closedby="any"]')) {
        let pressedOutside = false;
        dlg.addEventListener("pointerdown", (e) => {
          pressedOutside = outside(e, dlg);
        });
        dlg.addEventListener("pointerup", (e) => {
          if (pressedOutside && outside(e, dlg)) dlg.close();
          pressedOutside = false;
        });
      }
    }
  }

  function askConfirm({ title, message, okLabel = "Confirm", danger = true }) {
    return new Promise((resolve) => {
      const dlg = $("confirm-dialog");
      $("confirm-title").textContent = title;
      $("confirm-msg").textContent = message;
      const okBtn = $("confirm-ok-btn");
      okBtn.textContent = okLabel;
      okBtn.className = danger ? "btn btn-danger" : "btn btn-primary";

      const onClose = () => {
        const val = dlg.returnValue;
        dlg.returnValue = "";
        resolve(val === "confirm");
      };
      dlg.addEventListener("close", onClose, { once: true });
      dlg.showModal();
    });
  }

  // ---------- Local Vault Storage ----------

  function loadStoredVault() {
    try {
      const raw = localStorage.getItem(VAULT_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.v === 1 && parsed.salt && parsed.iv && parsed.ct) return parsed;
    } catch (e) {}
    return null;
  }

  function saveStoredVault(env) {
    localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(env));
  }

  function clearStoredVault() {
    try {
      localStorage.removeItem(VAULT_STORAGE_KEY);
    } catch (e) {}
  }

  // ---------- GitHub Contents API Client ----------

  function ghHeaders(pat, extra) {
    return Object.assign(
      {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${pat}`,
      },
      extra || {}
    );
  }

  async function ghFetchRepoInfo(pat, owner, repo) {
    const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
      headers: ghHeaders(pat),
      cache: "no-store",
    });
    if (!res.ok) {
      if (res.status === 401) throw new Error("Token was rejected by GitHub (401). Check your PAT.");
      if (res.status === 403) throw new Error("Token lacks access to this repository (403).");
      if (res.status === 404) throw new Error(`Repository ${owner}/${repo} not found or token lacks Contents access.`);
      throw new Error(`GitHub returned ${res.status}.`);
    }
    return res.json();
  }

  async function ghGetPantry(creds) {
    const url = `https://api.github.com/repos/${encodeURIComponent(creds.o)}/${encodeURIComponent(creds.r)}/contents/${encodeURIComponent(creds.p)}?ref=${encodeURIComponent(creds.b)}&t=${Date.now()}`;
    const res = await fetch(url, {
      headers: ghHeaders(creds.t),
      cache: "no-store",
    });
    if (res.status === 404) return { missing: true, sha: null, data: Core.createEmptyData() };
    if (!res.ok) {
      if (res.status === 401) throw new Error("GitHub token expired or invalid (401). Update token via Link Device.");
      if (res.status === 403) throw new Error("GitHub token lacks permission (403).");
      throw new Error(`Failed to load pantry (${res.status}).`);
    }
    const json = await res.json();
    const decoded = Core.base64ToUtf8(json.content || "");
    const parsed = JSON.parse(decoded);
    return {
      missing: false,
      sha: json.sha,
      data: Core.normalizeData(parsed),
    };
  }

  async function ghPutPantry(creds, data, sha, message) {
    const url = `https://api.github.com/repos/${encodeURIComponent(creds.o)}/${encodeURIComponent(creds.r)}/contents/${encodeURIComponent(creds.p)}`;
    const body = {
      message: message || "Update kitchen inventory",
      content: Core.utf8ToBase64(JSON.stringify(data, null, 2) + "\n"),
      branch: creds.b,
    };
    if (sha) body.sha = sha;

    const res = await fetch(url, {
      method: "PUT",
      headers: ghHeaders(creds.t, { "Content-Type": "application/json" }),
      body: JSON.stringify(body),
      cache: "no-store",
    });
    if (res.status === 409) {
      const err = new Error("Conflict");
      err.status = 409;
      throw err;
    }
    if (!res.ok) {
      if (res.status === 401) throw new Error("GitHub token expired or invalid (401).");
      if (res.status === 403) throw new Error("GitHub token lacks Contents: Read & Write permission (403).");
      throw new Error(`Save failed (${res.status}).`);
    }
    const json = await res.json();
    return json.content && json.content.sha ? json.content.sha : sha;
  }

  // ---------- Sync Queue & Status ----------

  function setSyncPill(mode, label) {
    const pill = $("sync-btn");
    pill.dataset.state = mode;
    const lbl = $("sync-label");
    if (lbl) lbl.textContent = label;
    else pill.textContent = label;
  }

  function updateFooterStamp() {
    const elFooter = $("footer-updated");
    if (!state.data || !state.data.updatedAt) {
      elFooter.textContent = "Not synced yet";
      return;
    }
    const d = new Date(state.data.updatedAt);
    const fmt = Number.isNaN(d.getTime())
      ? state.data.updatedAt
      : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    elFooter.textContent = `Updated ${fmt}`;
  }

  async function refreshFromGitHub(silent) {
    if (!state.creds || state.saving) return;
    setSyncPill("saving", "Refreshing…");
    try {
      const res = await ghGetPantry(state.creds);
      state.sha = res.sha;
      state.data = res.data;
      state.baseData = JSON.parse(JSON.stringify(res.data));
      state.dirty = false;
      state.lastSyncMs = Date.now();
      setSyncPill("synced", "Sync");
      renderAll();
      if (!silent) showToast("Refreshed from GitHub");
    } catch (err) {
      setSyncPill("error", "Retry");
      showToast(err.message || "Refresh failed");
    }
  }

  function commitChange(nextData, opts) {
    const o = opts || {};
    state.data = nextData;
    state.dirty = true;
    renderAll();
    setSyncPill("saving", "Saving…");

    if (state.saveTimer) clearTimeout(state.saveTimer);
    const delay = o.immediate ? 50 : SAVE_DEBOUNCE_MS;
    state.saveTimer = setTimeout(() => {
      state.saveTimer = null;
      flushSave();
    }, delay);
  }

  async function flushSave() {
    if (!state.creds || !state.dirty || state.saving) return;
    state.saving = true;
    setSyncPill("saving", "Saving…");

    const snapshotToSave = JSON.parse(JSON.stringify(state.data));
    try {
      let newSha;
      try {
        newSha = await ghPutPantry(state.creds, snapshotToSave, state.sha, "Update Mise en Place inventory");
      } catch (err) {
        if (err && err.status === 409) {
          // Concurrent edit detected — re-fetch remote, merge cleanly, retry once
          const remote = await ghGetPantry(state.creds);
          const merged = Core.mergeData(state.baseData || remote.data, state.data, remote.data);
          state.data = merged;
          state.sha = remote.sha;
          renderAll();
          newSha = await ghPutPantry(state.creds, merged, remote.sha, "Merge concurrent Mise en Place updates");
          state.baseData = JSON.parse(JSON.stringify(merged));
          state.sha = newSha;
          state.dirty = false;
          state.lastSyncMs = Date.now();
          setSyncPill("synced", "Sync");
          showToast("Merged update from another device");
          return;
        }
        throw err;
      }

      state.sha = newSha;
      state.baseData = snapshotToSave;
      state.lastSyncMs = Date.now();
      // If user edited again while PUT was in flight, schedule another save
      const changedDuringFlight = JSON.stringify(state.data) !== JSON.stringify(snapshotToSave);
      state.dirty = changedDuringFlight;
      if (changedDuringFlight) {
        setSyncPill("saving", "Saving…");
      } else {
        setSyncPill("synced", "Sync");
      }
      updateFooterStamp();
    } catch (err) {
      setSyncPill("error", "Retry");
      showToast(err.message || "Could not save changes — tap Retry");
    } finally {
      state.saving = false;
      if (state.dirty && !state.saveTimer && $("sync-btn").dataset.state !== "error") {
        state.saveTimer = setTimeout(() => {
          state.saveTimer = null;
          flushSave();
        }, SAVE_DEBOUNCE_MS);
      }
    }
  }

  $("sync-btn").addEventListener("click", () => {
    if (state.dirty) flushSave();
    else refreshFromGitHub(false);
  });

  window.addEventListener("beforeunload", (e) => {
    if (state.dirty || state.saving) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.unlocked && !state.dirty && !state.saving) {
      if (Date.now() - state.lastSyncMs > 60000) {
        refreshFromGitHub(true);
      }
    }
  });

  // ---------- Auth Flows: PIN Unlock, Pairing, First-Time Setup ----------

  async function enterAppWithCreds(creds, vaultEnv) {
    state.creds = creds;
    state.vaultEnv = vaultEnv;
    const remote = await ghGetPantry(creds);
    if (remote.missing) {
      const empty = Core.createEmptyData();
      const sha = await ghPutPantry(creds, empty, null, "Initialize pantry.json");
      state.data = empty;
      state.baseData = JSON.parse(JSON.stringify(empty));
      state.sha = sha;
    } else {
      state.data = remote.data;
      state.baseData = JSON.parse(JSON.stringify(remote.data));
      state.sha = remote.sha;
    }
    state.dirty = false;
    state.unlocked = true;
    state.lastSyncMs = Date.now();

    if ($("pin-dialog").open) $("pin-dialog").close();
    if ($("setup-dialog").open) $("setup-dialog").close();
    document.body.classList.remove("locked");
    setSyncPill("synced", "Sync");
    renderAll();
  }

  function openPinDialog(isPairing) {
    const dlg = $("pin-dialog");
    const input = $("pin-input");
    const err = $("pin-error");
    const btn = $("pin-submit");

    $("pin-title").textContent = isPairing ? "Pair This Device" : "Mise en Place";
    $("pin-sub").textContent = isPairing
      ? "Enter your shared PIN to link this device."
      : "Enter your PIN to unlock the kitchen.";
    $("pin-reset-btn").hidden = Boolean(isPairing);

    input.value = "";
    input.type = "password";
    input.removeAttribute("aria-invalid");
    $("pin-toggle").textContent = "Show";
    $("pin-toggle").setAttribute("aria-pressed", "false");
    err.textContent = "";
    btn.disabled = false;
    btn.textContent = isPairing ? "Pair & Unlock" : "Unlock";

    if (!dlg.open) dlg.showModal();
    input.focus();
  }

  function openSetupDialog(allowCancel) {
    const dlg = $("setup-dialog");
    const err = $("setup-error");
    $("setup-title").textContent = allowCancel ? "Update Token or PIN" : "Set Up Mise en Place";
    $("setup-cancel").hidden = !allowCancel;
    $("setup-repo").value = state.creds ? `${state.creds.o}/${state.creds.r}` : "Ashrit-K/mise-en-place-data";
    $("setup-pat").value = state.creds ? state.creds.t : "";
    $("setup-pat").type = "password";
    $("setup-pat-toggle").textContent = "Show";
    $("setup-pat-toggle").setAttribute("aria-pressed", "false");
    $("setup-pin").value = "";
    $("setup-pin2").value = "";
    err.textContent = "";
    $("setup-submit").disabled = false;
    $("setup-submit").textContent = "Verify & Save";
    if (!dlg.open) dlg.showModal();
  }

  // PIN show/hide
  $("pin-toggle").addEventListener("click", () => {
    const inp = $("pin-input");
    const show = inp.type === "password";
    inp.type = show ? "text" : "password";
    $("pin-toggle").textContent = show ? "Hide" : "Show";
    $("pin-toggle").setAttribute("aria-pressed", show ? "true" : "false");
    inp.focus();
  });

  $("pin-input").addEventListener("input", () => {
    $("pin-input").removeAttribute("aria-invalid");
    $("pin-error").textContent = "";
  });

  $("pin-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = $("pin-input");
    const err = $("pin-error");
    const btn = $("pin-submit");
    const pin = input.value;
    if (!pin) {
      input.setAttribute("aria-invalid", "true");
      err.textContent = "Enter your PIN.";
      input.focus();
      return;
    }

    const targetEnv = state.pendingPairEnv || state.vaultEnv;
    if (!targetEnv) {
      err.textContent = "No device setup found.";
      return;
    }

    btn.disabled = true;
    btn.textContent = "Unlocking…";
    err.textContent = "";

    try {
      const creds = await Core.decryptVault(targetEnv, pin);
      if (!creds || !creds.t || !creds.o || !creds.r) {
        throw new Error("Decrypted vault is malformed.");
      }
      creds.b = creds.b || "main";
      creds.p = creds.p || "pantry.json";

      // If this was a #pair= flow, save the verified encrypted envelope now
      if (state.pendingPairEnv) {
        saveStoredVault(state.pendingPairEnv);
        state.vaultEnv = state.pendingPairEnv;
        state.pendingPairEnv = null;
      }

      btn.textContent = "Loading kitchen…";
      await enterAppWithCreds(creds, state.vaultEnv);
      input.value = "";
    } catch (ex) {
      const isCryptoFail = ex && (ex.name === "OperationError" || /decrypt/i.test(ex.message || ""));
      input.setAttribute("aria-invalid", "true");
      err.textContent = isCryptoFail ? "Incorrect PIN." : (ex.message || "Incorrect PIN.");
      btn.disabled = false;
      btn.textContent = state.pendingPairEnv ? "Pair & Unlock" : "Unlock";
      input.select();
      input.focus();
    }
  });

  $("pin-reset-btn").addEventListener("click", async () => {
    const ok = await askConfirm({
      title: "Reset device setup?",
      message: "This clears the saved encrypted token from this browser so you can enter a new GitHub token or PIN. Your data on GitHub is untouched.",
      okLabel: "Reset Setup",
      danger: true,
    });
    if (!ok) return;
    clearStoredVault();
    state.vaultEnv = null;
    state.pendingPairEnv = null;
    if ($("pin-dialog").open) $("pin-dialog").close();
    openSetupDialog(false);
  });

  // Setup form handlers
  $("setup-pat-toggle").addEventListener("click", () => {
    const inp = $("setup-pat");
    const show = inp.type === "password";
    inp.type = show ? "text" : "password";
    $("setup-pat-toggle").textContent = show ? "Hide" : "Show";
    $("setup-pat-toggle").setAttribute("aria-pressed", show ? "true" : "false");
    inp.focus();
  });

  $("setup-cancel").addEventListener("click", () => {
    $("setup-dialog").close();
  });

  $("setup-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("setup-error");
    const btn = $("setup-submit");
    err.textContent = "";

    const repoRaw = $("setup-repo").value.trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/, "");
    const parts = repoRaw.split("/").filter(Boolean);
    const pat = $("setup-pat").value.trim();
    const pin = $("setup-pin").value;
    const pin2 = $("setup-pin2").value;

    if (parts.length !== 2) {
      err.textContent = "Enter repository as owner/repo (e.g. Ashrit-K/mise-en-place-data).";
      $("setup-repo").focus();
      return;
    }
    if (!pat || pat.length < 15) {
      err.textContent = "Paste your GitHub fine-grained personal access token.";
      $("setup-pat").focus();
      return;
    }
    if (!pin || pin.length < 4) {
      err.textContent = "Choose a PIN with at least 4 characters.";
      $("setup-pin").focus();
      return;
    }
    if (pin !== pin2) {
      err.textContent = "PINs do not match.";
      $("setup-pin2").focus();
      return;
    }

    const [owner, repo] = parts;
    btn.disabled = true;
    btn.textContent = "Verifying GitHub…";

    try {
      const repoInfo = await ghFetchRepoInfo(pat, owner, repo);
      const branch = repoInfo.default_branch || "main";
      const creds = { t: pat, o: owner, r: repo, b: branch, p: "pantry.json" };

      btn.textContent = "Encrypting vault…";
      const env = await Core.encryptVault(creds, pin);
      saveStoredVault(env);

      btn.textContent = "Loading kitchen…";
      await enterAppWithCreds(creds, env);
      $("setup-pat").value = "";
      $("setup-pin").value = "";
      $("setup-pin2").value = "";
      showToast("Connected & encrypted on this device");
    } catch (ex) {
      err.textContent = ex.message || "Could not verify repository access.";
      btn.disabled = false;
      btn.textContent = "Verify & Save";
    }
  });

  $("lock-btn").addEventListener("click", () => {
    state.creds = null;
    state.unlocked = false;
    window.location.reload();
  });

  // ---------- Device Pairing Modal ----------

  function buildPairingUrl() {
    if (!state.vaultEnv) return "";
    const packed = Core.packPairingEnvelope(state.vaultEnv);
    return `${window.location.origin}${window.location.pathname}#pair=${packed}`;
  }

  function renderSvgInto(container, svgMarkup) {
    container.textContent = "";
    const parser = new DOMParser();
    const doc = parser.parseFromString(svgMarkup, "image/svg+xml");
    const svg = doc.documentElement;
    if (svg && svg.nodeName.toLowerCase() === "svg") {
      container.appendChild(document.importNode(svg, true));
    }
  }

  $("pair-btn").addEventListener("click", () => {
    if (!state.vaultEnv) return;
    const url = buildPairingUrl();
    const qr = QR.toSvg(url, { ecc: "L", quiet: 4 });
    renderSvgInto($("qr-plate"), qr.svg);
    $("pair-repo-label").textContent = state.creds
      ? `Connected to ${state.creds.o}/${state.creds.r} (${state.creds.b})`
      : "";
    $("pair-dialog").showModal();
  });

  $("pair-close-x").addEventListener("click", () => $("pair-dialog").close());
  $("pair-done-btn").addEventListener("click", () => $("pair-dialog").close());

  $("copy-pair-link-btn").addEventListener("click", async () => {
    const ok = await copyText(buildPairingUrl());
    showToast(ok ? "Copied pairing link" : "Could not copy link");
  });

  $("reconfigure-btn").addEventListener("click", () => {
    $("pair-dialog").close();
    openSetupDialog(true);
  });

  $("clear-device-btn").addEventListener("click", async () => {
    const ok = await askConfirm({
      title: "Forget this device?",
      message: "Removes the encrypted token from this browser. Your GitHub data stays safe, and you can re-pair anytime.",
      okLabel: "Forget Device",
      danger: true,
    });
    if (!ok) return;
    clearStoredVault();
    window.location.reload();
  });

  // ---------- Copy for AI ----------

  $("copy-ai-btn").addEventListener("click", async () => {
    const text = Core.formatForAI(state.data, Core.todayIsoDate());
    const ok = await copyText(text);
    showToast(ok ? "Copied kitchen inventory for AI" : "Could not access clipboard");
  });

  // ---------- Workspace Tabs & Summary Counts ----------

  function selectTab(tab) {
    state.activeTab = tab;
    const isMeals = tab === "meals";
    $("tab-meals").setAttribute("aria-selected", isMeals ? "true" : "false");
    $("tab-pantry").setAttribute("aria-selected", isMeals ? "false" : "true");
    $("panel-meals").hidden = !isMeals;
    $("panel-pantry").hidden = isMeals;
  }

  $("tab-meals").addEventListener("click", () => selectTab("meals"));
  $("tab-pantry").addEventListener("click", () => selectTab("pantry"));

  function renderSummary() {
    const meals = state.data.meals || [];
    const past = state.data.pastMeals || [];
    const pantry = state.data.pantry || [];

    const fridgeCount = meals.filter((m) => m.storage === "fridge").length;
    const freezerCount = meals.filter((m) => m.storage === "freezer").length;
    const inStockCount = pantry.filter((p) => p.status === "in_stock").length;
    const lowOutCount = pantry.filter((p) => p.status === "low" || p.status === "out").length;
    const produceCount = pantry.filter((p) => p.category === "Fresh Produce" && p.status !== "out").length;

    $("ws-fridge").textContent = String(fridgeCount);
    $("ws-freezer").textContent = String(freezerCount);
    $("ws-past").textContent = String(past.length);

    $("ws-instock").textContent = String(inStockCount);
    $("ws-low").textContent = String(lowOutCount);
    $("ws-produce").textContent = String(produceCount);

    $("cnt-fridge").textContent = String(fridgeCount);
    $("cnt-freezer").textContent = String(freezerCount);
    $("cnt-all").textContent = String(meals.length);
    $("cnt-past").textContent = String(past.length);

    updateFooterStamp();
  }

  // ---------- Render Meals ----------

  for (const chip of document.querySelectorAll("[data-meal-filter]")) {
    chip.addEventListener("click", () => {
      state.mealFilter = chip.dataset.mealFilter;
      renderMeals();
    });
  }

  function formatCompactDec(n) {
    const r = Math.round(n * 10) / 10;
    return Number.isInteger(r) ? String(r) : r.toFixed(1);
  }

  function buildMacroBlock(rawMacros) {
    const m = Core.normalizeMacros(rawMacros);
    const cells = [];
    if (m.kcal !== null) cells.push({ val: String(m.kcal), label: "kcal", cls: "" });
    if (m.protein !== null) cells.push({ val: `${formatCompactDec(m.protein)}g`, label: "Protein", cls: "is-p" });
    if (m.carbs !== null) cells.push({ val: `${formatCompactDec(m.carbs)}g`, label: "Carbs", cls: "is-c" });
    if (m.fat !== null) cells.push({ val: `${formatCompactDec(m.fat)}g`, label: "Fat", cls: "is-f" });
    if (m.sodium !== null) cells.push({ val: `${m.sodium}mg`, label: "Sodium", cls: "is-na" });

    if (!cells.length) {
      return el("div", { class: "macro-bar empty", text: "No macros logged" });
    }

    const pCal = (m.protein || 0) * 4;
    const cCal = (m.carbs || 0) * 4;
    const fCal = (m.fat || 0) * 9;
    const totalCal = pCal + cCal + fCal;

    let ratioBar = null;
    if (totalCal > 0) {
      ratioBar = el("div", { class: "macro-ratio", "aria-hidden": "true" }, [
        pCal > 0 ? el("span", { class: "macro-ratio-seg p", style: `flex:${pCal}` }) : null,
        cCal > 0 ? el("span", { class: "macro-ratio-seg c", style: `flex:${cCal}` }) : null,
        fCal > 0 ? el("span", { class: "macro-ratio-seg f", style: `flex:${fCal}` }) : null,
      ]);
    }

    return el("div", { class: "macro-block" }, [
      el(
        "div",
        { class: "macro-cells" },
        cells.map((c) =>
          el("div", { class: c.cls ? `macro-cell ${c.cls}` : "macro-cell" }, [
            el("strong", { text: c.val }),
            el("span", { text: c.label }),
          ])
        )
      ),
      ratioBar,
    ]);
  }

  function renderMeals() {
    for (const chip of document.querySelectorAll("[data-meal-filter]")) {
      chip.setAttribute("aria-pressed", chip.dataset.mealFilter === state.mealFilter ? "true" : "false");
    }

    const host = $("meals-list");
    host.textContent = "";
    host.className = "meals-grid";
    const today = Core.todayIsoDate();

    if (state.mealFilter === "past") {
      const list = (state.data.pastMeals || [])
        .slice()
        .sort((a, b) => (b.lastPrepped || "").localeCompare(a.lastPrepped || ""));

      if (!list.length) {
        host.appendChild(
          el("div", { class: "empty-state", style: "grid-column: 1 / -1" }, [
            el("h2", { text: "No past preps yet" }),
            el("p", {
              text: "When you finish a prepped meal (portions reach 0), it is saved here with its macros and recipe instructions for 1-tap restocking next time.",
            }),
          ])
        );
        return;
      }

      for (const pm of list) {
        const card = el("article", { class: "meal-card", dataset: { storage: pm.defaultStorage } }, [
          el("div", { class: "meal-head" }, [
            el("h3", { class: "meal-title", text: pm.name }),
            el("div", { class: "badges" }, [
              el("span", { class: `badge ${pm.defaultStorage}` }, [
                svgIcon(pm.defaultStorage === "freezer" ? "freezer" : "fridge"),
                pm.defaultStorage === "freezer" ? "Freezer" : "Fridge",
              ]),
              el("span", { class: "badge", text: `Last ${pm.lastPrepped}` }),
            ]),
          ]),
          buildMacroBlock(pm.macros),
          pm.notes ? el("p", { class: "meal-note", text: pm.notes }) : null,
          el("div", { class: "meal-actions" }, [
            el(
              "button",
              {
                class: "btn btn-compact btn-primary",
                type: "button",
                onclick: () => openMealDialog("restock", pm),
              },
              [svgIcon("restock"), `Restock (${pm.defaultPortions})`]
            ),
            pm.recipe
              ? el(
                  "button",
                  {
                    class: "btn btn-compact",
                    type: "button",
                    onclick: () => openRecipeDialog("past", pm),
                  },
                  [svgIcon("book"), "Recipe"]
                )
              : null,
            el(
              "button",
              {
                class: "btn btn-compact btn-ghost",
                type: "button",
                onclick: () => openMealDialog("edit-past", pm),
              },
              [svgIcon("edit"), "Edit"]
            ),
            el("button", {
              class: "btn btn-compact btn-ghost",
              type: "button",
              text: "Delete",
              onclick: () => handleDeletePastMeal(pm),
            }),
          ]),
        ]);
        host.appendChild(card);
      }
      return;
    }

    const active = (state.data.meals || [])
      .filter((m) => state.mealFilter === "all" || m.storage === state.mealFilter)
      .sort((a, b) => Core.mealFreshness(a, today).daysLeft - Core.mealFreshness(b, today).daysLeft);

    if (!active.length) {
      const label =
        state.mealFilter === "fridge"
          ? "fridge"
          : state.mealFilter === "freezer"
          ? "freezer"
          : "fridge or freezer";
      host.appendChild(
        el("div", { class: "empty-state", style: "grid-column: 1 / -1" }, [
          el("h2", { text: `Nothing logged in the ${label}` }),
          el("p", {
            text: "Add a prepped batch with portion counts, per-portion macros, sodium, and optional recipe instructions.",
          }),
          el("div", { class: "empty-actions" }, [
            el("button", {
              class: "btn btn-primary",
              type: "button",
              text: "+ Add Prepped Meal",
              onclick: () => openMealDialog("add", null, state.mealFilter === "freezer" ? "freezer" : "fridge"),
            }),
          ]),
        ])
      );
      return;
    }

    host.className = state.mealFilter === "all" && active.length ? "meals-groups" : "meals-grid";

    const buildActiveCard = (meal) => {
      const fresh = Core.mealFreshness(meal, today);
      const freshClass = fresh.level === "fresh" ? "badge" : `badge ${fresh.level}`;

      return el(
        "article",
        { class: "meal-card", dataset: { storage: meal.storage, level: fresh.level } },
        [
          el("div", { class: "meal-head" }, [
            el("h3", { class: "meal-title", text: meal.name }),
            el("div", { class: "badges" }, [
              el("span", { class: `badge ${meal.storage}` }, [
                svgIcon(meal.storage === "freezer" ? "freezer" : "fridge"),
                meal.storage === "freezer" ? "Freezer" : "Fridge",
              ]),
              el("span", {
                class: freshClass,
                text: fresh.label,
                title: fresh.bestBefore ? `Prepped ${meal.prepDate} · Best by ${fresh.bestBefore}` : `Prepped ${meal.prepDate}`,
              }),
            ]),
          ]),
          el("div", { class: "stepper-row" }, [
            el("button", {
              class: "stepper-btn minus",
              type: "button",
              "aria-label": `Consume one portion of ${meal.name}`,
              text: "−",
              onclick: () => handleStepPortions(meal, -1),
            }),
            el("div", { class: "stepper-count" }, [
              el("strong", { text: String(meal.portionsLeft) }),
              el("span", { text: meal.portionsLeft === 1 ? "portion left" : "portions left" }),
            ]),
            el("button", {
              class: "stepper-btn plus",
              type: "button",
              "aria-label": `Add one portion of ${meal.name}`,
              text: "+",
              onclick: () => handleStepPortions(meal, 1),
            }),
          ]),
          buildMacroBlock(meal.macros),
          meal.notes ? el("p", { class: "meal-note", text: meal.notes }) : null,
          el("div", { class: "meal-actions" }, [
            meal.recipe
              ? el(
                  "button",
                  {
                    class: "btn btn-compact",
                    type: "button",
                    onclick: () => openRecipeDialog("active", meal),
                  },
                  [svgIcon("book"), "Recipe"]
                )
              : null,
            el(
              "button",
              {
                class: "btn btn-compact btn-ghost",
                type: "button",
                onclick: () => openMealDialog("edit-active", meal),
              },
              [svgIcon("edit"), "Edit"]
            ),
            el(
              "button",
              {
                class: "btn btn-compact btn-ghost",
                type: "button",
                onclick: () => handleFinishMeal(meal),
              },
              [svgIcon("check"), "Finish"]
            ),
          ]),
        ]
      );
    };

    if (state.mealFilter === "all") {
      const fridgeItems = active.filter((m) => m.storage === "fridge");
      const freezerItems = active.filter((m) => m.storage === "freezer");
      for (const [label, iconName, items] of [
        ["Fridge", "fridge", fridgeItems],
        ["Freezer", "freezer", freezerItems],
      ]) {
        if (!items.length) continue;
        const grid = el("div", { class: "meals-grid" }, items.map(buildActiveCard));
        host.appendChild(
          el("div", { class: "meals-subgroup" }, [
            el("div", { class: "meals-subhead" }, [
              svgIcon(iconName),
              el("h3", { text: label }),
              el("span", { class: "pantry-group-count", text: String(items.length) }),
            ]),
            grid,
          ])
        );
      }
      return;
    }

    for (const meal of active) {
      host.appendChild(buildActiveCard(meal));
    }
  }

  async function handleStepPortions(meal, delta) {
    const nextQty = Math.max(0, meal.portionsLeft + delta);
    let ok;
    if (delta < 0 && nextQty === 0) {
      ok = await askConfirm({
        title: "Finish last portion?",
        message: `Use the last portion of "${meal.name}"? It will move to Past Preps with its macros and recipe saved.`,
        okLabel: "Finish Meal",
        danger: false,
      });
    } else if (delta < 0) {
      ok = await askConfirm({
        title: "Update quantity?",
        message: `Reduce "${meal.name}" from ${meal.portionsLeft} to ${nextQty} ${nextQty === 1 ? "portion" : "portions"} left?`,
        okLabel: "Use 1 Portion",
        danger: false,
      });
    } else {
      ok = await askConfirm({
        title: "Update quantity?",
        message: `Increase "${meal.name}" from ${meal.portionsLeft} to ${nextQty} portions left?`,
        okLabel: "Add 1 Portion",
        danger: false,
      });
    }
    if (!ok) return;

    const prevSnapshot = JSON.parse(JSON.stringify(state.data));
    const res = Core.stepMealPortions(state.data, meal.id, delta);
    commitChange(res.data);
    if (res.archivedMeal) {
      showToast(`Finished "${meal.name}" — saved to Past Preps`, {
        actionLabel: "Undo",
        onAction: () => {
          commitChange(prevSnapshot);
          showToast(`Restored "${meal.name}"`);
        },
      });
    }
  }

  async function handleFinishMeal(meal) {
    const ok = await askConfirm({
      title: `Finish "${meal.name}"?`,
      message: `Mark all ${meal.portionsLeft} remaining ${meal.portionsLeft === 1 ? "portion" : "portions"} finished and move to Past Preps?`,
      okLabel: "Move to Past Preps",
      danger: false,
    });
    if (!ok) return;
    const prevSnapshot = JSON.parse(JSON.stringify(state.data));
    const res = Core.finishMeal(state.data, meal.id);
    commitChange(res.data);
    if (res.archivedMeal) {
      showToast(`Moved "${meal.name}" to Past Preps`, {
        actionLabel: "Undo",
        onAction: () => {
          commitChange(prevSnapshot);
          showToast(`Restored "${meal.name}"`);
        },
      });
    }
  }

  async function handleDeletePastMeal(pm) {
    const ok = await askConfirm({
      title: `Delete "${pm.name}"?`,
      message: "This removes the saved template and its recipe from Past Preps.",
      okLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    commitChange(Core.deletePastMeal(state.data, pm.id));
    showToast(`Deleted "${pm.name}"`);
  }

  // ---------- Meal Add / Edit / Restock Dialog ----------

  function readMealFormRawMacros() {
    return {
      kcal: $("meal-kcal").value.trim(),
      protein: $("meal-protein").value.trim(),
      carbs: $("meal-carbs").value.trim(),
      fat: $("meal-fat").value.trim(),
      sodium: $("meal-sodium").value.trim(),
    };
  }

  function getSelectedRadio(formEl, name) {
    const checked = formEl.querySelector(`input[name="${name}"]:checked`);
    return checked ? checked.value : "";
  }

  function setSelectedRadio(formEl, name, value) {
    const radio = formEl.querySelector(`input[name="${name}"][value="${value}"]`);
    if (radio) radio.checked = true;
  }

  function computeEffectiveMealMacros() {
    const mode = getSelectedRadio($("meal-form"), "macroMode");
    const raw = readMealFormRawMacros();
    if (mode === "batch") {
      const modeKind = $("meal-mode").value;
      const count =
        modeKind === "edit-active"
          ? Number($("meal-portions-total").value) || Number($("meal-portions-left").value) || 1
          : Number($("meal-portions-left").value) || 1;
      return Core.divideBatchMacros(raw, count);
    }
    return Core.normalizeMacros(raw);
  }

  function updateMealMacroPreview() {
    const mode = getSelectedRadio($("meal-form"), "macroMode");
    const raw = readMealFormRawMacros();
    const effective = computeEffectiveMealMacros();
    const bar = Core.formatMacroBar(effective);
    const previewEl = $("meal-macro-preview-text");
    const calcBtn = $("meal-calc-kcal");

    if (bar) {
      const prefix = mode === "batch" ? "Per portion (divided): " : "Per portion: ";
      previewEl.textContent = prefix + bar;
    } else {
      previewEl.textContent = "Per portion: enter macros above (all optional)";
    }

    const estKcal = Core.calcKcalFromMacros(raw);
    if (raw.kcal === "" && estKcal !== null) {
      calcBtn.textContent = `Fill est. ${estKcal} kcal`;
      calcBtn.dataset.est = String(estKcal);
      calcBtn.hidden = false;
    } else {
      calcBtn.hidden = true;
    }
  }

  for (const id of ["meal-kcal", "meal-protein", "meal-carbs", "meal-fat", "meal-sodium", "meal-portions-left", "meal-portions-total"]) {
    $(id).addEventListener("input", updateMealMacroPreview);
  }
  for (const r of $("meal-form").querySelectorAll('input[name="macroMode"]')) {
    r.addEventListener("change", updateMealMacroPreview);
  }
  $("meal-calc-kcal").addEventListener("click", () => {
    const est = $("meal-calc-kcal").dataset.est;
    if (est) {
      $("meal-kcal").value = est;
      updateMealMacroPreview();
    }
  });

  function openMealDialog(mode, item, defaultStorage) {
    const form = $("meal-form");
    const dlg = $("meal-dialog");
    $("meal-error").textContent = "";
    $("meal-mode").value = mode;
    $("meal-id").value = item ? item.id : "";
    $("meal-template-id").value = mode === "restock" && item ? item.id : (item && item.templateId) || "";

    setSelectedRadio(form, "macroMode", "portion");

    const showTotal = mode === "edit-active";
    $("meal-portions-total-wrap").hidden = !showTotal;
    $("meal-best-before-wrap").hidden = mode === "edit-past";
    $("meal-delete-btn").hidden = mode === "add" || mode === "restock";

    if (mode === "add") {
      $("meal-dialog-title").textContent = "Add Prepped Meal";
      $("meal-submit-btn").textContent = "Save Meal";
      $("meal-portions-left-label").textContent = "Portions";
      $("meal-date-label").textContent = "Prep Date";
      $("meal-name").value = "";
      setSelectedRadio(form, "storage", defaultStorage || "fridge");
      $("meal-portions-left").value = "4";
      $("meal-portions-total").value = "4";
      $("meal-date").value = Core.todayIsoDate();
      $("meal-best-before").value = "";
      $("meal-kcal").value = "";
      $("meal-protein").value = "";
      $("meal-carbs").value = "";
      $("meal-fat").value = "";
      $("meal-sodium").value = "";
      $("meal-notes").value = "";
      $("meal-recipe").value = "";
    } else if (mode === "edit-active") {
      $("meal-dialog-title").textContent = "Edit Prepped Meal";
      $("meal-submit-btn").textContent = "Save Changes";
      $("meal-portions-left-label").textContent = "Portions Left";
      $("meal-date-label").textContent = "Prep Date";
      $("meal-name").value = item.name;
      setSelectedRadio(form, "storage", item.storage);
      $("meal-portions-left").value = String(item.portionsLeft);
      $("meal-portions-total").value = String(item.portionsTotal);
      $("meal-date").value = item.prepDate;
      $("meal-best-before").value = item.bestBefore || "";
      $("meal-kcal").value = item.macros.kcal !== null ? String(item.macros.kcal) : "";
      $("meal-protein").value = item.macros.protein !== null ? String(item.macros.protein) : "";
      $("meal-carbs").value = item.macros.carbs !== null ? String(item.macros.carbs) : "";
      $("meal-fat").value = item.macros.fat !== null ? String(item.macros.fat) : "";
      $("meal-sodium").value = item.macros.sodium !== null ? String(item.macros.sodium) : "";
      $("meal-notes").value = item.notes || "";
      $("meal-recipe").value = item.recipe || "";
    } else if (mode === "restock") {
      $("meal-dialog-title").textContent = "Restock Past Prep";
      $("meal-submit-btn").textContent = "Add to Kitchen";
      $("meal-portions-left-label").textContent = "Portions";
      $("meal-date-label").textContent = "Prep Date";
      $("meal-name").value = item.name;
      setSelectedRadio(form, "storage", item.defaultStorage || "fridge");
      $("meal-portions-left").value = String(item.defaultPortions || 4);
      $("meal-portions-total").value = String(item.defaultPortions || 4);
      $("meal-date").value = Core.todayIsoDate();
      $("meal-best-before").value = "";
      $("meal-kcal").value = item.macros.kcal !== null ? String(item.macros.kcal) : "";
      $("meal-protein").value = item.macros.protein !== null ? String(item.macros.protein) : "";
      $("meal-carbs").value = item.macros.carbs !== null ? String(item.macros.carbs) : "";
      $("meal-fat").value = item.macros.fat !== null ? String(item.macros.fat) : "";
      $("meal-sodium").value = item.macros.sodium !== null ? String(item.macros.sodium) : "";
      $("meal-notes").value = item.notes || "";
      $("meal-recipe").value = item.recipe || "";
    } else if (mode === "edit-past") {
      $("meal-dialog-title").textContent = "Edit Past Prep Template";
      $("meal-submit-btn").textContent = "Save Template";
      $("meal-portions-left-label").textContent = "Default Portions";
      $("meal-date-label").textContent = "Last Prepped";
      $("meal-name").value = item.name;
      setSelectedRadio(form, "storage", item.defaultStorage || "fridge");
      $("meal-portions-left").value = String(item.defaultPortions || 4);
      $("meal-portions-total").value = String(item.defaultPortions || 4);
      $("meal-date").value = item.lastPrepped || Core.todayIsoDate();
      $("meal-kcal").value = item.macros.kcal !== null ? String(item.macros.kcal) : "";
      $("meal-protein").value = item.macros.protein !== null ? String(item.macros.protein) : "";
      $("meal-carbs").value = item.macros.carbs !== null ? String(item.macros.carbs) : "";
      $("meal-fat").value = item.macros.fat !== null ? String(item.macros.fat) : "";
      $("meal-sodium").value = item.macros.sodium !== null ? String(item.macros.sodium) : "";
      $("meal-notes").value = item.notes || "";
      $("meal-recipe").value = item.recipe || "";
    }

    updateMealMacroPreview();
    dlg.showModal();
  }

  $("add-meal-btn").addEventListener("click", () => {
    const storage = state.mealFilter === "freezer" ? "freezer" : "fridge";
    openMealDialog("add", null, storage);
  });
  $("meal-close-x").addEventListener("click", () => $("meal-dialog").close());
  $("meal-cancel-btn").addEventListener("click", () => $("meal-dialog").close());

  $("meal-delete-btn").addEventListener("click", async () => {
    const mode = $("meal-mode").value;
    const id = $("meal-id").value;
    const name = $("meal-name").value.trim() || "this meal";
    const ok = await askConfirm({
      title: `Delete "${name}"?`,
      message: mode === "edit-past"
        ? "This removes the saved template and recipe from Past Preps."
        : "This permanently deletes the meal without saving it to Past Preps.",
      okLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    const next = mode === "edit-past" ? Core.deletePastMeal(state.data, id) : Core.deleteMeal(state.data, id);
    $("meal-dialog").close();
    commitChange(next);
    showToast(`Deleted "${name}"`);
  });

  $("meal-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("meal-error");
    err.textContent = "";

    const name = $("meal-name").value.trim();
    if (!name) {
      $("meal-name").setAttribute("aria-invalid", "true");
      err.textContent = "Enter a dish name.";
      $("meal-name").focus();
      return;
    }

    const mode = $("meal-mode").value;
    const storage = getSelectedRadio($("meal-form"), "storage") === "freezer" ? "freezer" : "fridge";
    const storageLabel = storage === "freezer" ? "Freezer" : "Fridge";
    const portionsLeft = Math.max(1, Math.round(Number($("meal-portions-left").value) || 1));
    const portionsTotal =
      mode === "edit-active"
        ? Math.max(portionsLeft, Math.round(Number($("meal-portions-total").value) || portionsLeft))
        : portionsLeft;
    const prepDate = $("meal-date").value || Core.todayIsoDate();
    const bestBefore = $("meal-best-before").value || null;
    const macros = computeEffectiveMealMacros();
    const notes = $("meal-notes").value.trim();
    const recipe = $("meal-recipe").value.trim();

    const confirmOpts =
      mode === "edit-past"
        ? {
            title: "Save template changes?",
            message: `Save changes to Past Prep template "${name}"?`,
            okLabel: "Save Template",
            danger: false,
          }
        : mode === "restock"
        ? {
            title: "Restock meal?",
            message: `Add "${name}" (${portionsLeft} ${portionsLeft === 1 ? "portion" : "portions"} in ${storageLabel}) to active meals?`,
            okLabel: "Add to Kitchen",
            danger: false,
          }
        : mode === "edit-active"
        ? {
            title: "Save meal changes?",
            message: `Save changes to "${name}" (${portionsLeft} ${portionsLeft === 1 ? "portion" : "portions"} left in ${storageLabel})?`,
            okLabel: "Save Changes",
            danger: false,
          }
        : {
            title: "Add prepped meal?",
            message: `Add "${name}" (${portionsLeft} ${portionsLeft === 1 ? "portion" : "portions"} in ${storageLabel})?`,
            okLabel: "Save Meal",
            danger: false,
          };

    const ok = await askConfirm(confirmOpts);
    if (!ok) return;

    if (mode === "edit-past") {
      const res = Core.upsertPastMeal(state.data, {
        id: $("meal-id").value,
        name,
        defaultStorage: storage,
        defaultPortions: portionsLeft,
        lastPrepped: prepDate,
        macros,
        notes,
        recipe,
      });
      $("meal-dialog").close();
      commitChange(res.data);
      showToast(`Updated "${name}"`);
      return;
    }

    if (mode === "restock") {
      const res = Core.restockFromPast(state.data, $("meal-template-id").value, {
        name,
        storage,
        portionsLeft,
        portionsTotal: portionsLeft,
        prepDate,
        bestBefore,
        macros,
        notes,
        recipe,
      });
      state.mealFilter = storage;
      $("meal-dialog").close();
      commitChange(res.data);
      showToast(`Restocked "${name}" (${portionsLeft} portions)`);
      return;
    }

    const res = Core.upsertMeal(state.data, {
      id: mode === "edit-active" ? $("meal-id").value : undefined,
      name,
      storage,
      portionsLeft,
      portionsTotal,
      prepDate,
      bestBefore,
      macros,
      notes,
      recipe,
      templateId: $("meal-template-id").value || null,
    });
    if (mode === "add" && state.mealFilter === "past") state.mealFilter = storage;
    $("meal-dialog").close();
    commitChange(res.data);
    showToast(mode === "add" ? `Added "${name}"` : `Updated "${name}"`);
  });

  $("meal-name").addEventListener("input", () => {
    $("meal-name").removeAttribute("aria-invalid");
    $("meal-error").textContent = "";
  });

  // ---------- Recipe Reader Dialog ----------

  function openRecipeDialog(kind, item) {
    state.activeRecipeRef = { kind, id: item.id };
    $("recipe-title").textContent = item.name;
    const meta = $("recipe-meta");
    meta.textContent = "";

    const storage = kind === "past" ? item.defaultStorage : item.storage;
    meta.appendChild(el("span", { class: `badge ${storage}`, text: storage === "freezer" ? "Freezer" : "Fridge" }));
    if (kind === "active") {
      const fresh = Core.mealFreshness(item, Core.todayIsoDate());
      meta.appendChild(el("span", { class: "badge", text: `${item.portionsLeft} ${item.portionsLeft === 1 ? "portion" : "portions"} left` }));
      meta.appendChild(
        el("span", {
          class: fresh.level === "fresh" ? "badge" : `badge ${fresh.level}`,
          text: fresh.label,
          title: fresh.bestBefore ? `Prepped ${item.prepDate} · Best by ${fresh.bestBefore}` : `Prepped ${item.prepDate}`,
        })
      );
    } else {
      meta.appendChild(el("span", { class: "badge", text: `Last prepped ${item.lastPrepped}` }));
    }

    const macroStr = Core.formatMacroBar(item.macros);
    const macrosEl = $("recipe-macros");
    macrosEl.textContent = macroStr || "No macros logged";
    macrosEl.className = macroStr ? "macro-bar" : "macro-bar empty";

    const noteEl = $("recipe-note");
    if (item.notes) {
      noteEl.textContent = `Notes: ${item.notes}`;
      noteEl.hidden = false;
    } else {
      noteEl.hidden = true;
    }

    $("recipe-body").textContent = item.recipe || "";
    $("recipe-dialog").showModal();
  }

  $("recipe-close-x").addEventListener("click", () => $("recipe-dialog").close());
  $("recipe-done-btn").addEventListener("click", () => $("recipe-dialog").close());

  $("recipe-copy-btn").addEventListener("click", async () => {
    const title = $("recipe-title").textContent;
    const macros = $("recipe-macros").textContent;
    const body = $("recipe-body").textContent;
    const ok = await copyText(`${title}\n${macros}\n\n${body}`);
    showToast(ok ? "Copied recipe" : "Could not copy recipe");
  });

  $("recipe-edit-btn").addEventListener("click", () => {
    const ref = state.activeRecipeRef;
    $("recipe-dialog").close();
    if (!ref) return;
    if (ref.kind === "active") {
      const item = (state.data.meals || []).find((m) => m.id === ref.id);
      if (item) openMealDialog("edit-active", item);
    } else {
      const item = (state.data.pastMeals || []).find((p) => p.id === ref.id);
      if (item) openMealDialog("edit-past", item);
    }
  });

  // ---------- Render Pantry ----------

  const STATUS_LABELS = {
    in_stock: "In Stock",
    low: "Low",
    out: "Out",
  };

  function populateCategorySelects() {
    const cats = state.data.categories || Core.DEFAULT_CATEGORIES;
    for (const selectId of ["pantry-category", "bulk-category"]) {
      const sel = $(selectId);
      const prev = sel.value;
      sel.textContent = "";
      for (const c of cats) {
        sel.appendChild(el("option", { value: c, text: c }));
      }
      if (prev && cats.includes(prev)) sel.value = prev;
    }
  }

  function renderPantryChips() {
    const host = $("pantry-cat-chips");
    host.textContent = "";
    const pantry = state.data.pantry || [];
    const cats = state.data.categories || Core.DEFAULT_CATEGORIES;

    const allChip = el(
      "button",
      {
        class: "chip",
        type: "button",
        "aria-pressed": state.pantryCategory === "all" && !state.pantryLowOnly ? "true" : "false",
        onclick: () => {
          state.pantryCategory = "all";
          state.pantryLowOnly = false;
          renderPantry();
        },
      },
      ["All ", el("span", { class: "chip-count", text: String(pantry.length) })]
    );
    host.appendChild(allChip);

    const lowCount = pantry.filter((p) => p.status === "low" || p.status === "out").length;
    const lowChip = el(
      "button",
      {
        class: "chip chip-warn",
        type: "button",
        "aria-pressed": state.pantryLowOnly ? "true" : "false",
        onclick: () => {
          state.pantryLowOnly = !state.pantryLowOnly;
          renderPantry();
        },
      },
      ["Low / Out ", el("span", { class: "chip-count", text: String(lowCount) })]
    );
    host.appendChild(lowChip);

    for (const c of cats) {
      const cnt = pantry.filter((p) => p.category === c).length;
      const chip = el(
        "button",
        {
          class: "chip",
          type: "button",
          "aria-pressed": state.pantryCategory === c ? "true" : "false",
          onclick: () => {
            state.pantryCategory = state.pantryCategory === c ? "all" : c;
            renderPantry();
          },
        },
        [`${c} `, el("span", { class: "chip-count", text: String(cnt) })]
      );
      host.appendChild(chip);
    }
  }

  function renderPantry() {
    populateCategorySelects();
    renderPantryChips();

    const host = $("pantry-list");
    host.textContent = "";
    const today = Core.todayIsoDate();
    const filtered = Core.filterPantry(
      state.data.pantry || [],
      {
        query: state.pantryQuery,
        category: state.pantryCategory,
        lowOnly: state.pantryLowOnly,
      },
      state.data.categories,
      today
    );

    if (!filtered.length) {
      const isEmptyAll = !(state.data.pantry || []).length;
      host.appendChild(
        el("div", { class: "empty-state", style: "grid-column: 1 / -1" }, [
          el("h2", { text: isEmptyAll ? "Your pantry is empty" : "No matching ingredients" }),
          el("p", {
            text: isEmptyAll
              ? "Add your spices and staples in seconds using Bulk Add (paste a comma- or newline-separated list)."
              : "Try clearing your search or switching category filters.",
          }),
          isEmptyAll
            ? el("div", { class: "empty-actions" }, [
                el("button", {
                  class: "btn btn-primary",
                  type: "button",
                  text: "Bulk Add Spices & Staples",
                  onclick: openBulkDialog,
                }),
                el("button", {
                  class: "btn",
                  type: "button",
                  text: "+ Add Single Item",
                  onclick: () => openPantryDialog(null),
                }),
              ])
            : null,
        ])
      );
      return;
    }

    const grouped = new Map();
    for (const item of filtered) {
      if (!grouped.has(item.category)) grouped.set(item.category, []);
      grouped.get(item.category).push(item);
    }

    for (const [catName, items] of grouped.entries()) {
      const grid = el("div", { class: "pantry-grid" });
      for (const item of items) {
        const pf = item.category === "Fresh Produce" ? Core.produceFreshness(item, today) : null;
        const badgeCls = pf ? (pf.level === "fresh" ? "produce-badge" : `produce-badge ${pf.level}`) : "";
        const badgeTitle = pf
          ? pf.isEstimated
            ? `Added ${pf.addedDate} · Est. best by ${pf.bestBefore} (${pf.shelfLifeDays}d guideline)`
            : `Added ${pf.addedDate} · Best by ${pf.bestBefore}`
          : "";

        const row = el("div", { class: "pantry-row", dataset: { status: item.status } }, [
          el("div", { class: "pantry-info" }, [
            el("div", { class: "pantry-name-row" }, [
              el("div", { class: "pantry-name", text: item.name }),
              pf ? el("span", { class: badgeCls, text: pf.label, title: badgeTitle }) : null,
            ]),
            item.notes ? el("div", { class: "pantry-meta", text: item.notes }) : null,
          ]),
          el("button", {
            class: "status-pill",
            type: "button",
            dataset: { status: item.status },
            "aria-label": `${item.name} is ${STATUS_LABELS[item.status]}. Tap to cycle status.`,
            text: STATUS_LABELS[item.status],
            onclick: async () => {
              const nextStatus = Core.cyclePantryStatus(item.status);
              const ok = await askConfirm({
                title: "Update stock status?",
                message: `Change "${item.name}" from ${STATUS_LABELS[item.status]} to ${STATUS_LABELS[nextStatus]}?`,
                okLabel: "Update Status",
                danger: false,
              });
              if (!ok) return;
              const res = Core.togglePantryItemStatus(state.data, item.id);
              commitChange(res.data);
            },
          }),
          el("button", {
            class: "btn btn-compact btn-ghost",
            type: "button",
            "aria-label": `Edit ${item.name}`,
            text: "Edit",
            onclick: () => openPantryDialog(item),
          }),
        ]);
        grid.appendChild(row);
      }

      const section = el("section", { class: "pantry-group" }, [
        el("div", { class: "pantry-group-head" }, [
          el("h2", { text: catName }),
          el("span", { class: "pantry-group-count", text: String(items.length) }),
        ]),
        grid,
      ]);
      host.appendChild(section);
    }
  }

  $("pantry-search").addEventListener("input", (e) => {
    state.pantryQuery = e.target.value;
    renderPantry();
  });

  // ---------- Pantry Add / Edit Dialog ----------

  function syncProduceDialogFields() {
    const isProduce = $("pantry-category").value === "Fresh Produce";
    $("pantry-produce-fields").hidden = !isProduce;
    if (!isProduce) return;
    const name = $("pantry-name").value.trim();
    const days = Core.produceShelfLifeDays(name);
    const label = name ? `for "${name}"` : "default";
    $("pantry-shelf-hint").textContent = `Auto shelf-life guideline (${label}): ${days} days from Added Date unless Best Before is set.`;
  }

  function openPantryDialog(item) {
    populateCategorySelects();
    const form = $("pantry-form");
    $("pantry-error").textContent = "";
    $("pantry-id").value = item ? item.id : "";
    $("pantry-dialog-title").textContent = item ? "Edit Ingredient" : "Add Ingredient";
    $("pantry-submit-btn").textContent = item ? "Save Changes" : "Add Ingredient";
    $("pantry-delete-btn").hidden = !item;

    $("pantry-name").value = item ? item.name : "";
    $("pantry-name").removeAttribute("aria-invalid");
    $("pantry-category").value = item
      ? item.category
      : state.pantryCategory !== "all"
      ? state.pantryCategory
      : "Spices";
    setSelectedRadio(form, "status", item ? item.status : "in_stock");
    $("pantry-added-date").value = (item && item.addedDate) || Core.todayIsoDate();
    $("pantry-best-before").value = (item && item.bestBefore) || "";
    $("pantry-notes").value = item ? item.notes || "" : "";

    syncProduceDialogFields();
    $("pantry-dialog").showModal();
  }

  $("add-pantry-btn").addEventListener("click", () => openPantryDialog(null));
  $("pantry-close-x").addEventListener("click", () => $("pantry-dialog").close());
  $("pantry-cancel-btn").addEventListener("click", () => $("pantry-dialog").close());
  $("pantry-category").addEventListener("change", syncProduceDialogFields);

  $("pantry-name").addEventListener("input", () => {
    $("pantry-name").removeAttribute("aria-invalid");
    $("pantry-error").textContent = "";
    syncProduceDialogFields();
  });

  $("pantry-delete-btn").addEventListener("click", async () => {
    const id = $("pantry-id").value;
    const name = $("pantry-name").value.trim() || "this ingredient";
    const ok = await askConfirm({
      title: `Delete "${name}"?`,
      message: "Tip: you can mark an item as Out instead of deleting so restocking later is 1 tap.",
      okLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    $("pantry-dialog").close();
    commitChange(Core.deletePantryItem(state.data, id));
    showToast(`Deleted "${name}"`);
  });

  $("pantry-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("pantry-name").value.trim();
    if (!name) {
      $("pantry-name").setAttribute("aria-invalid", "true");
      $("pantry-error").textContent = "Enter an ingredient name.";
      $("pantry-name").focus();
      return;
    }
    const id = $("pantry-id").value || undefined;
    const category = $("pantry-category").value || "Spices";
    const status = getSelectedRadio($("pantry-form"), "status") || "in_stock";
    const notes = $("pantry-notes").value.trim();
    const isProduce = category === "Fresh Produce";
    const addedDate = isProduce ? $("pantry-added-date").value || Core.todayIsoDate() : null;
    const bestBefore = isProduce ? $("pantry-best-before").value || null : null;

    const ok = await askConfirm({
      title: id ? "Save ingredient changes?" : "Add ingredient?",
      message: id ? `Save changes to "${name}"?` : `Add "${name}" to ${category}?`,
      okLabel: id ? "Save Changes" : "Add Ingredient",
      danger: false,
    });
    if (!ok) return;

    const res = Core.upsertPantryItem(state.data, { id, name, category, status, notes, addedDate, bestBefore });
    $("pantry-dialog").close();
    commitChange(res.data);
    showToast(id ? `Updated "${name}"` : `Added "${name}"`);
  });

  // ---------- Bulk Add Dialog ----------

  function updateBulkPreview() {
    const names = Core.parseBulkNames($("bulk-text").value);
    $("bulk-preview").textContent = `${names.length} ${names.length === 1 ? "item" : "items"} detected. Existing "Out" items will be restocked automatically.`;
  }

  function openBulkDialog() {
    populateCategorySelects();
    $("bulk-category").value = state.pantryCategory !== "all" ? state.pantryCategory : "Spices";
    $("bulk-text").value = "";
    $("bulk-error").textContent = "";
    updateBulkPreview();
    $("bulk-dialog").showModal();
  }

  $("bulk-pantry-btn").addEventListener("click", openBulkDialog);
  $("bulk-close-x").addEventListener("click", () => $("bulk-dialog").close());
  $("bulk-cancel-btn").addEventListener("click", () => $("bulk-dialog").close());
  $("bulk-text").addEventListener("input", () => {
    $("bulk-error").textContent = "";
    updateBulkPreview();
  });

  $("bulk-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const raw = $("bulk-text").value;
    const names = Core.parseBulkNames(raw);
    if (!names.length) {
      $("bulk-error").textContent = "Paste at least one ingredient name.";
      $("bulk-text").focus();
      return;
    }
    const cat = $("bulk-category").value || "Spices";
    const ok = await askConfirm({
      title: "Bulk add ingredients?",
      message: `Add ${names.length} ${names.length === 1 ? "ingredient" : "ingredients"} to ${cat}?`,
      okLabel: "Add Items",
      danger: false,
    });
    if (!ok) return;

    const res = Core.bulkAddPantryItems(state.data, raw, cat);
    $("bulk-dialog").close();
    if (res.addedCount > 0 || res.restockedCount > 0) {
      commitChange(res.data);
    }
    const parts = [];
    if (res.addedCount) parts.push(`added ${res.addedCount}`);
    if (res.restockedCount) parts.push(`restocked ${res.restockedCount}`);
    if (res.skippedCount) parts.push(`skipped ${res.skippedCount} existing`);
    showToast(parts.length ? `Pantry updated: ${parts.join(", ")}` : "All items already in stock");
  });

  // ---------- Render All ----------

  function renderAll() {
    renderSummary();
    renderMeals();
    renderPantry();
  }

  // ---------- Boot ----------

  function boot() {
    syncThemeUI();
    installDialogFallbacks();

    // Check for incoming #pair=<base64url> link from QR code
    const hash = window.location.hash || "";
    if (hash.startsWith("#pair=")) {
      const payload = hash.slice("#pair=".length);
      // Immediately clear the hash from the URL bar
      try {
        history.replaceState(null, "", window.location.pathname + window.location.search);
      } catch (e) {}

      try {
        state.pendingPairEnv = Core.unpackPairingEnvelope(payload);
        state.vaultEnv = loadStoredVault();
        openPinDialog(true);
        return;
      } catch (err) {
        showToast("Invalid pairing link — please scan the QR code again.");
      }
    }

    state.vaultEnv = loadStoredVault();
    if (state.vaultEnv) {
      openPinDialog(false);
    } else {
      openSetupDialog(false);
    }
  }

  boot();
})();
