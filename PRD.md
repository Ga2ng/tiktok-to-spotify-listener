# TikTok Live Spotify Controller — PRD

### Internal Personal Tool | MVP v1.0

---

## 1. Overview

TikTok Live Spotify Controller adalah tools pribadi untuk live streaming di TikTok Live Studio. Sistem membaca komentar TikTok LIVE, memproses command `-q`, lalu mengontrol Spotify Web (`open.spotify.com`) di Brave Browser melalui Brave Browser Extension secara realtime.

Ini **bukan** SaaS atau aplikasi publik. Tools pribadi untuk 1 streamer.

**Target utama:** mudah dijalankan, mudah di-maintain, tidak over engineering, mudah ditambah fitur.

---

## 2. Goals

1. Membaca komentar TikTok LIVE secara realtime
2. Parsing command `-q <judul> - <artist>`
3. Validasi, cooldown, duplicate check di backend
4. Memasukkan request lagu ke queue (FIFO)
5. Mengirim event ke Brave Browser Extension via WebSocket
6. Extension mengambil Spotify access token dari web player, lalu search & play via Spotify Web API
7. Dashboard React untuk monitoring

---

## 3. Non Goals (TIDAK termasuk MVP)

Login, Multi Streamer, OAuth, Cloud, Docker, PostgreSQL, Redis, AI Recommendation, Voting, Donation, Authentication, Admin Panel.

---

## 4. Tech Stack

| Layer | Technology |
|-------|-----------|
| Backend | Node.js + Fastify + TypeScript |
| Database | SQLite + Prisma ORM |
| Realtime | Native WebSocket (`ws` library di backend, native `WebSocket` di client) |
| Extension | Brave Browser Extension, Manifest V3, TypeScript |
| Dashboard | React + Vite + TypeScript + TailwindCSS |
| TikTok | `tiktok-live-connector` |
| Spotify | Spotify Web API (access token diambil dari Spotify Web Player session di Brave) |

---

## 5. Cara Extension Mengontrol Spotify (PENTING)

Extension **TIDAK** menggunakan DOM manipulation. Terlalu fragile.

**Mekanisme yang digunakan:**

1. Content script berjalan di `open.spotify.com/*`
2. Content script mengambil **Spotify access token** dari cookie/localStorage/`document.cookie` yang sudah tersedia karena user login di Spotify Web
3. Dengan access token tersebut, extension memanggil **Spotify Web API** langsung:

| Aksi | Spotify Web API Endpoint |
|------|------------------------|
| Search lagu | `GET https://api.spotify.com/v1/search?q={query}&type=track&limit=1` |
| Play lagu | `PUT https://api.spotify.com/v1/me/player/play` dengan body `{ uris: ["spotify:track:xxx"] }` |
| Skip/Next | `POST https://api.spotify.com/v1/me/player/next` |
| Cek sedang playing | `GET https://api.spotify.com/v1/me/player/currently-playing` |
| Cek playback state | `GET https://api.spotify.com/v1/me/player` |

**Cara mendapatkan access token:**
- Spotify Web Player menyimpan token di `localStorage` atau di cookies sesi
- Content script bisa membaca ini karena berjalan di domain `open.spotify.com`
- Token ini auto-refresh oleh Spotify Web Player sendiri
- Jika token expired/gagal → extension kirim event `ERROR` ke server → log error

**Keuntungan pendekatan ini:**
- Tidak perlu OAuth flow sendiri (Non Goal)
- Tidak perlu DOM selector yang bisa berubah kapan saja
- Spotify Web API stabil dan terdokumentasi
- Code lebih simple dan reliable

---

## 6. Deteksi Lagu Selesai (PENTING)

Extension harus mendeteksi ketika lagu selesai diputar, agar queue bisa maju ke lagu berikutnya.

