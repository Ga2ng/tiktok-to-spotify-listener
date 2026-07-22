# SKILLS.md — Agent Implementation Guide

## Instruksi

Baca `PRD.md` dulu. SKILLS.md ini adalah referensi teknis pelengkap. Ikuti Implementation Order di PRD Section 25.

---

## Rules

1. Baca PRD.md sebelum coding
2. Ikuti phase order — jangan loncat
3. TypeScript untuk SEMUA code
4. Shared types di `packages/shared/` — dipakai backend, extension, dashboard
5. Jangan buat fitur yang tidak ada di PRD
6. Backend = single source of truth
7. Extension TIDAK BOLEH punya business logic
8. 1 file per concern di server (BUKAN subfolder per modul)
9. Jangan over-abstract. Ini MVP.

---

## Tech Stack

| Layer | Package |
|-------|---------|
| Backend | `fastify`, `@fastify/cors`, `@fastify/websocket` |
| ORM | `prisma`, `@prisma/client` |
| Database | SQLite (via Prisma) |
| TikTok | `tiktok-live-connector` |
| Dashboard | `react`, `vite`, `tailwindcss` |
| Extension Build | `esbuild` |
| Config | `dotenv` |
| Language | TypeScript (semua layer) |

---

## .env

```env
TIKTOK_USERNAME=nama_akun_tiktok
PORT=9696
COOLDOWN_SECONDS=300
MAX_QUEUE_SIZE=50
MAX_COMMENT_LENGTH=150
```

---

## Prisma Schema

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "sqlite"
  url      = "file:./dev.db"
}

model Queue {
  id           Int      @id @default(autoincrement())
  title        String
  artist       String?
  spotifyUri   String?  @map("spotify_uri")
  spotifyTitle String?  @map("spotify_title")
  requestedBy  String   @map("requested_by")
  createdAt    DateTime @default(now()) @map("created_at")
  status       String   @default("pending")

  @@map("queue")
}

model User {
  username    String   @id @unique
  lastRequest DateTime @map("last_request")

  @@map("users")
}

model Log {
  id        Int      @id @default(autoincrement())
  message   String
  type      String   @default("info")
  createdAt DateTime @default(now()) @map("created_at")

  @@map("logs")
}
```

---

## Extension Manifest (Manifest V3)

```json
{
  "manifest_version": 3,
  "name": "TikTok Live Spotify Controller",
  "version": "1.0.0",
  "description": "Controls Spotify Web Player from TikTok Live comments",
  "permissions": ["storage"],
  "host_permissions": [
    "https://open.spotify.com/*",
    "https://api.spotify.com/*"
  ],
  "background": {
    "service_worker": "dist/background.js"
  },
  "content_scripts": [
    {
      "matches": ["https://open.spotify.com/*"],
      "js": ["dist/content.js"],
      "run_at": "document_idle"
    }
  ]
}
```

> **Penting:** `host_permissions` harus include `api.spotify.com` karena content script akan memanggil Spotify Web API. Tidak perlu popup — extension headless.

---

## Shared Types

```typescript
// packages/shared/src/types.ts

export interface SongRequest {
  title: string;
  artist: string | null;
  requestedBy: string;
}

export interface QueueItem {
  id: number;
  title: string;
  artist: string | null;
  spotifyUri: string | null;
  spotifyTitle: string | null;
  requestedBy: string;
  createdAt: string;
  status: 'pending' | 'playing' | 'done';
}

export interface SystemStatus {
  tiktok: 'connected' | 'disconnected' | 'waiting';
  extension: 'connected' | 'disconnected' | 'waiting';
}

export interface LogEntry {
  id: number;
  message: string;
  type: 'info' | 'error' | 'warning';
  createdAt: string;
}
```

---

## WebSocket Events & Payloads

```typescript
// packages/shared/src/events.ts

// Server → Extension
export interface PlayPayload {
  spotifyUri: string;
  title: string;
  artist: string | null;
}

export interface StateSyncPayload {
  currentTrack: import('./types').QueueItem | null;
  queue: import('./types').QueueItem[];
}

