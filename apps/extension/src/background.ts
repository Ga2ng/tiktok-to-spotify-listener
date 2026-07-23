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

// The worker tab is a hidden Spotify tab that does all DOM automation, so the
// user's visible lyrics tab is never touched. Marked with a URL hash (hashes
// survive Spotify's SPA routing; query params get stripped on redirect).
const WORKER_URL = 'https://open.spotify.com/search#hermes_worker';
let workerTabId: number | null = null;
let workerReady = false;
const pendingMsgs: unknown[] = [];

async function ensureWorkerTab(): Promise<void> {
  // Reuse the tab we already created, if it still exists.
  if (workerTabId != null) {
    try {
      await chrome.tabs.get(workerTabId);
      return;
    } catch {
      workerTabId = null;
      workerReady = false;
    }
  }
  // Find an existing worker tab by hash marker.
  const tabs = await chrome.tabs.query({ url: 'https://open.spotify.com/*' });
  const worker = tabs.find((t) => (t.url || '').includes('hermes_worker'));
  if (worker?.id != null) {
    workerTabId = worker.id;
    return;
  }
  // None yet → create one in the background (not focused/active).
  try {
    const created = await chrome.tabs.create({ url: WORKER_URL, active: false });
    workerTabId = created.id ?? null;
    workerReady = false;
    log('created hidden worker tab', workerTabId);
  } catch (e) {
    log('failed to create worker tab', e);
  }
}

async function sendToContent(msg: unknown): Promise<void> {
  await ensureWorkerTab();
  if (workerTabId == null) {
    sendToServer({ type: 'ERROR', payload: { message: 'Could not open Spotify worker tab' } });
    return;
  }
  // Always try a direct send first. workerReady lives in SW memory and resets
  // every time the MV3 service worker is restarted — waiting for a one-shot
  // READY signal after that would buffer messages forever (queue stalled).
  try {
    await chrome.tabs.sendMessage(workerTabId, msg);
    workerReady = true;
  } catch (e) {
    // Content script not reachable (tab loading / just created) → buffer; the
    // worker's periodic WORKER_READY heartbeat will drain it.
    workerReady = false;
    pendingMsgs.push(msg);
    log('worker unreachable, buffered', (msg as any)?.type);
  }
}

function drainPending() {
  if (!workerReady || workerTabId == null) return;
  const msgs = pendingMsgs.splice(0);
  for (const m of msgs) {
    chrome.tabs.sendMessage(workerTabId, m).catch(() => pendingMsgs.push(m));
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
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || typeof msg.type !== 'string') return;
  // Worker tab announces itself ready → remember its id, drain buffered msgs.
  if (msg.type === 'WORKER_READY') {
    if (sender.tab?.id != null) workerTabId = sender.tab.id;
    workerReady = true;
    log('worker ready, draining', pendingMsgs.length, 'msg(s)');
    drainPending();
    return;
  }
  sendToServer(msg);
});

// MV3 service workers are killed after ~30s idle, which drops the WebSocket and
// makes content-script messages fail with "No SW". A periodic alarm wakes the
// worker so the WS stays connected and the worker tab keeps receiving PLAYs.
chrome.alarms.create('keepalive', { periodInMinutes: 0.25 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name !== 'keepalive') return;
  // Reconnect if the socket died while the worker was asleep.
  if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
    connect();
  } else {
    sendToServer({ type: 'PING' });
  }
  ensureWorkerTab();
});

// On (re)start, restore state and connect.
chrome.runtime.onStartup?.addListener(() => { ensureWorkerTab(); connect(); });

// Pre-create the worker tab on startup so Spotify is already loaded & ready
// before the first request arrives — no cold-start delay on the first -q.
ensureWorkerTab();

connect();
