export interface SongRequest {
  title: string;
  artist: string | null;
  requestedBy: string;
}

export interface QueueItem {
  id: number;
  title: string;
  artist: string | null;
  spotifyUri: string | null;
  spotifyTitle: string | null;
  requestedBy: string;
  createdAt: string;
  status: 'pending' | 'playing' | 'done';
}

export interface SystemStatus {
  tiktok: 'connected' | 'disconnected' | 'waiting';
  extension: 'connected' | 'disconnected' | 'waiting';
}

export interface LogEntry {
  id: number;
  message: string;
  type: 'info' | 'error' | 'warning';
  createdAt: string;
}
