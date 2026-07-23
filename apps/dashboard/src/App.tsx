import { useEffect, useRef, useState, useCallback } from 'react';

// Use the page's own hostname so the dashboard works from any device on the
// LAN (phone opens http://<pc-ip>:5173 and talks to the server on the same ip).
const API = `http://${location.hostname}:9696`;
const WS_URL = `ws://${location.hostname}:9696/ws`;

interface QueueItem {
  id: number;
  title: string;
  artist: string | null;
  spotifyTitle: string | null;
  requestedBy: string;
  status: string;
}
interface LogEntry {
  id?: number;
  message: string;
  type: string;
  createdAt: string;
}
interface UserEntry {
  username: string;
  cooldownRemaining: number;
}
interface NowPlaying {
  title: string;
  artist: string;
}

function Dot({ state }: { state: string }) {
  const on = state === 'connected';
  return <span>{on ? '🟢' : '🔴'} {state}</span>;
}

export default function App() {
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [current, setCurrent] = useState<QueueItem | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [users, setUsers] = useState<UserEntry[]>([]);
  const [nowPlaying, setNowPlaying] = useState<NowPlaying>({ title: '', artist: '' });
  const [spotifyQueue, setSpotifyQueue] = useState<string[]>([]);
  const [status, setStatus] = useState({ tiktok: 'disconnected', extension: 'disconnected' });
  const wsRef = useRef<WebSocket | null>(null);

  const loadInitial = useCallback(async () => {
    try {
      const [q, s, l] = await Promise.all([
        fetch(`${API}/queue`).then((r) => r.json()),
        fetch(`${API}/status`).then((r) => r.json()),
        fetch(`${API}/logs`).then((r) => r.json()),
      ]);
      setQueue(q.queue);
      setCurrent(q.currentTrack);
      setStatus(s);
      setLogs(l);
      loadUsers();
    } catch {
      /* server not up yet */
    }
  }, []);

  const connectWs = useCallback(() => {
    const ws = new WebSocket(WS_URL);
    wsRef.current = ws;
    ws.onopen = () => ws.send(JSON.stringify({ type: 'HELLO_DASHBOARD' }));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      switch (msg.type) {
        case 'QUEUE_UPDATED':
        case 'STATE_SYNC':
          setQueue(msg.payload.queue);
          setCurrent(msg.payload.currentTrack);
          break;
        case 'STATUS_UPDATED':
          setStatus(msg.payload);
          break;
        case 'NOW_PLAYING_UPDATED':
          setNowPlaying(msg.payload);
          break;
        case 'SPOTIFY_QUEUE_UPDATED':
          setSpotifyQueue(msg.payload.tracks);
          break;
        case 'LOG':
          setLogs((prev) => [msg.payload, ...prev].slice(0, 100));
          break;
      }
    };
    ws.onclose = () => setTimeout(connectWs, 3000);
    ws.onerror = () => ws.close();
  }, []);

  useEffect(() => {
    loadInitial();
    connectWs();
    return () => wsRef.current?.close();
  }, [loadInitial, connectWs]);

  const send = (type: string) => wsRef.current?.send(JSON.stringify({ type }));
  const clearQueue = () => send('CLEAR_QUEUE');
  const skip = () => send('SKIP');
  const reconnectTikTok = () => fetch(`${API}/reconnect/tiktok`, { method: 'POST' });
  const reconnectExt = () => alert('Reload the Spotify tab in Brave to reconnect the extension.');
  const pending = queue.filter((q) => q.status === 'pending' || q.status === 'queued');

  const loadUsers = async () => {
    try {
      const u = await fetch(`${API}/users`).then((r) => r.json());
      setUsers(u);
    } catch {}
  };
  const resetCooldown = async (username: string) => {
    await fetch(`${API}/users/${encodeURIComponent(username)}/reset-cooldown`, { method: 'POST' });
    loadUsers();
  };
  const resetAll = async () => {
    await fetch(`${API}/users/all/reset-cooldown`, { method: 'POST' });
    loadUsers();
  };

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 p-6 font-sans">
      <div className="max-w-5xl mx-auto space-y-6">
        <header className="flex items-center justify-between">
          <h1 className="text-2xl font-bold">🎵 TikTok Live Spotify Controller</h1>
          <div className="flex gap-4 text-sm">
            <span>TikTok: <Dot state={status.tiktok} /></span>
            <span>Extension: <Dot state={status.extension} /></span>
          </div>
        </header>

        <section className="bg-neutral-900 rounded-xl p-5">
          <h2 className="text-sm uppercase text-neutral-400 mb-2">Now Playing (Browser)</h2>
          {nowPlaying.title ? (
            <div>
              <div className="text-xl font-semibold">{nowPlaying.title}</div>
              <div className="text-neutral-400">{nowPlaying.artist || 'Unknown artist'}</div>
            </div>
          ) : (
            <div className="text-neutral-500">Nothing playing</div>
          )}
        </section>

        <div className="flex flex-wrap gap-3">
          <button onClick={skip} className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500">Skip Song</button>
          <button onClick={clearQueue} className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500">Clear Queue</button>
          <button onClick={reconnectTikTok} className="px-4 py-2 rounded-lg bg-neutral-700 hover:bg-neutral-600">Reconnect TikTok</button>
          <button onClick={reconnectExt} className="px-4 py-2 rounded-lg bg-neutral-700 hover:bg-neutral-600">Reconnect Extension</button>
          <button onClick={loadInitial} className="px-4 py-2 rounded-lg bg-neutral-700 hover:bg-neutral-600">Refresh</button>
        </div>

        <section className="bg-neutral-900 rounded-xl p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm uppercase text-neutral-400">Users ({users.length})</h2>
            <button onClick={resetAll} className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-sm">Reset All Cooldowns</button>
          </div>
          <div className="space-y-2">
            {users.map((u) => (
              <div key={u.username} className="flex items-center gap-3 text-sm">
                <span className="flex-1">@{u.username}</span>
                <span className={u.cooldownRemaining > 0 ? 'text-yellow-400 w-24' : 'text-green-400 w-24'}>
                  {u.cooldownRemaining > 0 ? `${u.cooldownRemaining}s` : 'ready'}
                </span>
                <button
                  onClick={() => resetCooldown(u.username)}
                  className="px-3 py-1 rounded-lg bg-neutral-700 hover:bg-neutral-600 text-xs"
                >
                  Reset
                </button>
              </div>
            ))}
            {users.length === 0 && <div className="text-neutral-500">No users yet</div>}
          </div>
        </section>

        <div className="grid md:grid-cols-2 gap-6">
          <section className="bg-neutral-900 rounded-xl p-5">
            <h2 className="text-sm uppercase text-neutral-400 mb-3">Queue ({pending.length})</h2>
            <ol className="space-y-2">
              {pending.map((item, i) => (
                <li key={item.id} className="flex gap-3 items-baseline">
                  <span className="text-neutral-500 w-6">{i + 1}.</span>
                  <span className="flex-1">
                    <span className="font-medium">{item.spotifyTitle || item.title}</span>
                    {item.artist && <span className="text-neutral-400"> — {item.artist}</span>}
                    <span className="text-xs text-neutral-500 ml-2">@{item.requestedBy}</span>
                    {item.status === 'queued' && <span className="text-xs text-green-400 ml-2">✓ in Spotify</span>}
                  </span>
                </li>
              ))}
              {pending.length === 0 && <li className="text-neutral-500">Empty</li>}
            </ol>
          </section>

          <section className="bg-neutral-900 rounded-xl p-5">
            <h2 className="text-sm uppercase text-neutral-400 mb-3">Next in Queue (Spotify)</h2>
            <ol className="space-y-2">
              {spotifyQueue.map((t, i) => (
                <li key={i} className="flex gap-3 items-baseline">
                  <span className="text-neutral-500 w-6">{i + 1}.</span>
                  <span className="flex-1 font-medium">{t}</span>
                </li>
              ))}
              {spotifyQueue.length === 0 && <li className="text-neutral-500">Empty</li>}
            </ol>
          </section>


          <section className="bg-neutral-900 rounded-xl p-5">
            <h2 className="text-sm uppercase text-neutral-400 mb-3">Logs</h2>
            <div className="h-80 overflow-y-auto space-y-1 text-sm font-mono">
              {logs.map((l, i) => (
                <div
                  key={l.id ?? i}
                  className={
                    l.type === 'error'
                      ? 'text-red-400'
                      : l.type === 'warning'
                      ? 'text-yellow-400'
                      : 'text-neutral-300'
                  }
                >
                  <span className="text-neutral-600">{new Date(l.createdAt).toLocaleTimeString()} </span>
                  {l.message}
                </div>
              ))}
              {logs.length === 0 && <div className="text-neutral-500">No logs</div>}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
