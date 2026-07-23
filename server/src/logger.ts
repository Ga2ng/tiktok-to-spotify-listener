import { prisma } from './database.js';

type LogType = 'info' | 'error' | 'warning';

// Set by websocket.ts to broadcast new logs to dashboards.
let onLog: ((log: { message: string; type: string; createdAt: string }) => void) | null = null;

export function setLogBroadcaster(fn: typeof onLog) {
  onLog = fn;
}

export async function saveLog(message: string, type: LogType = 'info') {
  const icon = type === 'error' ? '❌' : type === 'warning' ? '⚠️' : 'ℹ️';
  console.log(`${icon} ${message}`);
  // A log line must NEVER crash the server. If SQLite is momentarily locked,
  // still broadcast to dashboards and move on.
  try {
    const log = await prisma.log.create({ data: { message, type } });
    onLog?.({ message: log.message, type: log.type, createdAt: log.createdAt.toISOString() });
    return log;
  } catch {
    onLog?.({ message, type, createdAt: new Date().toISOString() });
    return null;
  }
}

export async function getRecentLogs(limit = 100) {
  return prisma.log.findMany({ orderBy: { createdAt: 'desc' }, take: limit });
}
