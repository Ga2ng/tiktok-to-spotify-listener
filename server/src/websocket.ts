import type { WebSocket } from 'ws';
import { WS_EVENTS } from '../../packages/shared/src/events.js';
import type { WsMessage } from '../../packages/shared/src/events.js';
import { saveLog, setLogBroadcaster } from './logger.js';
import * as queue from './queue.js';
import { workerHooks, enqueueAdd } from './spotify-worker.js';
import type { QueueItem } from '../../packages/shared/src/types.js';

type ClientRole = 'extension' | 'dashboard' | 'unknown';

interface Client {
  socket: WebSocket;
  role: ClientRole;
}

const clients = new Set<Client>();

export const status = {
  tiktok: 'waiting' as string,
  extension: 'disconnected' as string, // now reflects the Playwright worker browser
};

function send(socket: WebSocket, msg: WsMessage) {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg));
}

function broadcast(msg: WsMessage, role?: ClientRole) {
  for (const c of clients) {
    if (role && c.role !== role) continue;
    send(c.socket, msg);
  }
}

export function setTiktokStatus(s: string) {
  status.tiktok = s;
  broadcastStatus();
}

function extensionConnected(): boolean {
  for (const c of clients) if (c.role === 'extension') return true;
  return false;
}

function broadcastStatus() {
  broadcast({ type: WS_EVENTS.STATUS_UPDATED, payload: { tiktok: status.tiktok, extension: status.extension } });
}

export async function broadcastQueue() {
  const [q, current] = await Promise.all([queue.getAll(), queue.getCurrent()]);
  broadcast({ type: WS_EVENTS.QUEUE_UPDATED, payload: { queue: q, currentTrack: current } });
}

export function sendPlay(item: QueueItem) {
  // Playwright worker owns Spotify now — drive it directly instead of relaying
  // a PLAY message to the extension.
  enqueueAdd(item.title, item.artist);
}

async function sendStateSync(socket: WebSocket) {
  const [q, current] = await Promise.all([queue.getAll(), queue.getCurrent()]);
  send(socket, { type: WS_EVENTS.STATE_SYNC, payload: { currentTrack: current, queue: q } });
}

export function initWs() {
  // Broadcast logs to dashboards as they are saved.
  setLogBroadcaster((log) => broadcast({ type: WS_EVENTS.LOG, payload: log }, 'dashboard'));

  // Wire queue hooks.
  queue.hooks.onQueueChanged = () => broadcastQueue();
  queue.hooks.playTrack = (item) => sendPlay(item);

  // Wire Playwright worker → dashboard broadcasts.
  workerHooks.onStatus = (s) => {
    status.extension = s;
    broadcastStatus();
  };
  workerHooks.onNowPlaying = (title) => {
    broadcast({ type: WS_EVENTS.NOW_PLAYING_UPDATED, payload: { title, artist: '' } }, 'dashboard');
  };
  workerHooks.onSpotifyQueue = (tracks) => {
    broadcast({ type: 'SPOTIFY_QUEUE_UPDATED', payload: { tracks } }, 'dashboard');
  };

  // Heartbeat ping to any remaining ws clients (dashboard).
  setInterval(() => broadcast({ type: WS_EVENTS.PING }), 30000);
}

export function handleConnection(socket: WebSocket) {
  const client: Client = { socket, role: 'unknown' };
  clients.add(client);

  socket.on('message', async (raw: Buffer) => {
    let msg: WsMessage;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    await handleMessage(client, msg);
  });

  socket.on('close', () => {
    clients.delete(client);
    if (client.role === 'extension' && !extensionConnected()) {
      status.extension = 'disconnected';
      saveLog('Extension disconnected', 'warning');
      broadcastStatus();
    }
  });

  socket.on('error', () => {});

  // Send current status snapshot on connect.
  send(socket, { type: WS_EVENTS.STATUS_UPDATED, payload: { tiktok: status.tiktok, extension: status.extension } });
}

async function handleMessage(client: Client, msg: WsMessage) {
  switch (msg.type) {
    case WS_EVENTS.READY: {
      client.role = 'extension';
      status.extension = 'connected';
      await saveLog('Extension connected');
      broadcastStatus();
      await sendStateSync(client.socket);
      break;
    }
    case 'HELLO_DASHBOARD': {
      client.role = 'dashboard';
      await sendStateSync(client.socket);
      break;
    }
    case WS_EVENTS.PLAYING: {
      const p = msg.payload as { title?: string } | undefined;
      await saveLog(`Now playing: ${p?.title ?? ''}`);
      break;
    }
    case WS_EVENTS.NOW_PLAYING: {
      const p = msg.payload as { title?: string; artist?: string } | undefined;
      broadcast(
        { type: WS_EVENTS.NOW_PLAYING_UPDATED, payload: { title: p?.title ?? '', artist: p?.artist ?? '' } },
        'dashboard',
      );
      // Note: we intentionally do NOT delete the DB item here. The request stays
      // in the queue (marked 'queued') so the dashboard keeps showing it until
      // the user clears it. Deleting on now-playing would wipe it the instant
      // Spotify starts the track.
      break;
    }
    case WS_EVENTS.SPOTIFY_QUEUE: {
      const p = msg.payload as { tracks?: string[] } | undefined;
      broadcast(
        { type: 'SPOTIFY_QUEUE_UPDATED', payload: { tracks: p?.tracks ?? [] } },
        'dashboard',
      );
      break;
    }
    case WS_EVENTS.ADDED_TO_QUEUE: {
      const p = msg.payload as { title?: string } | undefined;
      await saveLog(`Added to Spotify queue: ${p?.title ?? ''}`);
      if (p?.title) await queue.markQueued(p.title);
      break;
    }
    case WS_EVENTS.SONG_FINISHED: {
      await queue.onSongFinished();
      break;
    }
    case WS_EVENTS.ERROR: {
      const p = msg.payload as { message?: string } | undefined;
      await saveLog(`Extension error: ${p?.message ?? 'unknown'}`, 'error');
      break;
    }
    case WS_EVENTS.LOG: {
      const p = msg.payload as { message?: string; type?: string } | undefined;
      const t = p?.type === 'error' || p?.type === 'warning' ? p.type : 'info';
      await saveLog(`[ext] ${p?.message ?? ''}`, t);
      break;
    }
    case WS_EVENTS.SKIP: {
      await saveLog('Skip requested');
      await queue.skip();
      break;
    }
    case WS_EVENTS.CLEAR_QUEUE: {
      await queue.clear();
      break;
    }
    default:
      break;
  }
}