// Extension → Server
export interface PlayingPayload {
  spotifyUri: string;
  title: string;
}

export interface SongFinishedPayload {
  spotifyUri: string;
}

export interface ErrorPayload {
  message: string;
}

// Server → Dashboard
export interface QueueUpdatedPayload {
  queue: import('./types').QueueItem[];
  currentTrack: import('./types').QueueItem | null;
}

export interface StatusUpdatedPayload {
  tiktok: string;
  extension: string;
}

export interface LogPayload {
  message: string;
  type: string;
  createdAt: string;
}

// Generic WebSocket message shape
export interface WsMessage<T = unknown> {
  type: string;
  payload?: T;
}

// Event name constants
export const WS_EVENTS = {
  // Server → Extension
  PLAY: 'PLAY',
  NEXT: 'NEXT',
  PING: 'PING',
  STATE_SYNC: 'STATE_SYNC',

  // Extension → Server
  READY: 'READY',
  PLAYING: 'PLAYING',
  SONG_FINISHED: 'SONG_FINISHED',
  ERROR: 'ERROR',

  // Server → Dashboard
  QUEUE_UPDATED: 'QUEUE_UPDATED',
  STATUS_UPDATED: 'STATUS_UPDATED',
  LOG: 'LOG',

  // Dashboard → Server
  SKIP: 'SKIP',
  CLEAR_QUEUE: 'CLEAR_QUEUE',
} as const;
```

---

## Constants

```typescript
// packages/shared/src/constants.ts

export const DEFAULT_PORT = 9696;
export const WS_PATH = '/ws';
export const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;
export const DEFAULT_MAX_QUEUE_SIZE = 50;
export const DEFAULT_MAX_COMMENT_LENGTH = 150;
export const COMMAND_PREFIX = '-q';
export const SPOTIFY_API_BASE = 'https://api.spotify.com/v1';
export const SONG_POLL_INTERVAL_MS = 3000;
export const TIKTOK_RECONNECT_INTERVAL_MS = 10000;
export const PING_INTERVAL_MS = 30000;
```

---

## Extension: Cara Ambil Spotify Token

Content script berjalan di `open.spotify.com`. Cara ambil access token:

```typescript
// Pendekatan 1: dari localStorage (paling reliable)
function getSpotifyToken(): string | null {
  // Spotify Web Player menyimpan token di localStorage
  // Key bisa berupa variasi, coba beberapa:
  const keys = Object.keys(localStorage);
  for (const key of keys) {
    try {
      const val = JSON.parse(localStorage.getItem(key) || '');
      if (val?.accessToken) return val.accessToken;
    } catch { /* skip */ }
  }
  return null;
}

// Pendekatan 2: intercept dari window.__spotify (jika ada)
// Pendekatan 3: dari cookie sp_t atau sp_dc
```

> **Catatan:** Token dari Spotify Web Player biasanya valid 1 jam. Spotify Web auto-refresh. Jika 401 dari API → ambil token ulang. Jika tetap gagal → kirim ERROR ke server.

---

## Extension: Polling Song Finished

```typescript
let lastTrackUri: string | null = null;
let wasPlaying = false;

