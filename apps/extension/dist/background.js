"use strict";
(() => {
  // src/background.ts
  var WS_URL = "ws://localhost:9696/ws";
  var RECONNECT_MS = 5e3;
  var PING_INTERVAL_MS = 3e4;
  var ws = null;
  var pingTimer = null;
  function log(...args) {
    console.log("[bg]", ...args);
  }
  var WORKER_URL = "https://open.spotify.com/search#hermes_worker";
  var workerTabId = null;
  var workerReady = false;
  var pendingMsgs = [];
  async function ensureWorkerTab() {
    if (workerTabId != null) {
      try {
        await chrome.tabs.get(workerTabId);
        return;
      } catch {
        workerTabId = null;
        workerReady = false;
      }
    }
    const tabs = await chrome.tabs.query({ url: "https://open.spotify.com/*" });
    const worker = tabs.find((t) => (t.url || "").includes("hermes_worker"));
    if (worker?.id != null) {
      workerTabId = worker.id;
      return;
    }
    try {
      const created = await chrome.tabs.create({ url: WORKER_URL, active: false });
      workerTabId = created.id ?? null;
      workerReady = false;
      log("created hidden worker tab", workerTabId);
    } catch (e) {
      log("failed to create worker tab", e);
    }
  }
  async function sendToContent(msg) {
    await ensureWorkerTab();
    if (workerTabId == null) {
      sendToServer({ type: "ERROR", payload: { message: "Could not open Spotify worker tab" } });
      return;
    }
    try {
      await chrome.tabs.sendMessage(workerTabId, msg);
      workerReady = true;
    } catch (e) {
      workerReady = false;
      pendingMsgs.push(msg);
      log("worker unreachable, buffered", msg?.type);
    }
  }
  function drainPending() {
    if (!workerReady || workerTabId == null) return;
    const msgs = pendingMsgs.splice(0);
    for (const m of msgs) {
      chrome.tabs.sendMessage(workerTabId, m).catch(() => pendingMsgs.push(m));
    }
  }
  function sendToServer(msg) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }
  function connect() {
    log("connecting", WS_URL);
    ws = new WebSocket(WS_URL);
    ws.onopen = () => {
      log("connected");
      sendToServer({ type: "READY" });
      if (pingTimer) clearInterval(pingTimer);
      pingTimer = setInterval(() => sendToServer({ type: "PING" }), PING_INTERVAL_MS);
    };
    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.type === "PLAY" || msg.type === "NEXT" || msg.type === "STATE_SYNC") {
        sendToContent(msg);
      }
    };
    ws.onclose = () => {
      log("disconnected, retry in", RECONNECT_MS);
      if (pingTimer) clearInterval(pingTimer);
      setTimeout(connect, RECONNECT_MS);
    };
    ws.onerror = () => {
      ws?.close();
    };
  }
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (!msg || typeof msg.type !== "string") return;
    if (msg.type === "WORKER_READY") {
      if (sender.tab?.id != null) workerTabId = sender.tab.id;
      workerReady = true;
      log("worker ready, draining", pendingMsgs.length, "msg(s)");
      drainPending();
      return;
    }
    sendToServer(msg);
  });
  chrome.alarms.create("keepalive", { periodInMinutes: 0.25 });
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name !== "keepalive") return;
    if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
      connect();
    } else {
      sendToServer({ type: "PING" });
    }
    ensureWorkerTab();
  });
  chrome.runtime.onStartup?.addListener(() => {
    ensureWorkerTab();
    connect();
  });
  ensureWorkerTab();
  connect();
})();
