"use strict";
(() => {
  // src/content.ts
  var POLL_INTERVAL_MS = 2e3;
  var SEARCH_INPUT_SEL = 'input[data-testid="search-input"]';
  var IS_WORKER = location.href.includes("hermes_worker");
  var processedTitles = /* @__PURE__ */ new Set();
  var lastReportedNowPlaying = "";
  function log(message, type = "info") {
    console.log("[content]", message);
    send({ type: "LOG", payload: { message, type } });
  }
  function send(msg) {
    try {
      if (!chrome.runtime?.id) return;
      const p = chrome.runtime.sendMessage(msg);
      if (p && typeof p.catch === "function") {
        p.catch(() => void chrome.runtime.lastError);
      }
    } catch {
    }
  }
  function q(sel) {
    return document.querySelector(sel);
  }
  function waitFor(sel, timeoutMs = 12e3) {
    return new Promise((resolve) => {
      const hit = q(sel);
      if (hit) return resolve(hit);
      const obs = new MutationObserver(() => {
        const el = q(sel);
        if (el) {
          obs.disconnect();
          resolve(el);
        }
      });
      obs.observe(document.documentElement, { childList: true, subtree: true });
      setTimeout(() => {
        obs.disconnect();
        resolve(q(sel));
      }, timeoutMs);
    });
  }
  var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function nowPlayingTitle() {
    const el = q('[data-testid="context-item-info-title"]') || q('[data-testid="now-playing-widget"] a[data-testid="context-item-link"]');
    return el?.textContent?.trim() || null;
  }
  function readSpotifyQueue() {
    const panel = document.querySelector("#queue-panel");
    if (!panel) return [];
    const rows = Array.from(panel.querySelectorAll('div[role="row"]'));
    const titles = [];
    for (const row of rows) {
      const hasPlay = Array.from(row.querySelectorAll("button")).some((b) => /play/i.test(b.getAttribute("aria-label") || b.textContent || ""));
      if (!hasPlay) continue;
      const p = row.querySelector("p");
      const txt = (p?.textContent || "").trim();
      if (txt) titles.push(txt);
    }
    return titles;
  }
  async function typeSearch(query) {
    const input = await waitFor(SEARCH_INPUT_SEL, 8e3);
    if (!input) {
      log("search input not found", "error");
      return false;
    }
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    if (setter) setter.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(150);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
    return true;
  }
  function fireContextMenu(el) {
    const opts = { bubbles: true, cancelable: true, view: window, composed: true, button: 2, buttons: 2, clientX: 150, clientY: 150 };
    el.dispatchEvent(new MouseEvent("contextmenu", opts));
  }
  function clickItem(el) {
    const target = el.closest('[role="menuitem"], button, a') || el;
    const opts = { bubbles: true, cancelable: true, view: window, composed: true, pointerId: 1, pointerType: "mouse", button: 0, buttons: 1 };
    target.dispatchEvent(new PointerEvent("click", opts));
  }
  var findInteractiveByText = (txt) => Array.from(document.querySelectorAll('[role="menuitem"], button, a')).find((el) => {
    const t = (el.textContent || "").trim().toLowerCase();
    return t === txt.toLowerCase() && el.offsetParent !== null;
  });
  async function clickAddToQueue(row, label) {
    const key = label.toLowerCase();
    if (processedTitles.has(key)) {
      log(`already queued (skip dup): ${label}`);
      return true;
    }
    processedTitles.add(key);
    row.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    let mi;
    for (let attempt = 0; attempt < 3 && !mi; attempt++) {
      fireContextMenu(row);
      for (let i = 0; i < 16 && !mi; i++) {
        mi = findInteractiveByText("Add to queue");
        if (!mi) await sleep(50);
      }
    }
    if (mi) {
      clickItem(mi);
      log(`add-to-queue clicked: ${label}`);
      return true;
    }
    const menuItems = Array.from(document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button')).map((m) => (m.textContent || "").trim());
    log(`"Add to queue" not in menu for "${label}". Menu: ${JSON.stringify(menuItems)}`, "error");
    document.body.click();
    processedTitles.delete(key);
    return false;
  }
  async function startPlay(query, title) {
    log(`searching (SPA): ${query}`);
    const ok = await typeSearch(query);
    if (!ok) {
      send({ type: "SONG_FINISHED", payload: { spotifyUri: "" } });
      return;
    }
    const want = title.trim().toLowerCase();
    let row = null;
    for (let i = 0; i < 60 && !row; i++) {
      const rows = Array.from(document.querySelectorAll('div[role="row"]:has(a[href^="/track/"])'));
      row = rows.find((r) => {
        const a = r.querySelector('a[href^="/track/"]');
        return (a?.textContent || "").trim().toLowerCase() === want;
      }) || null;
      if (!row) {
        row = rows.find((r) => {
          const a = r.querySelector('a[href^="/track/"]');
          return (a?.textContent || "").trim().toLowerCase().includes(want);
        }) || null;
      }
      if (!row) await sleep(100);
    }
    if (!row) {
      log(`no matching result for "${title}"`, "error");
      send({ type: "SONG_FINISHED", payload: { spotifyUri: "" } });
      return;
    }
    const added = await clickAddToQueue(row, title);
    if (added) send({ type: "ADDED_TO_QUEUE", payload: { title } });
  }
  function poll() {
    try {
      const np = nowPlayingTitle() || "";
      if (np && np !== lastReportedNowPlaying) {
        lastReportedNowPlaying = np;
        send({ type: "NOW_PLAYING", payload: { title: np } });
      }
      const spotifyQueue = readSpotifyQueue();
      send({ type: "SPOTIFY_QUEUE", payload: { tracks: spotifyQueue } });
    } catch (e) {
      send({ type: "ERROR", payload: { message: `poll failed: ${e?.message ?? e}` } });
    }
  }
  var playJobs = [];
  var draining = false;
  async function drainPlayJobs() {
    if (draining) return;
    draining = true;
    while (playJobs.length) {
      const job = playJobs.shift();
      try {
        await startPlay(job.query, job.title);
      } catch (e) {
        send({ type: "ERROR", payload: { message: `startPlay failed: ${e?.message ?? e}` } });
      }
    }
    draining = false;
  }
  function enqueuePlay(title, artist) {
    playJobs.push({ query: artist ? `${title} ${artist}` : title, title });
    drainPlayJobs();
  }
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || typeof msg.type !== "string") return;
    if (!IS_WORKER) return;
    log(`recv [${msg.type}] ${msg.payload?.title || ""}`);
    try {
      if (msg.type === "PLAY") {
        const p = msg.payload;
        if (!p?.title) {
          send({ type: "ERROR", payload: { message: "PLAY missing title" } });
          return;
        }
        enqueuePlay(p.title, p.artist);
      } else if (msg.type === "STATE_SYNC") {
        const c = msg.payload?.currentTrack;
        if (c) enqueuePlay(c.title, c.artist);
      } else {
        log(`ignored unknown command: ${msg.type}`, "warning");
      }
    } catch (e) {
      send({ type: "ERROR", payload: { message: `handle ${msg.type} failed: ${e?.message ?? e}` } });
    }
  });
  function preventThrottle() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      gain.gain.value = 0;
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      setInterval(() => {
        if (ctx.state === "suspended") ctx.resume().catch(() => {
        });
      }, 5e3);
    } catch {
    }
  }
  if (IS_WORKER) {
    preventThrottle();
    setInterval(poll, POLL_INTERVAL_MS);
    log("worker content script ready");
    (async () => {
      const input = await waitFor(SEARCH_INPUT_SEL, 3e4);
      send({ type: "WORKER_READY" });
      log(input ? "worker ready (search box found)" : "worker ready (timeout, will retry search)");
      setInterval(() => chrome.runtime.sendMessage({ type: "WORKER_READY" }, () => void chrome.runtime.lastError), 1e4);
    })();
  } else {
    console.log("[content] lyrics tab \u2014 idle, no DOM automation");
  }
})();
