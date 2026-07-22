import { config as loadEnv } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// .env lives at the PROJECT ROOT (two levels up from server/src).
const here = dirname(fileURLToPath(import.meta.url));
loadEnv({ path: resolve(here, '../../.env') });

export const config = {
  tiktokUsername: process.env.TIKTOK_USERNAME || '',
  port: Number(process.env.PORT) || 9696,
  cooldownMs: (Number(process.env.COOLDOWN_SECONDS) || 300) * 1000,
  maxQueueSize: Number(process.env.MAX_QUEUE_SIZE) || 50,
  maxCommentLength: Number(process.env.MAX_COMMENT_LENGTH) || 150,
};
