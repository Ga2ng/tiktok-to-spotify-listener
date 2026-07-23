// Spotify worker — Playwright-driven Brave instance owned by the server.
// Replaces the old extension "worker tab" (which Brave kept freezing/sleeping).
// Same battle-tested DOM logic: SPA search → find matching track row →
// right-click → "Add to queue". Serialized jobs + hard timeout per job.
//
// Uses the user's installed brave.exe with its OWN profile dir (first run:
// log in to Spotify once in the opened window; the session persists).

import { chromium, type BrowserContext, type Page } from 'playwright';
import path from 'node:path';
import { saveLog } from './logger.js';
import * as queue from './queue.js';

// Use Playwright's bundled Chromium by default — it's a SEPARATE binary from the
// user's Brave, so it never collides with the running Brave (Brave is
// single-instance and would hand off + exit, "profile already in use").
// Set BRAVE_PATH in .env only if you really want to reuse brave.exe.
const BRAVE_EXE = process.env.BRAVE_PATH || '';
const PROFILE_DIR = path.resolve(process.cwd(), '..', '.spotify-worker-profile');
const SPOTIFY_URL = 'https://open.spotify.com/search';
const JOB_TIMEOUT_MS = 45_000;
const POLL_INTERVAL_MS = 3_000;

let ctx: BrowserContext | null = null;
let page: Page | null = null;
let launching = false;

// Broadcast hooks (wired by websocket.ts) — keep this module transport-free.
export const workerHooks = {
  onNowPlaying: (_title: string) => {},
  onSpotifyQueue: (_tracks: string[]) => {},
  onStatus: (_status: 'connected' | 'disconnected') => {},
};

// ---------------------------------------------------------------- lifecycle --
export async function startSpotifyWorker() {
  await ensureBrowser();
  setInterval(pollSpotifyState, POLL_INTERVAL_MS);
}

