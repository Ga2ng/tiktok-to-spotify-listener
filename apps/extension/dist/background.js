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
  async function getSpotifyTabId() {
    const tabs = await chrome.tabs.query({ url: "https://open.spotify.com/*" });
    return tabs[0]?.id ?? null;
  }
  async function sendToContent(msg, attempt = 0) {
    const tabId = await getSpotifyTabId();
    if (tabId == null) {
      sendToServer({ type: "ERROR", payload: { message: "Spotify Web not open" } });
      return;
    }
    try {
      await chrome.tabs.sendMessage(tabId, msg);
    } catch (e) {
      if (attempt < 5) {
        setTimeout(() => sendToContent(msg, attempt + 1), 1500);
        return;
      }
      sendToServer({ type: "ERROR", payload: { message: "Content script not ready \u2014 refresh the Spotify tab" } });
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
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && typeof msg.type === "string") {
      sendToServer(msg);
    }
  });
  connect();
})();
