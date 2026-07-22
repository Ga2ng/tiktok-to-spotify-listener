// Content script on open.spotify.com — PURE DOM automation (no Spotify API, no
// token). On each PLAY request it types into Spotify's own search box (SPA — NO
// page reload), clicks "Add to queue" once. It also reports the real now-playing
// track + the Spotify queue panel every 2s, and tells the server when a queued
// song finishes so it can be removed from the DB. All logs → backend.

const POLL_INTERVAL_MS = 2000;
const SEARCH_INPUT_SEL = 'input[data-testid="search-input"]';

// Titles we already added to Spotify's queue — avoid double-adding.
const processedTitles = new Set<string>();

let lastReportedNowPlaying = '';

function log(message: string, type: 'info' | 'error' | 'warning' = 'info') {
  console.log('[content]', message);
  send({ type: 'LOG', payload: { message, type } });
}
function send(msg: unknown) {
  try {
    if (!chrome.runtime?.id) return;
    chrome.runtime.sendMessage(msg, () => void chrome.runtime.lastError);
  } catch {
    /* extension reloaded — refresh the tab */
  }
}

function q<T extends HTMLElement = HTMLElement>(sel: string): T | null {
  return document.querySelector<T>(sel);
}
function waitFor<T extends HTMLElement = HTMLElement>(sel: string, timeoutMs = 12000): Promise<T | null> {
  return new Promise((resolve) => {
    const hit = q<T>(sel);
    if (hit) return resolve(hit);
    const obs = new MutationObserver(() => {
      const el = q<T>(sel);
      if (el) { obs.disconnect(); resolve(el); }
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(() => { obs.disconnect(); resolve(q<T>(sel)); }, timeoutMs);
  });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function nowPlayingTitle(): string | null {
  const el = q('[data-testid="context-item-info-title"]') || q('[data-testid="now-playing-widget"] a[data-testid="context-item-link"]');
  return el?.textContent?.trim() || null;
}

// Read the Spotify "Next in queue" + "Next up" panel and send it to the server
// so the dashboard shows the real upcoming tracks. Robust: parse every
// div[role="row"] inside #queue-panel and take its first <p> as the title.
function readSpotifyQueue(): string[] {
  const panel = document.querySelector('#queue-panel');
  if (!panel) return [];
  const rows = Array.from(panel.querySelectorAll('div[role="row"]'));
  const titles: string[] = [];
  for (const row of rows) {
    // Skip the "Now playing" row (it has a Pause button, not a Play button).
    const hasPlay = Array.from(row.querySelectorAll('button')).some((b) => /play/i.test(b.getAttribute('aria-label') || b.textContent || ''));
    if (!hasPlay) continue;
    const p = row.querySelector('p');
    const txt = (p?.textContent || '').trim();
    if (txt) titles.push(txt);
  }
  return titles;
}

// Type into Spotify's search box WITHOUT reloading the page (SPA navigation).
async function typeSearch(query: string): Promise<boolean> {
  const input = await waitFor<HTMLInputElement>(SEARCH_INPUT_SEL, 8000);
  if (!input) {
    log('search input not found', 'error');
    return false;
  }
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  if (setter) setter.call(input, query);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(400);
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
  return true;
}

// Right-click the row → Spotify opens its context menu. The simple contextmenu
// dispatch is what actually worked before; no full pointer sequence needed.
function fireContextMenu(el: HTMLElement) {
  const opts = { bubbles: true, cancelable: true, view: window, composed: true, button: 2, buttons: 2, clientX: 150, clientY: 150 } as any;
  el.dispatchEvent(new MouseEvent('contextmenu', opts));
}

// Click a menu item once. A single composed PointerEvent click triggers React's
// handler — do NOT also call native .click() or it fires twice (→ double add).
function clickItem(el: HTMLElement) {
  const target = (el.closest('[role="menuitem"], button, a') as HTMLElement) || el;
  const opts = { bubbles: true, cancelable: true, view: window, composed: true, pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1 } as any;
  target.dispatchEvent(new PointerEvent('click', opts));
}

const findInteractiveByText = (txt: string): HTMLElement | undefined =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"], button, a'))
    .find((el) => {
      const t = (el.textContent || '').trim().toLowerCase();
      return t === txt.toLowerCase() && (el as HTMLElement).offsetParent !== null;
    });

async function clickAddToQueue(row: HTMLElement, label: string): Promise<boolean> {
  // Dedup: never add the same title twice (also guards against double PLAY).
  const key = label.toLowerCase();
  if (processedTitles.has(key)) {
    log(`already queued (skip dup): ${label}`);
    return true;
  }
  processedTitles.add(key);
  row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  await sleep(300);

  // Single path: right-click the row → Spotify context menu → "Add to queue".
  fireContextMenu(row);
  await sleep(800);
  const mi = findInteractiveByText('Add to queue');
  if (mi) {
    clickItem(mi);
    log(`add-to-queue clicked: ${label}`);
    return true;
  }
  // Log what the menu actually contained so we can see the real label.
  const menuItems = Array.from(document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"], [role="menu"] button'))
    .map((m) => (m.textContent || '').trim());
  log(`"Add to queue" not in menu for "${label}". Menu: ${JSON.stringify(menuItems)}`, 'error');
  document.body.click();
  processedTitles.delete(key);
  return false;
}

async function startPlay(query: string, title: string) {
  log(`searching (SPA): ${query}`);
  const ok = await typeSearch(query);
  if (!ok) { send({ type: 'SONG_FINISHED', payload: { spotifyUri: '' } }); return; }
  const row = await waitFor('div[role="row"]:has(a[href^="/track/"])', 12000)
    || (await waitFor('div[role="row"]', 12000));
  if (!row) {
    log(`no results for "${query}"`, 'error');
    send({ type: 'SONG_FINISHED', payload: { spotifyUri: '' } });
    return;
  }
  const added = await clickAddToQueue(row, title);
  if (added) send({ type: 'ADDED_TO_QUEUE', payload: { title } });
}

// Poll now-playing + Spotify's queue panel; report changes; detect a finished
// (played) track so the server removes it from the DB.
function poll() {
  try {
    const np = nowPlayingTitle() || '';
    if (np && np !== lastReportedNowPlaying) {
      lastReportedNowPlaying = np;
      send({ type: 'NOW_PLAYING', payload: { title: np } });
    }
    const spotifyQueue = readSpotifyQueue();
    send({ type: 'SPOTIFY_QUEUE', payload: { tracks: spotifyQueue } });
  } catch (e: any) {
    send({ type: 'ERROR', payload: { message: `poll failed: ${e?.message ?? e}` } });
  }
}

chrome.runtime.onMessage.addListener((msg: { type: string; payload?: any }) => {
  if (!msg || typeof msg.type !== 'string') return;
  // Log every valid command we receive — makes the console traceable.
  log(`recv [${msg.type}] ${msg.payload?.title || ''}`);
  try {
    if (msg.type === 'PLAY') {
      const p = msg.payload as { title: string; artist: string | null };
      if (!p?.title) { send({ type: 'ERROR', payload: { message: 'PLAY missing title' } }); return; }
      startPlay(p.artist ? `${p.title} ${p.artist}` : p.title, p.title);
    } else if (msg.type === 'STATE_SYNC') {
      const c = msg.payload?.currentTrack;
      if (c) startPlay(c.artist ? `${c.title} ${c.artist}` : c.title, c.title);
    } else {
      log(`ignored unknown command: ${msg.type}`, 'warning');
    }
  } catch (e: any) {
    send({ type: 'ERROR', payload: { message: `handle ${msg.type} failed: ${e?.message ?? e}` } });
  }
});

setInterval(poll, POLL_INTERVAL_MS);
log('content script ready');
