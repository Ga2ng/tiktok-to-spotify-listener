import { prisma } from './database.js';
import { saveLog } from './logger.js';
import { config } from './config.js';
import type { QueueItem } from '../../packages/shared/src/types.js';

function toItem(row: any): QueueItem {
  return {
    id: row.id,
    title: row.title,
    artist: row.artist,
    spotifyUri: row.spotifyUri,
    spotifyTitle: row.spotifyTitle,
    requestedBy: row.requestedBy,
    createdAt: row.createdAt.toISOString(),
    status: row.status,
  };
}

// Hooks wired by index.ts to avoid circular imports.
export const hooks: {
  onQueueChanged: () => Promise<void> | void;
  playTrack: (item: QueueItem) => Promise<void> | void;
} = {
  onQueueChanged: () => {},
  playTrack: () => {},
};

export async function getAll(): Promise<QueueItem[]> {
  const rows = await prisma.queue.findMany({
    where: { status: { in: ['pending', 'playing', 'queued'] } },
    orderBy: { id: 'asc' },
  });
  return rows.map(toItem);
}

export async function getCurrent(): Promise<QueueItem | null> {
  const row = await prisma.queue.findFirst({ where: { status: 'playing' } });
  return row ? toItem(row) : null;
}

export async function getNext(): Promise<QueueItem | null> {
  const row = await prisma.queue.findFirst({
    where: { status: 'pending' },
    orderBy: { id: 'asc' },
  });
  return row ? toItem(row) : null;
}

export async function count(): Promise<number> {
  return prisma.queue.count({ where: { status: { in: ['pending', 'playing'] } } });
}

export async function isDuplicate(title: string, artist: string | null): Promise<boolean> {
  const row = await prisma.queue.findFirst({
    where: {
      title: { equals: title },
      artist: artist,
      status: { in: ['pending', 'playing', 'queued'] },
    },
  });
  return !!row;
}

export async function add(data: {
  title: string;
  artist: string | null;
  requestedBy: string;
  spotifyUri?: string | null;
  spotifyTitle?: string | null;
}): Promise<QueueItem | null> {
  if ((await count()) >= config.maxQueueSize) {
    await saveLog('Queue Full', 'warning');
    return null;
  }
  const row = await prisma.queue.create({
    data: {
      title: data.title,
      artist: data.artist,
      requestedBy: data.requestedBy,
      spotifyUri: data.spotifyUri ?? null,
      spotifyTitle: data.spotifyTitle ?? null,
      status: 'pending',
    },
  });
  const item = toItem(row);
  await saveLog(`Queued: ${item.title}${item.artist ? ' - ' + item.artist : ''} (by @${item.requestedBy})`);
  await hooks.onQueueChanged();
  // Every TikTok request is added to Spotify's queue immediately — Spotify itself
  // decides play order. Always send PLAY for THIS item (no play-one-at-a-time
  // gating, which would leave later requests stuck when one is "playing").
  await hooks.playTrack(item);
  return item;
}

export async function remove(id: number): Promise<void> {
  await prisma.queue.deleteMany({ where: { id } });
  await hooks.onQueueChanged();
}

export async function clear(): Promise<void> {
  await prisma.queue.deleteMany({ where: { status: { in: ['pending', 'playing'] } } });
  await saveLog('Queue cleared');
  await hooks.onQueueChanged();
}

export async function markPlaying(id: number): Promise<void> {
  await prisma.queue.update({ where: { id }, data: { status: 'playing' } });
  await hooks.onQueueChanged();
}

export async function markDone(id: number): Promise<void> {
  await prisma.queue.update({ where: { id }, data: { status: 'done' } });
  await hooks.onQueueChanged();
}

// If nothing is currently playing, promote next pending and send PLAY.
export async function maybePlayNext(): Promise<void> {
  const current = await getCurrent();
  if (current) return;
  const next = await getNext();
  if (!next) return;
  await markPlaying(next.id);
  const playing = { ...next, status: 'playing' as const };
  await hooks.playTrack(playing);
}

// Called on SONG_FINISHED / skip detection from extension.
export async function onSongFinished(): Promise<void> {
  const current = await getCurrent();
  if (current) await markDone(current.id);
  await maybePlayNext();
}

export async function skip(): Promise<void> {
  const current = await getCurrent();
  if (current) await markDone(current.id);
  await maybePlayNext();
}

// Called when the extension confirms a track was added to Spotify's queue.
// Marks the most recent pending item as 'queued' so the dashboard shows it.
export async function markQueued(title: string): Promise<void> {
  const row = await prisma.queue.findFirst({
    where: { title: { equals: title }, status: 'pending' },
    orderBy: { id: 'desc' },
  });
  if (row) {
    await prisma.queue.update({ where: { id: row.id }, data: { status: 'queued' } });
    await hooks.onQueueChanged();
  }
}

// On startup: any 'playing' item is reset to pending so it re-plays cleanly.
export async function resumeOnStartup(): Promise<void> {
  await prisma.queue.updateMany({ where: { status: 'playing' }, data: { status: 'pending' } });
  const pending = await count();
  if (pending > 0) await saveLog(`Resumed ${pending} pending queue item(s)`);
}