**Mekanisme:**
1. Extension melakukan **polling** `GET /v1/me/player/currently-playing` setiap **3 detik**
2. Jika `is_playing` berubah dari `true` ke `false` DAN `progress_ms` mendekati `duration_ms` (selisih < 3 detik) → lagu dianggap selesai
3. Extension mengirim event `SONG_FINISHED` ke server via WebSocket
4. Server menerima → update status queue item jadi `done` → ambil queue berikutnya → kirim `PLAY` ke extension

**Edge case:**
- User manual pause di Spotify → `is_playing` = false tapi `progress_ms` jauh dari `duration_ms` → **JANGAN** anggap selesai
- User manual skip di Spotify → track berubah tapi bukan dari queue kita → **ignore**, tunggu sampai track dari queue kita selesai

---

## 7. Configuration

Semua config disimpan di file `.env` di root project:

```env
TIKTOK_USERNAME=nama_akun_tiktok
PORT=9696
COOLDOWN_SECONDS=300
MAX_QUEUE_SIZE=50
MAX_COMMENT_LENGTH=150
```

**PENTING:** `TIKTOK_USERNAME` wajib diisi. Ini adalah username TikTok yang sedang live dan ingin di-listen komentarnya.

---

## 8. Architecture Flow

```
TikTok LIVE Comment
  ↓
Comment Listener (tiktok-live-connector, target: TIKTOK_USERNAME dari .env)
  ↓
Parser (extract: -q <title> - <artist>)
  ↓
Validation (kosong? > 150 char?)
  ↓
Cooldown Check (1 request/user/5 menit, cek di SQLite users table)
  ↓
Duplicate Check (title+artist sudah ada di queue dengan status pending/playing?)
  ↓
Save ke SQLite (queue table, status: pending)
  ↓
Broadcast QUEUE_UPDATED ke semua WebSocket client
  ↓
Jika tidak ada lagu yang sedang playing → kirim PLAY ke extension
  ↓
Extension: search lagu via Spotify Web API → play
  ↓
Extension: kirim PLAYING ke server (dengan track info)
  ↓
Extension: polling currently-playing setiap 3 detik
  ↓
Lagu selesai → Extension kirim SONG_FINISHED ke server
  ↓
Server: update queue status → done, ambil next → kirim PLAY
```

---

## 9. Folder Structure

```
project-root/
├── .env                      # Config (TIKTOK_USERNAME, PORT, dll)
├── package.json              # npm workspaces root
├── apps/
│   ├── dashboard/            # React + Vite
│   └── extension/            # Brave Browser Extension
├── server/
│   ├── prisma/schema.prisma
│   └── src/
│       ├── index.ts          # Entry: start Fastify, WebSocket, TikTok listener
│       ├── config.ts         # Load .env
│       ├── database.ts       # Prisma client singleton
│       ├── listener.ts       # TikTok comment listener
│       ├── parser.ts         # Command parser
│       ├── queue.ts          # Queue manager (FIFO)
│       ├── routes.ts         # REST API routes
│       ├── websocket.ts      # WebSocket server + broadcast
│       └── logger.ts         # Log to SQLite + console
└── packages/
    └── shared/
        └── src/
            ├── types.ts      # Shared types
            ├── events.ts     # WebSocket event names + payloads
            └── constants.ts  # Shared constants
```

> **Catatan:** Server TIDAK menggunakan subfolder per modul (`listener/`, `parser/`, dll). Cukup 1 file per concern. Ini MVP — jangan over-structure.

---

## 10. Port

| Service | URL |
|---------|-----|
| Backend API | `http://localhost:9696` |
| WebSocket | `ws://localhost:9696/ws` |
| Dashboard (Vite dev) | `http://localhost:5173` |

---

## 11. Commands

### MVP: `-q <judul> - <artist>` atau `-q <judul>`

```
-q Fix - Beeswax     → search "Fix Beeswax", fallback "Fix"
-q Never Meant       → search "Never Meant"
```

