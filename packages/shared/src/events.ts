// Server → Extension
export interface PlayPayload {
  spotifyUri: string;
  title: string;
  artist: string | null;
}

export interface StateSyncPayload {
  currentTrack: import('./types').QueueItem | null;
  queue: import('./types').QueueItem[];
}

// Extension → Server
export interface PlayingPayload {
  spotifyUri: string;
  title: string;
}

export interface SongFinishedPayload {
  spotifyUri: string;
}

export interface ErrorPayload {
  message: string;
}

// Server → Dashboard
export interface QueueUpdatedPayload {
  queue: import('./types').QueueItem[];
  currentTrack: import('./types').QueueItem | null;
}

export interface StatusUpdatedPayload {
  tiktok: string;
  extension: string;
}

export interface LogPayload {
  message: string;
  type: string;
  createdAt: string;
}

// Generic WebSocket message shape
export interface WsMessage<T = unknown> {
  type: string;
  payload?: T;
}

// Event name constants
export const WS_EVENTS = {
  // Server → Extension
  PLAY: 'PLAY',
  NEXT: 'NEXT',
  PING: 'PING',
  STATE_SYNC: 'STATE_SYNC',

  // Extension → Server
  READY: 'READY',
  PLAYING: 'PLAYING',
  SONG_FINISHED: 'SONG_FINISHED',
  ADDED_TO_QUEUE: 'ADDED_TO_QUEUE',
  NOW_PLAYING: 'NOW_PLAYING',
  SPOTIFY_QUEUE: 'SPOTIFY_QUEUE',
  ERROR: 'ERROR',

  // Server → Dashboard
  QUEUE_UPDATED: 'QUEUE_UPDATED',
  STATUS_UPDATED: 'STATUS_UPDATED',
  NOW_PLAYING_UPDATED: 'NOW_PLAYING_UPDATED',
  LOG: 'LOG',

  // Dashboard → Server
  SKIP: 'SKIP',
  CLEAR_QUEUE: 'CLEAR_QUEUE',
} as const;
