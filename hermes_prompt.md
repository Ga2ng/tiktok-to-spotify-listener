# Final Hermes Prompt

Copy-paste prompt di bawah ini **sebagai 1 pesan** ke Hermes agent:

---

```
Kamu akan membangun project "TikTok Live Spotify Controller" dari NOL di directory ini. Baca PRD.md dan SKILLS.md terlebih dahulu, lalu LANGSUNG eksekusi semua phase tanpa berhenti bertanya.

JANGAN tanya apapun. JANGAN minta approval. Langsung kerjakan dari Phase 1 sampai Phase 7.

---

PHASE 1 — FOUNDATION

1. Buat root package.json dengan npm workspaces:
   ```json
   {
     "name": "tiktok-live-spotify-controller",
     "private": true,
     "workspaces": ["packages/*", "server", "apps/*"]
   }
   ```

2. Buat file .env di root:
   ```
   TIKTOK_USERNAME=your_tiktok_username
   PORT=9696
   COOLDOWN_SECONDS=300
   MAX_QUEUE_SIZE=50
   MAX_COMMENT_LENGTH=150
   ```

3. Buat packages/shared/ — ikuti SKILLS.md untuk isi types.ts, events.ts, constants.ts. Copy PERSIS dari SKILLS.md.

4. Buat server/prisma/schema.prisma — copy PERSIS dari SKILLS.md.

5. Jalankan:
   ```
   cd server && npm init -y && npm install prisma @prisma/client && npx prisma migrate dev --name init
   ```

---

PHASE 2 — BACKEND

Buat semua file server sesuai SKILLS.md "Server: File Structure Guide". File-file:
- server/src/config.ts
- server/src/database.ts
- server/src/logger.ts
- server/src/routes.ts
- server/src/websocket.ts
- server/src/queue.ts
- server/src/index.ts

Install dependencies:
```
cd server && npm install fastify @fastify/cors @fastify/websocket ws dotenv && npm install -D typescript @types/node @types/ws tsx
```

Tambah script di server/package.json:
```json
"scripts": { "dev": "tsx watch src/index.ts" }
```

Test: jalankan `npm run dev` di server/, pastikan server start tanpa error.

---

PHASE 3 — LISTENER + PARSER

Buat:
- server/src/listener.ts — gunakan tiktok-live-connector, connect ke TIKTOK_USERNAME dari .env
- server/src/parser.ts — parse -q command, validate, cooldown check, duplicate check

Install: `cd server && npm install tiktok-live-connector`

Wire listener → parser → queue di index.ts.

---

PHASE 4 — QUEUE MANAGER

Update server/src/queue.ts dengan logic lengkap:
- add, remove, getCurrent, getAll, clear, markPlaying, markDone, getNext
- On add: broadcast QUEUE_UPDATED, jika tidak ada yang playing → kirim PLAY ke extension
- On SONG_FINISHED dari extension: markDone → getNext → kirim PLAY
- On startup: resume pending items dari SQLite

---

PHASE 5 — BRAVE BROWSER EXTENSION

Buat apps/extension/ dengan struktur:
- manifest.json — copy dari SKILLS.md (include api.spotify.com di host_permissions)
- src/background.ts — WebSocket client, relay messages ke content script via chrome.tabs.sendMessage
- src/content.ts — ambil Spotify access token dari localStorage, panggil Spotify Web API (search, play, next), polling currently-playing tiap 3 detik untuk detect song finished

Install & build:
```
cd apps/extension && npm init -y && npm install -D esbuild typescript
```

Tambah build script yang compile src/*.ts → dist/*.js menggunakan esbuild.

---

PHASE 6 — DASHBOARD

```
cd apps/dashboard && npm create vite@latest ./ -- --template react-ts && npm install && npm install -D tailwindcss @tailwindcss/vite
```

Buat dashboard dengan:
- Current song display (judul, artist, requested by)
- Queue list dengan nomor urut
- Status indicators (TikTok 🟢/🔴, Extension 🟢/🔴)
- Log viewer (scrollable, realtime)
- Control buttons: Skip Song, Clear Queue, Reconnect TikTok, Reconnect Extension
- WebSocket client untuk realtime updates

---

PHASE 7 — INTEGRATION

- Pastikan semua file terhubung
- Tambah root package.json scripts:
  ```json
  "scripts": {
    "dev": "npm run dev --workspace=server",
    "dev:dashboard": "npm run dev --workspace=apps/dashboard",
    "build:extension": "npm run build --workspace=apps/extension"
  }
  ```
- Verifikasi `npm run dev` di root berjalan tanpa error

---

RULES KETAT:
- SEMUA code TypeScript
- Backend = single source of truth, semua business logic di situ
- Extension TIDAK BOLEH punya business logic
- Extension TIDAK pakai DOM manipulation — gunakan Spotify Web API
- 1 file per concern di server (flat, BUKAN subfolder)
- Ikuti shared types/events/constants dari packages/shared PERSIS
- WebSocket message format: { type: string, payload: any }
- JANGAN buat fitur yang tidak ada di PRD
- JANGAN over-engineer, ini MVP
- JANGAN berhenti di tengah — selesaikan semua phase

Mulai sekarang. Phase 1.
```