### Future (TIDAK dikerjakan): `-skip`, `-help`, `-now`, `-pause`, `-next`

---

## 12. Queue Rules

- **FIFO** (First In, First Out)
- Max queue size: **50** (configurable via `.env`)
- Jika queue penuh → reject request, log "Queue Full"
- Ketika lagu selesai → status `done` → lagu berikutnya (status `pending`) → status `playing` → kirim PLAY

---

## 13. Cooldown

- 1 request per user per **5 menit** (configurable via `.env`)
- Tracked di SQLite `users` table: `username` + `last_request`
- Jika belum 5 menit → reject, log "Cooldown: @username (Xs remaining)"

---

## 14. Duplicate Rule

Jika lagu dengan `title + artist` yang sama sudah ada di queue (status `pending` atau `playing`) → reject, log "Duplicate: title by artist".

---

## 15. Validation

| Cek | Aksi |
|-----|------|
| `-q` tanpa isi | ❌ Ignore |
| `-q Fix` (tanpa artist) | ✅ Search judul saja |
| Komentar > 150 char | ❌ Ignore |
| Queue penuh (≥ 50) | ❌ Reject + log |

---

## 16. Search Logic

1. Search `title + artist` → `GET /v1/search?q=Fix+Beeswax&type=track&limit=1`
2. Tidak ditemukan → fallback search `title` saja
3. Tetap tidak ditemukan → log "Song Not Found: query"

Hasil search disimpan ke queue: tambah field `spotify_uri` dan `spotify_title` (nama resmi dari Spotify).

---

## 17. Extension Rules

- Extension **HANYA** menerima event dan mengontrol Spotify via API
- **TIDAK BOLEH** punya business logic / mengelola queue
- Semua logic ada di backend
- Saat pertama connect/reconnect → extension kirim `READY` → server kirim state terkini (current playing + queue)

---

## 18. Dashboard

Monitoring only. Menampilkan:
- Current Song (judul, artist, requested by)
- Queue list (dengan nomor urut)
- Connection Status (TikTok: 🟢/🔴, Extension: 🟢/🔴)
- Logs (realtime, scrollable)

**Kontrol buttons:**
- Refresh Queue, Clear Queue, Skip Song, Reconnect Extension, Reconnect TikTok

---

## 19. REST API

| Method | Endpoint | Deskripsi |
|--------|----------|-----------|
| `GET` | `/queue` | Semua queue (status pending + playing) |
| `POST` | `/queue` | Manual add lagu (dari dashboard) |
| `DELETE` | `/queue/:id` | Hapus 1 queue item |
| `DELETE` | `/queue` | Clear semua queue |
| `GET` | `/status` | Status koneksi TikTok, Extension |
| `GET` | `/logs` | Semua logs (limit 100, terbaru dulu) |

---

## 20. WebSocket Events + Payload

### Server → Extension

| Event | Payload | Kapan |
|-------|---------|-------|
| `PLAY` | `{ spotifyUri: string, title: string, artist: string }` | Ada lagu baru untuk diputar |
| `NEXT` | `{}` | Skip lagu (dari dashboard) |
| `PING` | `{}` | Health check setiap 30 detik |
| `STATE_SYNC` | `{ currentTrack: QueueItem \| null, queue: QueueItem[] }` | Saat extension reconnect / pertama connect |

### Extension → Server

| Event | Payload | Kapan |
|-------|---------|-------|
| `READY` | `{}` | Extension siap (pertama connect / reconnect) |
| `PLAYING` | `{ spotifyUri: string, title: string }` | Lagu berhasil diputar |
| `SONG_FINISHED` | `{ spotifyUri: string }` | Lagu selesai diputar |
| `ERROR` | `{ message: string }` | Error (token expired, Spotify not open, dll) |

### Server → Dashboard

