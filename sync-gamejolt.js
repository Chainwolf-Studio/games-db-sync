import { pathToFileURL } from 'node:url';
import { fetchPublic, isoDate, runSync } from './platform-sync.js';

function gameId(input) {
  const url = new URL(input);
  const match = url.pathname.match(/^\/games\/[^/]+\/(\d+)\/?$/);
  if (url.protocol !== 'https:' || !['gamejolt.com', 'www.gamejolt.com'].includes(url.hostname) ||
      !match || url.username || url.password || url.port) {
    throw new Error('Foloseste linkul HTTPS GameJolt: gamejolt.com/games/joc/id');
  }
  return match[1];
}

export function parseGamejolt(payload, overview) {
  const game = payload?.game;
  if (!game?.title || !game.id) throw new Error('Jocul lipseste din raspunsul GameJolt');
  const stages = { 1: 'Complete', 2: 'Early Access', 3: 'Canceled', 4: 'Devlog' };
  const data = {
    name: game.title,
    capsule_image: game.thumbnail_media_item?.img_url || game.img_thumbnail || game.header_media_item?.img_url || '',
    developer: game.developer?.display_name || game.developer?.name || game.developer?.username || '',
    published_date: isoDate(game.published_on),
    development_stage: game.canceled ? 'Canceled' : stages[game.development_status] || '',
    engine: game.creation_tool === 'other' ? game.creation_tool_other || game.creation_tool_human || '' : game.creation_tool_human || game.creation_tool || '',
  };
  const warnings = [];
  for (const [field, value] of Object.entries({
    followers: game.follower_count,
    like_count: game.like_count,
    comment_count: payload.commentsCount,
    view_count: overview?.profileCount,
  })) {
    if (Number.isInteger(value) && value >= 0) data[field] = value;
  }
  if (!overview) {
    warnings.push('statistici detaliate si pret indisponibile, valorile anterioare pastrate');
    return { data, warnings };
  }

  const packages = overview.packages || [];
  const sellables = overview.sellables || [];
  const demo = value => /\b(demo|prototype|teaser|trial)\b/i.test(value || '');
  const eligible = sellables.filter(sellable => {
    const pack = packages.find(item => item.id === sellable.resource?.id) || sellable.resource;
    return pack && pack.status === 'active' && !demo(sellable.title) && !demo(pack.title);
  });
  // A free demo must not set the full game's price to Free.
  const paid = eligible.filter(item => item.type === 'paid');
  const offer = paid.find(item => item.primary) || paid[0] || eligible.find(item => item.primary) || eligible[0];
  data.price_current = '';
  data.price_currency = '';
  if (offer?.type === 'paid') {
    // Pricing amounts use the site's currency formatter (amounts in cents).
    const price = offer.pricings?.[0];
    if (price && price.amount !== null && price.amount !== '' && Number.isFinite(Number(price.amount))) {
      const amount = Number(price.amount);
      data.price_current = amount === 0 ? 'Free' : (amount / 100).toFixed(2).replace('.', ',');
      // Game Jolt's package card uses USD when no currency is supplied.
      data.price_currency = (price.currency_code || 'USD').toUpperCase();
    } else {
      delete data.price_current;
      delete data.price_currency;
      warnings.push('pret platit indisponibil, valoarea anterioara pastrata');
    }
  } else if (offer && game.development_status === 1 && !game.canceled && ['free', 'pwyw'].includes(offer.type)) {
    data.price_current = 'Free';
  }

  // Game Jolt's Published On is the page date. Keep release_date for an
  // explicit full-game release date rather than a demo or latest build date.
  const releaseDate = overview.microdata?.releaseDate || overview.microdata?.dateReleased;
  data.release_date = isoDate(releaseDate);
  return { data, warnings };
}

export async function fetchGame(input) {
  const id = gameId(input);
  const response = await fetchPublic(`https://gamejolt.com/site-api/web/discover/games/${id}`, 'json');
  const payload = response.payload;
  if (String(payload?.game?.id) !== id) throw new Error('Raspuns GameJolt invalid sau acces blocat');
  let overview;
  try {
    const result = await fetchPublic(`https://gamejolt.com/site-api/web/discover/games/overview/${id}`, 'json');
    if (!result.payload || !Number.isInteger(result.payload.profileCount)) throw new Error('Statistici lipsa');
    overview = result.payload;
  } catch { /* Preserve existing overview-dependent cells on temporary failures. */ }
  return parseGamejolt(payload, overview);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSync('GameJolt', 'gamejolt_url', fetchGame).catch(() => {
    console.error('Sincronizarea GameJolt a esuat. Verifica accesul Google, antetele si statusul randurilor.');
    process.exitCode = 1;
  });
}
