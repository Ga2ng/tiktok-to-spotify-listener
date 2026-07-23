import { config } from './config.js';
import { prisma } from './database.js';
import { saveLog } from './logger.js';
import * as queue from './queue.js';

// Parse "-q <title> - <artist>" or "-q <title>". Returns null if not a valid command.
export function parseCommand(comment: string): { title: string; artist: string | null } | null {
  const trimmed = comment.trim();
  if (!trimmed.toLowerCase().startsWith('-q')) return null;

  const rest = trimmed.slice(2).trim();
  if (!rest) return null;

  const dashIdx = rest.indexOf(' - ');
  if (dashIdx >= 0) {
    const title = rest.slice(0, dashIdx).trim();
    const artist = rest.slice(dashIdx + 3).trim();
    if (!title) return null;
    return { title, artist: artist || null };
  }
  return { title: rest, artist: null };
}

// ---- Anti-spam guards (in-memory, independent of the resettable cooldown) ----
// Even when an admin resets a user's cooldown, these still protect the system
// from floods (bursts of up to ~5 req/s were observed).
const FLOOD_WINDOW_MS = 3000;        // min gap between commands per user
const GLOBAL_MAX_PER_10S = 10;       // hard cap of accepted commands per 10s
const lastCommandAt = new Map<string, number>();   // username -> last accepted ts
const recentAccepts: number[] = [];                // timestamps of accepted commands

function floodBlocked(username: string, now: number): string | null {
  // Per-user: 1 command per FLOOD_WINDOW_MS no matter what.
  const last = lastCommandAt.get(username) ?? 0;
  if (now - last < FLOOD_WINDOW_MS) return `flood guard: @${username} too fast`;
  // Global: cap accepted commands in a sliding 10s window.
  while (recentAccepts.length && now - recentAccepts[0] > 10_000) recentAccepts.shift();
  if (recentAccepts.length >= GLOBAL_MAX_PER_10S) return 'flood guard: global rate cap reached';
  return null;
}

function floodAccept(username: string, now: number) {
  lastCommandAt.set(username, now);
  recentAccepts.push(now);
  // Keep the map from growing forever.
  if (lastCommandAt.size > 500) {
    const cutoff = now - 60_000;
    for (const [u, t] of lastCommandAt) if (t < cutoff) lastCommandAt.delete(u);
  }
}

// Full pipeline: validate, flood guard, cooldown, duplicate, then add to queue.
export async function processComment(username: string, comment: string): Promise<void> {
  if (!comment) return;
  if (comment.length > config.maxCommentLength) {
    await saveLog(`Skipped (too long): @${username}: ${comment}`, 'warning');
    return;
  }

  const trimmed = comment.trim();
  if (!trimmed.toLowerCase().startsWith('-q')) return; // not a command, ignore silently

  const parsed = parseCommand(comment);
  if (!parsed) {
    await saveLog(`Invalid format: @${username}: ${comment}`, 'error');
    return;
  }

  const now = Date.now();

  // Flood guard — cheap in-memory checks BEFORE any DB access, so spam bursts
  // never even touch SQLite.
  const blocked = floodBlocked(username, now);
  if (blocked) {
    console.log(`🛡️ ${blocked}`); // console only: don't spam the DB/dashboard log
    return;
  }

  // Cooldown check.
  const user = await prisma.user.findUnique({ where: { username } });
  if (user) {
    const elapsed = now - user.lastRequest.getTime();
    if (elapsed < config.cooldownMs) {
      const remaining = Math.ceil((config.cooldownMs - elapsed) / 1000);
      await saveLog(`Cooldown: @${username} (${remaining}s remaining)`, 'warning');
      return;
    }
  }

  // Duplicate check.
  if (await queue.isDuplicate(parsed.title, parsed.artist)) {
    await saveLog(`Duplicate: ${parsed.title}${parsed.artist ? ' by ' + parsed.artist : ''}`, 'warning');
    return;
  }

  const item = await queue.add({
    title: parsed.title,
    artist: parsed.artist,
    requestedBy: username,
  });

  if (item) {
    floodAccept(username, now);
    await saveLog(`Queued: ${parsed.title}${parsed.artist ? ' - ' + parsed.artist : ''} (by @${username})`);
    await prisma.user.upsert({
      where: { username },
      update: { lastRequest: new Date(now) },
      create: { username, lastRequest: new Date(now) },
    });
  } else {
    await saveLog(`Queue full: ${parsed.title} (by @${username})`, 'warning');
  }
}
