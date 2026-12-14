// Google sign-in for posting from the website, through Supabase Auth.
//
// The implicit flow: the browser goes to Supabase, Supabase to Google, and back
// to sell.html with the session in the address's #fragment (never sent to a
// server). The page keeps the session in localStorage and refreshes it before
// it expires. The access token is only sent to the bot's api/web, which checks
// it with Supabase on every request; the database stays closed to the browser.

import { config } from './config.js';

const STORAGE_KEY = 'almasu-session';
const EARLY_REFRESH_S = 60;

/** @typedef {{ access_token: string, refresh_token: string, expires_at: number }} Session */

/** @returns {Session | null} */
function read() {
  try {
    const s = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    return s && typeof s.access_token === 'string' && typeof s.refresh_token === 'string' && Number.isFinite(s.expires_at) ? s : null;
  } catch {
    return null;
  }
}

/** @param {Session | null} s */
function write(s) {
  try {
    if (s) localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage blocked (private mode in some browsers): the session lasts until the tab closes.
  }
  memory = s;
}

let memory = read();

/** Leaves for Google; Supabase sends the browser back to this page signed in. */
export function signIn() {
  const back = `${location.origin}${location.pathname}`;
  const url = new URL('/auth/v1/authorize', config.supabaseUrl);
  url.search = new URLSearchParams({ provider: 'google', redirect_to: back }).toString();
  location.assign(url.href);
}

/**
 * Reads the session (or the error) Supabase put in the address after sign-in,
 * then removes it from the address bar so it isn't bookmarked or shared.
 * @returns {'signed-in' | 'failed' | null}
 */
export function takeRedirect() {
  const hash = new URLSearchParams(location.hash.slice(1));
  const query = new URLSearchParams(location.search);
  const failed = hash.has('error') || query.has('error') || query.has('error_description');
  const token = hash.get('access_token');
  if (!token && !failed) return null;
  try {
    history.replaceState(null, '', location.pathname);
  } catch {
    // Some embedding frames refuse history changes; the fragment just stays.
  }
  if (failed || !hash.get('refresh_token')) return 'failed';
  const expiresIn = Number(hash.get('expires_in')) || 3600;
  const expiresAt = Number(hash.get('expires_at')) || Math.floor(Date.now() / 1000) + expiresIn;
  write({ access_token: token, refresh_token: /** @type {string} */ (hash.get('refresh_token')), expires_at: expiresAt });
  return 'signed-in';
}

export function signedIn() {
  return Boolean(memory);
}

/** A fresh session, refreshed with Supabase when it is about to expire. */
async function refresh() {
  if (!memory) return null;
  const url = new URL('/auth/v1/token', config.supabaseUrl);
  url.search = 'grant_type=refresh_token';
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { apikey: config.supabaseAnonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: memory.refresh_token }),
    });
    if (!res.ok) {
      // A refused refresh token is spent or revoked: sign out. A server error keeps it for later.
      if (res.status === 400 || res.status === 401) write(null);
      return null;
    }
    const data = await res.json();
    if (typeof data?.access_token !== 'string' || typeof data?.refresh_token !== 'string') return null;
    write({
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Number(data.expires_at) || Math.floor(Date.now() / 1000) + (Number(data.expires_in) || 3600),
    });
    return memory;
  } catch {
    return null;
  }
}

/** The access token to send to api/web, or null when signed out. @param {{ force?: boolean }} [opts] */
export async function accessToken({ force = false } = {}) {
  if (!memory) return null;
  if (force || memory.expires_at - EARLY_REFRESH_S <= Date.now() / 1000) await refresh();
  return memory?.access_token ?? null;
}

/** Signs out here and asks Supabase to revoke the refresh token. */
export async function signOut() {
  const s = memory;
  write(null);
  if (!s) return;
  try {
    await fetch(new URL('/auth/v1/logout', config.supabaseUrl), {
      method: 'POST',
      headers: { apikey: config.supabaseAnonKey, Authorization: `Bearer ${s.access_token}` },
    });
  } catch {
    // Offline: the local session is gone anyway, and the token expires within the hour.
  }
}
