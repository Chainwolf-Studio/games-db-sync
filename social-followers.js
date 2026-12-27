import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const cache = new Map();
const paused = new Set();
const lastRequest = new Map();

function count(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function parseInstagramFollowers(data) {
  return count(data?.data?.user?.edge_followed_by?.count);
}

export function parseTikTokFollowers(html) {
  const match = html.match(/<script\b(?=[^>]*\bid=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'])[^>]*>([\s\S]*?)<\/script>/i);
  if (!match) return null;
  try {
    const detail = JSON.parse(match[1])?.__DEFAULT_SCOPE__?.['webapp.user-detail'];
    if (!detail || (detail.statusCode !== undefined && detail.statusCode !== 0)) return null;
    const info = detail.userInfo;
    return count(info?.statsV2?.followerCount ?? info?.stats?.followerCount);
  } catch { return null; }
}

async function instagramRequest(handle) {
  const response = await fetch('https://i.instagram.com/api/v1/users/web_profile_info/?username=' + encodeURIComponent(handle), {
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', 'x-ig-app-id': '936619743392459', 'X-Requested-With': 'XMLHttpRequest' },
    signal: AbortSignal.timeout(20000),
  });
  if ([401, 403, 429].includes(response.status) || /\/accounts\/login|\/challenge/.test(response.url)) return { status: 'blocked' };
  if (response.status === 404) return { status: 'not_found' };
  if (!response.ok) return { status: 'unavailable' };
  const data = await response.json();
  if (/login_required|challenge_required|checkpoint_required/i.test(data?.message || '')) return { status: 'blocked' };
  return { status: 'ok', count: parseInstagramFollowers(data) };
}

async function tiktokRequest(handle) {
  const response = await fetch('https://www.tiktok.com/@' + encodeURIComponent(handle), {
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(20000),
  });
  if ([401, 403, 429].includes(response.status)) return { status: 'blocked' };
  if (response.status === 404) return { status: 'not_found' };
  if (!response.ok) return { status: 'unavailable' };
  const html = await response.text();
  const followers = parseTikTokFollowers(html);
  return { status: followers === null ? 'unavailable' : 'ok', count: followers };
}

async function twitterRequest(handle) {
  if (!process.env.X_COOKIES) return { status: 'missing_credentials' };
  const script = fileURLToPath(new URL('./x_followers.py', import.meta.url));
  const env = {
    PATH: process.env.PATH,
    X_COOKIES: process.env.X_COOKIES,
    PYTHONUNBUFFERED: '1',
  };
  if (process.env.RUNNER_TEMP) env.RUNNER_TEMP = process.env.RUNNER_TEMP;
  if (process.env.LD_LIBRARY_PATH) env.LD_LIBRARY_PATH = process.env.LD_LIBRARY_PATH;
  return new Promise(resolve => {
    execFile('python', [script, handle], { env, timeout: 45000, maxBuffer: 65536 }, (error, stdout) => {
      // stderr and raw subprocess errors can contain request details. Never log them.
      if (error) return resolve({ status: 'unavailable' });
      try { resolve(JSON.parse(stdout)); }
      catch { resolve({ status: 'unavailable' }); }
    });
  });
}

const requests = { instagram: instagramRequest, tiktok: tiktokRequest, twitter: twitterRequest };

async function followers(platform, input) {
  const handle = String(input || '').trim().replace(/^@/, '');
  const valid = platform === 'twitter' ? /^[A-Za-z0-9_]{1,15}$/ : /^[A-Za-z0-9_.]{1,40}$/;
  if (!valid.test(handle)) return null;
  const key = platform + ':' + handle.toLowerCase();
  if (cache.has(key)) return cache.get(key);
  if (paused.has(platform)) return null;
  if (!cache.has(key)) {
    cache.set(key, (async () => {
      const delay = Math.max(0, 3000 - (Date.now() - (lastRequest.get(platform) || 0)));
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      lastRequest.set(platform, Date.now());
      let result;
      try { result = await requests[platform](handle); }
      catch { result = { status: 'unavailable' }; }
      const value = result.status === 'ok' ? count(result.count) : null;
      if (value !== null) return value;
      // TikTok can return no usable follower count for a single profile. Do not
      // disable the whole platform for that profile: keep its saved value and
      // try the next distinct handle. Explicit access blocks still pause TikTok.
      if (platform === 'tiktok' && result.status === 'unavailable') {
        console.warn('tiktok: profil fara date disponibile; se continua cu urmatorul profil.');
      } else if (result.status !== 'not_found') {
        paused.add(platform);
        console.warn(`${platform}: colectarea urmaritorilor a fost oprita pentru aceasta rulare; valorile existente se pastreaza.`);
      }
      return null;
    })());
  }
  return cache.get(key);
}

export const instagramFollowers = handle => followers('instagram', handle);
export const tiktokFollowers = handle => followers('tiktok', handle);
export const twitterFollowers = handle => followers('twitter', handle);
