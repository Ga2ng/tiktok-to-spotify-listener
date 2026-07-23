import { PrismaClient } from '@prisma/client';

export const prisma = new PrismaClient();

// SQLite hardening: WAL mode allows concurrent reads during writes, and a
// generous busy_timeout makes writers wait for the lock instead of throwing
// P1008 "Socket timeout" when logs/queue/comments write at the same time.
export async function initDatabase() {
  await prisma.$queryRawUnsafe('PRAGMA journal_mode=WAL;');
  await prisma.$queryRawUnsafe('PRAGMA busy_timeout=10000;');
  await prisma.$queryRawUnsafe('PRAGMA synchronous=NORMAL;');
}