async function pollCurrentTrack(token: string) {
  const res = await fetch(`${SPOTIFY_API_BASE}/me/player/currently-playing`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  
  if (res.status === 204) {
    // Tidak ada yang diputar
    if (wasPlaying && lastTrackUri) {
      sendToServer({ type: 'SONG_FINISHED', payload: { spotifyUri: lastTrackUri } });
      wasPlaying = false;
    }
    return;
  }

  const data = await res.json();
  const isPlaying = data.is_playing;
  const progress = data.progress_ms;
  const duration = data.item?.duration_ms;
  const currentUri = data.item?.uri;

  // Lagu selesai: sedang playing, progress mendekati duration
  if (wasPlaying && !isPlaying && duration && (duration - progress) < 3000) {
    sendToServer({ type: 'SONG_FINISHED', payload: { spotifyUri: lastTrackUri! } });
  }

  wasPlaying = isPlaying;
  lastTrackUri = currentUri;
}

// Jalankan polling setiap 3 detik
setInterval(() => pollCurrentTrack(getToken()), 3000);
```

---

## Server: File Structure Guide

| File | Tanggung Jawab | LOC Target |
|------|---------------|------------|
| `index.ts` | Start Fastify, WebSocket, TikTok listener. Wire everything. | ~50 |
| `config.ts` | Load `.env`, export config object | ~15 |
| `database.ts` | `new PrismaClient()` singleton + log helper | ~20 |
| `listener.ts` | Connect ke TikTok, on chat → call parser | ~40 |
| `parser.ts` | Extract `-q title - artist`, validate, cooldown check, duplicate check | ~60 |
| `queue.ts` | add, remove, getCurrent, getAll, clear, markPlaying, markDone, getNext | ~80 |
| `routes.ts` | REST API handlers | ~50 |
| `websocket.ts` | WebSocket server, broadcast, handle incoming events, client tracking | ~80 |
| `logger.ts` | saveLog(message, type), getRecentLogs() | ~20 |

**Total backend: ~400 baris.** Jangan lebih dari ini. Ini MVP.

---

## Implementation Checklist

### Phase 1: Foundation
- [ ] Create root `package.json` dengan npm workspaces
- [ ] Create `.env` dengan `TIKTOK_USERNAME` dan config lain
- [ ] Create `packages/shared/src/types.ts`, `events.ts`, `constants.ts`
- [ ] Create `server/prisma/schema.prisma`
- [ ] Run `npx prisma migrate dev --name init`

### Phase 2: Backend
- [ ] `server/src/config.ts` — load dotenv
- [ ] `server/src/database.ts` — Prisma client
- [ ] `server/src/logger.ts` — log to DB + console
- [ ] `server/src/routes.ts` — REST API (GET/POST/DELETE /queue, GET /status, GET /logs)
- [ ] `server/src/websocket.ts` — WebSocket server, client tracking (extension vs dashboard)
- [ ] `server/src/index.ts` — wire Fastify + WebSocket + CORS
- [ ] Test: `npm run dev` → server starts, API responds

### Phase 3: Listener + Parser
- [ ] `server/src/listener.ts` — connect TikTok, emit chat events
- [ ] `server/src/parser.ts` — parse `-q`, validate, cooldown, duplicate
- [ ] Wire listener → parser → queue di `index.ts`
- [ ] Test: mock comment → verify queue entry in SQLite

### Phase 4: Queue Manager
- [ ] `server/src/queue.ts` — FIFO operations
- [ ] On add → broadcast QUEUE_UPDATED, if nothing playing → send PLAY to extension
- [ ] On SONG_FINISHED from extension → markDone → getNext → send PLAY
- [ ] On server startup → resume pending queue items

### Phase 5: Extension
- [ ] `apps/extension/manifest.json`
- [ ] `apps/extension/src/background.ts` — WebSocket client, relay messages to content script
- [ ] `apps/extension/src/content.ts` — get Spotify token, call Spotify API, poll song status
- [ ] Build with esbuild → `dist/`
- [ ] Test: load in Brave → connect to server → play a song

### Phase 6: Dashboard
- [ ] Init React + Vite + TailwindCSS di `apps/dashboard/`
- [ ] Current song display, queue list, status indicators, log viewer
- [ ] WebSocket client for realtime updates
- [ ] Control buttons (skip, clear, reconnect)

### Phase 7: Integration
- [ ] Full flow: TikTok comment → queue → extension → Spotify plays
- [ ] Test disconnect/reconnect scenarios
- [ ] Test cooldown, duplicate, queue full rejection
- [ ] Verify logs tampil di dashboard

---

## Larangan

- ❌ Jangan buat subfolder per modul di server (cukup flat files)
- ❌ Jangan buat abstraksi atau base class yang tidak perlu
- ❌ Jangan pakai Socket.IO (gunakan native WebSocket)
- ❌ Jangan buat popup UI untuk extension (headless saja)
- ❌ Jangan tambah dependency yang tidak ada di Tech Stack tanpa alasan kuat
- ❌ Jangan buat unit test framework (cukup manual test di Phase 7)
- ❌ Jangan buat Docker/CI/CD setup
