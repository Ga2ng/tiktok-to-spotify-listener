import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocketPlugin from '@fastify/websocket';
import { config } from './config.js';
import { registerRoutes } from './routes.js';
import { initWs, handleConnection } from './websocket.js';
import { initDatabase } from './database.js';
import { startSpotifyWorker } from './spotify-worker.js';
import { startListener } from './listener.js';
import * as queue from './queue.js';
import { WS_PATH } from '../../packages/shared/src/constants.js';

async function main() {
  const app = Fastify({ logger: false });

  await initDatabase();

  await app.register(cors, { origin: true });
  await app.register(websocketPlugin);

  await registerRoutes(app);

  app.register(async (instance) => {
    instance.get(WS_PATH, { websocket: true }, (socket) => {
      handleConnection(socket as any);
    });
  });

  initWs();

  await app.listen({ port: config.port, host: '0.0.0.0' });

  console.log('🎵 TikTok Live Spotify Controller');
  console.log(`✅ Backend: http://localhost:${config.port}`);
  console.log(`✅ WebSocket: ws://localhost:${config.port}${WS_PATH}`);
  console.log('✅ SQLite Connected');

  await queue.resumeOnStartup();

  // Launch the Playwright-driven Brave worker (replaces the extension worker tab).
  startSpotifyWorker().catch((e) => console.error('Spotify worker:', e));

  await startListener();

  console.log('🌐 Spotify worker: Chromium launching via Playwright...');
  console.log('✅ Dashboard: http://localhost:5173');
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
