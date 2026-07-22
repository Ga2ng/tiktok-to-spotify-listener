import type { FastifyInstance } from 'fastify';
import * as queue from './queue.js';
import { getRecentLogs, saveLog } from './logger.js';
import { prisma } from './database.js';
import { config } from './config.js';
import { status } from './websocket.js';
import { reconnectTikTok } from './listener.js';

export async function registerRoutes(app: FastifyInstance) {
  app.get('/queue', async () => {
    const [q, current] = await Promise.all([queue.getAll(), queue.getCurrent()]);
    return { queue: q, currentTrack: current };
  });

  app.post('/queue', async (req, reply) => {
    const body = req.body as { title?: string; artist?: string; requestedBy?: string };
    if (!body?.title) return reply.code(400).send({ error: 'title required' });
    const item = await queue.add({
      title: body.title,
      artist: body.artist ?? null,
      requestedBy: body.requestedBy || 'dashboard',
    });
    if (!item) return reply.code(409).send({ error: 'queue full' });
    return item;
  });

  app.delete('/queue/:id', async (req) => {
    const { id } = req.params as { id: string };
    await queue.remove(Number(id));
    return { ok: true };
  });

  app.delete('/queue', async () => {
    await queue.clear();
    return { ok: true };
  });

  app.get('/status', async () => {
    return { tiktok: status.tiktok, extension: status.extension };
  });

  // List registered users with remaining cooldown (seconds).
  app.get('/users', async () => {
    const users = await prisma.user.findMany({ orderBy: { username: 'asc' } });
    const now = Date.now();
    return users.map((u: any) => {
      const elapsed = now - u.lastRequest.getTime();
      const remaining = Math.max(0, Math.ceil((config.cooldownMs - elapsed) / 1000));
      return { username: u.username, cooldownRemaining: remaining };
    });
  });

  // Reset cooldown for one user (or all with ?all=1).
  app.post('/users/:username/reset-cooldown', async (req, reply) => {
    const { username } = req.params as { username: string };
    if (username === '*' || username === 'all') {
      await prisma.user.updateMany({ data: { lastRequest: new Date(0) } });
      await saveLog('Cooldown reset for ALL users');
      return { ok: true, reset: 'all' };
    }
    const u = await prisma.user.findUnique({ where: { username } });
    if (!u) return reply.code(404).send({ error: 'user not found' });
    await prisma.user.update({ where: { username }, data: { lastRequest: new Date(0) } });
    await saveLog(`Cooldown reset: @${username}`);
    return { ok: true, username };
  });

  app.get('/logs', async () => {
    const logs = await getRecentLogs(100);
    return logs.map((l) => ({
      id: l.id,
      message: l.message,
      type: l.type,
      createdAt: l.createdAt.toISOString(),
    }));
  });

  app.post('/reconnect/tiktok', async () => {
    reconnectTikTok().catch(() => {});
    return { ok: true };
  });
}
