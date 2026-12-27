export function appstoreId(raw) {
  const text = String(raw ?? '').trim();
  if (/^\d+$/.test(text)) return text.replace(/^0+(?=\d)/, '');
  try {
    const u = new URL(text);
    if (u.protocol !== 'https:' || !['apps.apple.com', 'itunes.apple.com'].includes(u.hostname) || u.username || u.password || u.port || !/\/app\//.test(u.pathname)) return null;
    return appstoreId(u.pathname.match(/\/id(\d+)(?:\/|$)/)?.[1]);
  } catch { return null; }
}

export function appstoreDeveloper(raw) {
  const u = new URL(String(raw).trim());
  if (u.protocol !== 'https:' || u.username || u.password || u.port) throw new Error('invalid_developer_url');
  const official = ['apps.apple.com', 'itunes.apple.com'].includes(u.hostname) && /\/(developer|artist)\//.test(u.pathname);
  const appbrain = ['appbrain.com', 'www.appbrain.com'].includes(u.hostname) && /^\/appstore\/dev\/[^/]+\/\d+\/?$/.test(u.pathname);
  const id = official ? u.pathname.match(/\/id(\d+)(?:\/|$)/)?.[1] : appbrain ? u.pathname.match(/\/(\d+)\/?$/)?.[1] : null;
  if (!id) throw new Error('invalid_developer_id');
  return { id, url: `https://apps.apple.com/de/developer/id${id}` };
}

export async function lookupApple(id, { developer = false, fetcher = fetch, timeoutMs = 30000 } = {}) {
  const multiple = Array.isArray(id);
  const url = new URL('https://itunes.apple.com/lookup');
  url.search = new URLSearchParams({ id: multiple ? id.join(',') : id, country: 'DE', lang: 'en_us', ...(developer ? { entity: 'software', limit: '200' } : multiple ? {limit:'200'} : {}) });
  const response = await fetcher(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    const error = new Error('apple_lookup_failed');
    error.status = response.status;
    const header = response.headers?.get('retry-after');
    const seconds = Number(header);
    error.retryAfterMs = header && Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : header ? Math.max(0, Date.parse(header) - Date.now()) : 0;
    throw error;
  }
  const data = await response.json();
  if (!Array.isArray(data.results)) throw new Error('apple_invalid_response');
  return data.results;
}

// Games is the App Store category 6014; a secondary Games category also
// qualifies. Use both the label and the ID to handle localized or numeric data.
function appleGenres(app) {
  return [
    app?.primaryGenreName, app?.primaryGenreId,
    ...(Array.isArray(app?.genres) ? app.genres : []),
    ...(Array.isArray(app?.genreIds) ? app.genreIds : []),
  ].filter(value => (typeof value === 'string' || typeof value === 'number') && String(value).trim());
}

export function isAppleGame(app) {
  return appleGenres(app).some(value => ['games', '6014'].includes(String(value).trim().toLowerCase()));
}

export async function discoverApple(id, fetcher = fetch) {
  const results = await lookupApple(id, { developer: true, fetcher });
  const apps = results.filter(a => a.wrapperType === 'software' && String(a.artistId) === id && appstoreId(a.trackId));
  const name = results.find(a => String(a.artistId) === id && a.artistName)?.artistName;
  const ids = [...new Set(apps.filter(isAppleGame).map(a => appstoreId(a.trackId)))];
  const classified = new Set(apps.filter(a => appleGenres(a).length).map(a => appstoreId(a.trackId)));
  const incomplete = apps.some(a => !classified.has(appstoreId(a.trackId)));
  return {
    ids,
    capped: apps.length >= 200,
    ...(incomplete ? { incomplete: true } : {}),
    ...(name ? {name} : {}),
  };
}
