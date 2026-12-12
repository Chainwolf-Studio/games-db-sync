import {load} from 'cheerio';

export function positiveCount(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

function rating(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+(?:[.,]\d+)?$/.test(value))) return undefined;
  const n = Number(String(value).replace(',', '.'));
  return Number.isFinite(n) && n > 0 && n <= 5 ? Math.round(n * 10) / 10 : undefined;
}

export function appRatings(app) {
  return {rating: rating(app?.score) ?? rating(app?.scoreText), rating_count: positiveCount(app?.ratings)};
}
export const completeRatings = m => m.rating !== undefined && m.rating_count !== undefined;

export function structuredRatings(html) {
  const $ = load(html);
  let result = {};
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
    if (types.some(t => ['SoftwareApplication','MobileApplication','VideoGame'].includes(t)) && node.aggregateRating) {
      const m = {rating: rating(node.aggregateRating.ratingValue), rating_count: positiveCount(node.aggregateRating.ratingCount)};
      if (completeRatings(m)) result = m;
    }
    visit(node['@graph']);
    visit(node.mainEntity);
  }
  $('script[type="application/ld+json"]').each((_, script) => { try { visit(JSON.parse($(script).text())); } catch {} });
  return result;
}

export async function fetchRatedApp(pkg, {api, fetcher = fetch, wait = ms => new Promise(r=>setTimeout(r,ms))}) {
  const read = country => api.app({appId: pkg, country, lang:'en', requestOptions:{timeout:{request:30000}}});
  let app;
  for (let attempt=0;attempt<2;attempt++) {
    if (attempt) await wait(2000);
    try { const candidate = await read('de'); if (candidate?.title) { app = candidate; break; } } catch {}
  }
  if (!app) return {app:null, metrics:{}, country:'de'};
  let metrics = appRatings(app);
  if (completeRatings(metrics)) return {app,metrics,country:'de'};
  // Retry the same storefront first. Missing metrics must not erase saved values.
  await wait(2000);
  try {
    const retry = await read('de');
    const candidate = appRatings(retry);
    if (completeRatings(candidate)) return {app,metrics:candidate,country:'de'};
  } catch {}
  await wait(2000);
  try {
    const response = await fetcher(`https://play.google.com/store/apps/details?id=${encodeURIComponent(pkg)}&hl=en&gl=de`, {signal:AbortSignal.timeout(30000)});
    if (response.ok) {
      const candidate = structuredRatings(await response.text());
      if (completeRatings(candidate)) return {app,metrics:candidate,country:'de'};
    }
  } catch {}
  // Keep the score and its count together from one storefront. The original DE
  // object is retained for price, currency and all other application metadata.
  for (const country of ['ro','us']) {
    await wait(3000);
    try {
      const candidate = appRatings(await read(country));
      if (completeRatings(candidate)) return {app,metrics:candidate,country};
    } catch {}
  }
  return {app,metrics:{},country:'de'};
}
