export const SOURCE_SHEET = 'PlayStore Developers';
export const TEST_SHEET = 'PlayStore Test';
export const SOURCE_HEADERS = ['developer_url', 'enabled', 'last_checked', 'sync_status', 'games_found', 'games_added'];
export const EXTRA_HEADERS = ['source_developer_url', 'discovered_at', 'in_main_playstore'];
export const GAME_HEADERS = ['package_id', 'name', 'publisher', 'developer', 'price', 'is_free', 'rating', 'rating_count', 'installs', 'min_installs', 'category', 'release_date', 'icon', 'capsule_image', 'in_app_purchases', 'contains_ads', 'version', 'url', 'sync_status', 'last_synced', ...EXTRA_HEADERS];

export function parseDeveloperUrl(raw) {
  const u = new URL(String(raw).trim());
  if (u.protocol !== 'https:' || u.hostname !== 'play.google.com' || u.username || u.password || u.port ||
      !['/store/apps/dev', '/store/apps/developer'].includes(u.pathname)) throw new Error('invalid_developer_url');
  const id = u.searchParams.get('id');
  if (!id || id.length > 200 || /[\x00-\x1f]/.test(id)) throw new Error('invalid_developer_id');
  return { id, url: `https://play.google.com${/^\d+$/.test(id) ? '/store/apps/dev' : '/store/apps/developer'}?id=${encodeURIComponent(id)}` };
}

export function packageId(raw) {
  const text = String(raw || '').trim();
  if (/^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+$/.test(text)) return text;
  try {
    const u = new URL(text);
    if (u.protocol !== 'https:' || u.hostname !== 'play.google.com' || u.pathname !== '/store/apps/details') return null;
    return packageId(u.searchParams.get('id'));
  } catch { return null; }
}

export function gameIndex(headers, rows) {
  const index = new Map();
  const pkgColumn = headers.indexOf('package_id'), urlColumn = headers.indexOf('url');
  for (let i = 1; i < rows.length; i++) {
    const pkg = packageId(rows[i][pkgColumn]) || packageId(rows[i][urlColumn]);
    if (pkg && !index.has(pkg)) index.set(pkg, i + 1);
  }
  return index;
}

export function gameWriter({ headers, rows, write, timestamp, mainIndex = new Map() }) {
  const index = gameIndex(headers, rows);
  let nextRow = Math.max(2, rows.length + 1);
  return async (data, developerUrl) => {
    const pkg = packageId(data.package_id);
    if (!pkg) throw new Error('invalid_package_id');
    const existingRow = index.get(pkg);
    // Explicitly exclude the manually managed developer field from both sources.
    const { developer, ...scraped } = data;
    const values = { ...scraped, package_id: pkg, last_synced: timestamp(), in_main_playstore: mainIndex.has(pkg) };
    if (!existingRow) Object.assign(values, { source_developer_url: developerUrl, discovered_at: timestamp() });
    await write(existingRow || nextRow, values);
    if (!existingRow) index.set(pkg, nextRow++);
    return !existingRow;
  };
}

export function enabled(value) {
  return !['0', 'false', 'no', 'nu'].includes(String(value ?? '').trim().toLowerCase());
}

function playCategoryIds(app) {
  return [app?.genreId, ...(Array.isArray(app?.categories) ? app.categories.map(c => c?.id) : [])]
    .filter(id => typeof id === 'string' && id.trim());
}

export function isGame(app) {
  return playCategoryIds(app).some(id => /^GAME(?:_|$)/.test(id));
}

// The portfolio listing does not reliably include categories. Check details only
// for previously unknown IDs, instead of requesting the complete catalog again.
export function createPlayStoreDiscovery(api, wait = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  const requestOptions = { timeout: { request: 15000 }, retry: { limit: 0 } };
  const details = new Map();
  let rateLimited = false;

  async function request(fn) {
    if (rateLimited) throw new Error('playstore_rate_limited');
    try { return await fn(); }
    catch (error) {
      if (Number(error?.statusCode ?? error?.response?.statusCode ?? error?.status) === 429) rateLimited = true;
      throw error;
    }
  }

  async function detail(id) {
    if (details.has(id)) return details.get(id);
    await wait(1000);
    const app = await request(() => api.app({ appId: id, country: 'de', lang: 'en', requestOptions }));
    if (!app || app.appId !== id || !app.title) throw new Error('playstore_invalid_details');
    details.set(id, app);
    return app;
  }

  return {
    get rateLimited() { return rateLimited; },
    async discover(id) {
      const apps = await request(() => api.developer({ devId: id, country: 'de', lang: 'en', num: 1000, requestOptions }));
      if (!Array.isArray(apps)) throw new Error('invalid_listing');
      let name = apps.find(a => typeof a.developer === 'string' && a.developer.trim())?.developer;
      if (!name && apps[0]?.appId) {
        try { name = (await detail(apps[0].appId)).developer; }
        catch (error) { if (rateLimited) throw error; }
      }
      return { ids: apps.map(a => a.appId), capped: apps.length >= 1000, name };
    },
    async validateNew(id) {
      const app = await detail(id);
      // A failed/missing classification is not proof of a non-game: mark the
      // source as incomplete and retry on the next sync, without importing it.
      if (!playCategoryIds(app).length) throw new Error('playstore_category_missing');
      return isGame(app);
    },
  };
}

export function gameData(app) {
  const price = app.free ? 'Free' : app.currency === 'EUR' && Number.isFinite(app.price)
    ? `${app.price.toFixed(2).replace('.', ',')} €` : undefined;
  return {
    package_id: app.appId, name: app.title, publisher: app.developer,
    price, is_free: Boolean(app.free),
    rating: typeof app.score === 'number' ? Math.round(app.score * 10) / 10 : '',
    rating_count: app.ratings ?? '', installs: app.installs ?? '', min_installs: app.minInstalls ?? '',
    category: app.genre ?? '', release_date: app.released ?? '', icon: app.icon ?? '',
    capsule_image: app.headerImage || app.icon || '',
    in_app_purchases: app.offersIAP ? 'TRUE' : 'FALSE', contains_ads: app.adSupported ? 'TRUE' : 'FALSE',
    version: app.version ?? '', url: `https://play.google.com/store/apps/details?id=${encodeURIComponent(app.appId)}`,
    sync_status: price === undefined ? 'Partial — pret EUR indisponibil' : 'OK',
  };
}

// Fetch sequentially and let the caller commit every game immediately.
export async function collectDeveloper({ id, api, onGame, wait, num = 1000, gamesOnly = false }) {
  const apps = await api.developer({ devId: id, country: 'de', lang: 'en', num });
  if (!Array.isArray(apps)) throw new Error('invalid_listing');
  let games = 0, failed = 0;
  const seen = new Set();
  for (const candidate of apps) {
    const pkg = packageId(candidate.appId);
    if (!pkg || seen.has(pkg)) continue;
    seen.add(pkg);
    await wait();
    let app;
    try { app = await api.app({ appId: pkg, country: 'de', lang: 'en' }); }
    catch { failed++; continue; }
    if (!app || app.appId !== pkg || !app.title) { failed++; continue; }
    // Selected studios can publish games under Lifestyle/Entertainment/Food & Drink.
    // This legacy collector retains its optional full-catalog mode.
    if (gamesOnly && !isGame(app)) continue;
    games++;
    // Sheet failures propagate: do not claim a successful sync after a failed write.
    await onGame(gameData(app));
  }
  return { games, failed, capped: apps.length >= num };
}
