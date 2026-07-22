// Background service worker: WebSocket client to the server.
// Relays server messages to the content script on open.spotify.com,
// and relays content-script events back to the server.

const WS_URL = 'ws://localhost:9696/ws';
const RECONNECT_MS = 5000;
const PING_INTERVAL_MS = 30000;

let ws: WebSocket | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;

function log(...args: unknown[]) {
  console.log('[bg]', ...args);
}

async function getSpotifyTabId(): Promise<number | null> {
  const tabs = await chrome.tabs.query({ url: 'https://open.spotify.com/*' });
  return tabs[0]?.id ?? null;
}

async function sendToContent(msg: unknown, attempt = 0): Promise<void> {
  const tabId = await getSpotifyTabId();
  if (tabId == null) {
    sendToServer({ type: 'ERROR', payload: { message: 'Spotify Web not open' } });
    return;
  }
  try {
    await chrome.tabs.sendMessage(tabId, msg);
  } catch (e) {
    // Content script not ready yet (tab loading / just reloaded). Retry a few times.
    if (attempt < 5) {
      setTimeout(() => sendToContent(msg, attempt + 1), 1500);
      return;
    }
    sendToServer({ type: 'ERROR', payload: { message: 'Content script not ready — refresh the Spotify tab' } });
  }
}

function sendToServer(msg: unknown) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function connect() {
  log('connecting', WS_URL);
  ws = new WebSocket(WS_URL);

  ws.onopen = () => {
    log('connected');
    sendToServer({ type: 'READY' });
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = setInterval(() => sendToServer({ type: 'PING' }), PING_INTERVAL_MS);
  };

  ws.onmessage = (ev) => {
    let msg: { type: string; payload?: unknown };
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    // Server → Extension events go to the content script.
    if (msg.type === 'PLAY' || msg.type === 'NEXT' || msg.type === 'STATE_SYNC') {
      sendToContent(msg);
    }
    // PING is just keep-alive; ignore.
  };

  ws.onclose = () => {
    log('disconnected, retry in', RECONNECT_MS);
    if (pingTimer) clearInterval(pingTimer);
    setTimeout(connect, RECONNECT_MS);
  };

  ws.onerror = () => {
    ws?.close();
  };
}

// Content script → Server relay.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg && typeof msg.type === 'string') {
    sendToServer(msg);
  }
});

connect();