| Event | Payload | Kapan |
|-------|---------|-------|
| `QUEUE_UPDATED` | `{ queue: QueueItem[], currentTrack: QueueItem \| null }` | Queue berubah |
| `STATUS_UPDATED` | `{ tiktok: string, extension: string }` | Status koneksi berubah |
| `LOG` | `{ message: string, type: string, createdAt: string }` | Log baru masuk |

### Dashboard → Server

| Event | Payload | Kapan |
|-------|---------|-------|
| `SKIP` | `{}` | User klik Skip Song |
| `CLEAR_QUEUE` | `{}` | User klik Clear Queue |

---

## 21. SQLite Tables

### queue
| Column | Type | Note |
|--------|------|------|
| id | Int PK autoincrement | |
| title | String | Judul lagu |
| artist | String? | Nullable |
| spotify_uri | String? | URI track dari Spotify search result |
| spotify_title | String? | Nama official dari Spotify |
| requested_by | String | TikTok username |
| created_at | DateTime | Default now() |
| status | String | `pending` / `playing` / `done` |

### users
| Column | Type | Note |
|--------|------|------|
| username | String PK | TikTok username |
| last_request | DateTime | Untuk cooldown check |

### logs
| Column | Type | Note |
|--------|------|------|
| id | Int PK autoincrement | |
| message | String | |
| type | String | `info` / `error` / `warning` |
| created_at | DateTime | Default now() |

---

## 22. Error Handling

| Kondisi | Behavior |
|---------|----------|
| Spotify Web tidak terbuka | Extension kirim ERROR, server log, queue tetap jalan. Retry saat PLAY berikutnya. |
| Extension disconnect | Server log, status update. Extension auto-reconnect + kirim READY → server kirim STATE_SYNC. |
| TikTok disconnect | Retry setiap 10 detik. Log setiap attempt. |
| Spotify token expired | Extension detect dari API 401 → kirim ERROR → log "Token Expired, refresh Spotify Web page" |
| Queue penuh | Reject request, log "Queue Full" |
| Server restart | Pada startup, load queue items dengan status `pending`/`playing` dari SQLite. Resume queue. |

---

## 23. Startup

```bash
npm install
npm run dev
```

Output:
```
🎵 TikTok Live Spotify Controller
✅ Backend: http://localhost:9696
✅ WebSocket: ws://localhost:9696/ws
✅ SQLite Connected
⏳ TikTok: Connecting to @username...
⏳ Extension: Waiting...
✅ Dashboard: http://localhost:5173
```

---

## 24. Design Principles

1. **Simple** — Tidak ada over engineering. 1 file per concern. Tidak ada abstraksi berlapis.
2. **Backend = Source of Truth** — Semua logic di backend.
3. **Extension = Dumb Client** — Terima event, panggil Spotify API, report status. Selesai.
4. **Dashboard = Monitor** — Tampilkan data, kirim command sederhana.
5. **Type Safe** — Shared types di `packages/shared/`.
6. **Validate Early** — Reject di parser/validation, sebelum masuk queue.

---

## 25. Implementation Order

1. **Phase 1: Foundation** — Monorepo, `.env`, shared types/events/constants, Prisma schema + migrate
2. **Phase 2: Backend** — Fastify, SQLite, REST API, WebSocket server, logger
3. **Phase 3: Listener + Parser** — TikTok listener, command parser, validation, cooldown, duplicate check
4. **Phase 4: Queue** — FIFO manager, auto-play next, broadcast events
5. **Phase 5: Extension** — Manifest V3, background (WebSocket client), content script (Spotify token + API calls), polling song finished
6. **Phase 6: Dashboard** — React UI, WebSocket client, monitoring + controls
7. **Phase 7: Test** — Full flow test, error scenarios, reconnection

---

## 26. Future (Post-MVP)

Vote, Skip vote, OBS Overlay, Queue History, Statistics, Moderation, Mobile Dashboard, YouTube/Twitch Listener, Discord Bot.