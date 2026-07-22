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

// Full pipeline: validate, cooldown, duplicate, then add to queue.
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

  // Cooldown check.
  const user = await prisma.user.findUnique({ where: { username } });
  const now = Date.now();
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