async function ensureBrowser(): Promise<Page | null> {
  if (page && !page.isClosed()) return page;
  if (launching) return null;
  launching = true;
  try {
    // Context still alive but the page/tab was closed → reuse an existing tab or
    // open ONE new tab in the SAME window. Never launch a second browser.
    if (ctx) {
      const pages = ctx.pages();
      page = pages.find((pg) => !pg.isClosed()) ?? (await ctx.newPage());
      if (!page.url().includes('open.spotify.com')) {
        await page.goto(SPOTIFY_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      }
      workerHooks.onStatus('connected');
      return page;
    }

    ctx = await chromium.launchPersistentContext(PROFILE_DIR, {
      ...(BRAVE_EXE ? { executablePath: BRAVE_EXE } : {}),
      headless: false, // visible so you can log in to Spotify once
      viewport: { width: 1100, height: 800 },
      args: [
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
      ],
    });
    ctx.on('close', () => {
      page = null;
      ctx = null;
      workerHooks.onStatus('disconnected');
      saveLog('Spotify worker browser closed — will relaunch on next request', 'warning');
    });
    page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto(SPOTIFY_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    workerHooks.onStatus('connected');
    await saveLog('Spotify worker browser ready (Playwright Chromium)');
    return page;
  } catch (e: any) {
    await saveLog(`Spotify worker launch failed: ${e?.message ?? e}`, 'error');
    page = null;
    ctx = null;
    return null;
  } finally {
    launching = false;
  }
}

// ------------------------------------------------------------------- queue --
const jobs: Array<{ title: string; artist: string | null }> = [];
let draining = false;

export function enqueueAdd(title: string, artist: string | null) {
  jobs.push({ title, artist });
  void drain();
}

async function drain() {
  if (draining) return;
  draining = true;
  while (jobs.length) {
    const job = jobs.shift()!;
    try {
      await Promise.race([
        addToQueue(job.title, job.artist),
        new Promise((_, rej) => setTimeout(() => rej(new Error('job timeout 45s')), JOB_TIMEOUT_MS)),
      ]);
    } catch (e: any) {
      await saveLog(`Worker: "${job.title}" failed: ${e?.message ?? e}`, 'error');
    }
  }
  draining = false;
}

// --------------------------------------------------------------- DOM logic --
async function addToQueue(title: string, artist: string | null) {
  const p = await ensureBrowser();
  if (!p) throw new Error('browser not available');

  const query = artist ? `${title} ${artist}` : title;
  await saveLog(`Worker: searching "${query}"`);

  const input = p.locator('input[data-testid="search-input"]');
  await input.waitFor({ state: 'visible', timeout: 15_000 });
  await input.click();
  await input.fill(query);
  await p.waitForTimeout(700);

  const wantTitle = title.trim().toLowerCase();
  const wantArtist = (artist || '').trim().toLowerCase();

  // Score any container that holds a /track/ link. Works for BOTH the search
  // dropdown (<li>) and the full results page (div[role="row"]).
  const pickBest = async (sel: string) => {
    const items = p!.locator(sel);
    const n = await items.count();
    let best: { r: any; score: number } | null = null;
    for (let j = 0; j < n; j++) {
      const r = items.nth(j);
      const trackLink = r.locator('a[href^="/track/"]').first();
      if (!(await trackLink.count())) continue;
      const rowTitle = ((await trackLink.textContent()) || '').trim().toLowerCase();
      if (!rowTitle) continue;
      const artistEls = r.locator('a[href^="/artist/"]');
      const ac = await artistEls.count();
      let rowArtists = '';
      for (let k = 0; k < ac; k++) rowArtists += ' ' + ((await artistEls.nth(k).textContent()) || '').toLowerCase();
      rowArtists = rowArtists.trim();

      let score = 0;
      if (rowTitle === wantTitle) score += 100;
      else if (rowTitle.includes(wantTitle) || wantTitle.includes(rowTitle)) score += 50;
      else continue;
      if (wantArtist) {
        if (rowArtists === wantArtist) score += 60;
        else if (rowArtists.includes(wantArtist) || wantArtist.includes(rowArtists)) score += 40;
      }
      score -= j * 0.1;
      if (!best || score > best.score) best = { r: trackLink, score };
    }
    return best?.r ?? null;
  };

  // Search → Enter → full results page (the proven flow).
  await input.press('Enter');
  await p.waitForTimeout(1000);

  // Find the best track row, preferring title+artist match; fall back to the
  // top row if scoring finds nothing (Spotify's top hit is usually right).
  let row: any = null;
  for (let i = 0; i < 20 && !row; i++) {
    row = await pickBest('div[role="row"]:has(a[href^="/track/"])');
    if (!row) row = await pickBest('[data-testid="tracklist-row"]:has(a[href^="/track/"])');
    if (!row) await p.waitForTimeout(300);
  }
  if (!row) {
    // Last resort: literally the first track row on the page.
    const first = p.locator('div[role="row"]:has(a[href^="/track/"])').first();
    if (await first.count()) row = first;
  }

  if (!row) throw new Error(`no matching result for "${title}${artist ? ' - ' + artist : ''}"`);

  // Right-click target: the row's dedicated click-capture div
  // <div data-testid="mouse-only-link"> (user-verified). Fall back to the row.
  await row.scrollIntoViewIfNeeded().catch(() => {});
  const rowContainer = row.locator('xpath=ancestor-or-self::div[@role="row"][1]');
  const clickTarget = rowContainer.locator('[data-testid="mouse-only-link"]').first();
  if (await clickTarget.count()) {
    await clickTarget.click({ button: 'right', timeout: 10_000, force: true });
  } else {
    await row.click({ button: 'right', timeout: 10_000 });
  }

  // Match the menu item robustly: exact role first, then any element whose text
  // contains "queue" (Spotify localizes/renames this occasionally).
  const byRole = p.getByRole('menuitem', { name: /add to queue/i });
  const byText = p.locator('[role="menuitem"]', { hasText: /queue/i });
  let clicked = false;
  for (const cand of [byRole, byText]) {
    try {
      await cand.first().waitFor({ state: 'visible', timeout: 3_000 });
      await cand.first().click();
      clicked = true;
      break;
    } catch { /* try next */ }
  }
  await p.keyboard.press('Escape'); // close any lingering menu

  if (!clicked) {
    // Almost always means the worker browser isn't logged in to Spotify yet —
    // the context menu has no "Add to queue" for logged-out sessions.
    const loggedIn = await p.locator('[data-testid="user-widget-link"], [data-testid="user-widget-avatar"]').count();
    if (!loggedIn) {
      throw new Error('NOT LOGGED IN — buka jendela Brave worker, login Spotify sekali (profil kesimpan permanen)');
    }
    throw new Error('"Add to queue" menu item not found');
  }

  await saveLog(`Added to Spotify queue: ${title}`);
  await queue.markQueued(title);
}

// -------------------------------------------------------------------- poll --
let lastNowPlaying = '';

async function pollSpotifyState() {
  if (!page || page.isClosed()) return;
  try {
    const state = await page.evaluate(() => {
      const np = document.querySelector('[data-testid="context-item-link"]')?.textContent?.trim() || '';
      const tracks: string[] = [];
      const panel = document.querySelector('#queue-panel');
      if (panel) {
        panel.querySelectorAll('div[role="row"]').forEach((r) => {
          const t = r.querySelector('p')?.textContent?.trim();
          if (t) tracks.push(t);
        });
      }
      return { np, tracks };
    });
    if (state.np && state.np !== lastNowPlaying) {
      lastNowPlaying = state.np;
      workerHooks.onNowPlaying(state.np);
    }
    workerHooks.onSpotifyQueue(state.tracks);
  } catch {
    /* page navigating — skip this tick */
  }
}
