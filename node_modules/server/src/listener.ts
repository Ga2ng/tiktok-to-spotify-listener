import { TikTokLiveConnection, WebcastEvent, ControlEvent } from 'tiktok-live-connector';
import { config } from './config.js';
import { saveLog } from './logger.js';
import { processComment } from './parser.js';
import { setTiktokStatus } from './websocket.js';

let conn: TikTokLiveConnection | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;

async function connect() {
  if (!config.tiktokUsername || config.tiktokUsername === 'your_tiktok_username') {
    setTiktokStatus('disconnected');
    await saveLog('TIKTOK_USERNAME not set in .env — listener idle', 'warning');
    return;
  }

  conn = new TikTokLiveConnection(config.tiktokUsername, {});

  // Serialize comment processing: TikTok fires CHAT events concurrently, and if
  // we process them in parallel the duplicate/cooldown checks all run before the
  // first insert commits — producing multiple identical queue entries. A simple
  // promise chain guarantees one comment is fully handled before the next.
  let commentChain: Promise<void> = Promise.resolve();
  conn.on(WebcastEvent.CHAT, (data: any) => {
    const username = data.user?.uniqueId || data.user?.nickname || 'unknown';
    const comment = data.content || data.comment || '';
    saveLog(`💬 @${username}: ${comment}`).catch(() => {});
    commentChain = commentChain.then(() => processComment(username, comment).catch(() => {}));
  });

  conn.on(ControlEvent.DISCONNECTED, () => {
    setTiktokStatus('disconnected');
    saveLog('TikTok disconnected — retrying in 10s', 'warning');
    scheduleReconnect();
  });

  try {
    await saveLog(`TikTok: Connecting to @${config.tiktokUsername}...`);
    await conn.connect();
    setTiktokStatus('connected');
    await saveLog(`TikTok: Connected to @${config.tiktokUsername}`);
  } catch (err: any) {
    setTiktokStatus('disconnected');
    await saveLog(`TikTok connect failed: ${err?.message ?? err}`, 'error');
    scheduleReconnect();
  }
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect().catch(() => {});
  }, 10000);
}

export async function startListener() {
  await connect();
}

export async function reconnectTikTok() {
  try {
    conn?.disconnect();
  } catch {}
  conn = null;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  await connect();
}
