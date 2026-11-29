import { load } from 'cheerio';
import { pathToFileURL } from 'node:url';
import { convertPriceToEur, fetchPublic, isoDate, runSync } from './platform-sync.js';

function gameUrl(input) {
  const url = new URL(input);
  if (url.protocol !== 'https:' || !/^[a-z0-9-]+\.itch\.io$/.test(url.hostname) ||
      !/^\/[^/]+\/?$/.test(url.pathname) || url.username || url.password || url.port) {
    throw new Error('Foloseste linkul HTTPS al jocului: autor.itch.io/joc');
  }
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/$/, '');
  return url;
}

export function parseItchio(html) {
  const $ = load(html);
  const panel = $('.game_info_panel_widget');
  if (!panel.length) throw new Error('Informatiile jocului lipsesc sau pagina este blocata');
  const info = {};
  panel.find('tr').each((_, row) => {
    const cells = $(row).children('td');
    info[cells.first().text().trim()] = cells.eq(1);
  });
  const text = label => info[label]?.text().replace(/\s+/g, ' ').trim() || '';
  const released = /^released$/i.test(text('Status'));
  const releaseCell = info['Release date'] || (released ? info.Published : undefined);
  const releaseDate = isoDate((
    releaseCell?.find('[datetime]').first().attr('datetime') ||
    releaseCell?.find('abbr[title]').first().attr('title') ||
    releaseCell?.find('[itemprop="datePublished"], [itemprop="releaseDate"]').first().attr('content') ||
    releaseCell?.text().trim()
  )?.replace(' @ ', ' ').replace(
    /^([A-Za-z]{3,9} \d{1,2},? \d{4}|\d{1,2} [A-Za-z]{3,9} \d{4})$/, '$1 UTC'));
  const warnings = [];
  if (!releaseDate) warnings.push('data lansarii indisponibila, valoarea existenta pastrata');
  else if (!info['Release date'] && info.Published) warnings.push('release_date foloseste data publicarii pe itch.io');
  const hasSteam = $('.formatted_description, .game_info_panel_widget, .buy_row')
    .find('a[href], iframe[src]').toArray().some(element => {
      try {
        const url = new URL($(element).attr('href') || $(element).attr('src'), 'https://itch.io');
        return ['http:', 'https:'].includes(url.protocol) &&
          ['store.steampowered.com', 'steamcommunity.com', 'www.steamcommunity.com'].includes(url.hostname);
      } catch {
        return false;
      }
    });
  const data = {
    name: $('.game_title').first().text().trim() || $('meta[property="og:title"]').attr('content')?.replace(/ by .+$/, ''),
    has_steam: hasSteam,
    capsule_image: $('meta[property="og:image"]').attr('content') || '',
    developer: text('Author') || text('Authors'),
    release_date: releaseDate || undefined,
    genres: text('Genre'),
    release_status: text('Status'),
    platforms: text('Platforms'),
    review_count: '',
    review_rating: '',
    price_current: '',
    price_currency: '',
  };
  const count = panel.find('[itemprop="ratingCount"]').attr('content');
  const rating = panel.find('[itemprop="ratingValue"]').attr('content');
  if (count !== undefined && Number.isFinite(Number(count))) data.review_count = Number(count);
  if (rating !== undefined && Number.isFinite(Number(rating))) data.review_rating = Number(rating);

  // Use the official offer, not a donation suggestion or a demo download button.
  const offers = [];
  $('script[type="application/ld+json"]').each((_, element) => {
    try {
      const json = JSON.parse($(element).text());
      const nodes = Array.isArray(json) ? json : json['@graph'] || [json];
      for (const node of nodes) {
        if (node.offers) offers.push(...(Array.isArray(node.offers) ? node.offers : [node.offers]));
      }
    } catch { /* Other structured data does not affect the game fields. */ }
  });
  const offer = offers.find(value => value.price !== undefined && value.price !== null && value.price !== false && value.price !== '' && Number.isFinite(Number(value.price)));
  // Free and donation-based projects often omit JSON-LD offers entirely.
  // Read the actual/minimum price from itch.io's own page initialization.
  let gamePrice;
  $('script').each((_, element) => {
    const script = $(element).text();
    if (!script.includes('init_ViewGame(')) return;
    const match = script.match(/"game":(\{[^{}]+\})/);
    if (!match) return;
    try {
      const game = JSON.parse(match[1]);
      const price = game.actual_price ?? game.min_price;
      if (typeof price === 'number' && Number.isFinite(price)) gamePrice = price;
    } catch { /* Leave the price unknown if the page format has changed. */ }
  });
  const unreleased = /^(in development|prototype|on hold|canceled|cancelled)$/i.test(data.release_status);
  const mainDownload = $('.buy_row .buy_btn').toArray().some(element => /download now/i.test($(element).text()));
  const fullUploads = $('.upload_list .upload').toArray().some(element =>
    !$(element).closest('.demo_download, .demo_downloads, .demo').length);
  const playable = mainDownload || fullUploads || $('.html_embed_widget').length > 0;
  if (offer && (!unreleased || Number(offer.price) > 0 || playable)) {
    const amount = Number(offer.price);
    data.price_current = amount === 0 ? 'Free' : amount.toFixed(2).replace('.', ',');
    data.price_currency = offer.priceCurrency || '';
  }
  else if (!offer && gamePrice === 0 && (!unreleased || playable)) {
    data.price_current = 'Free';
  }

  const comments = $('.game_comments_widget');
  // Match the platform's total of top-level comments, excluding replies.
  const total = comments.find('.topic_pager .page_label').first().text().match(/\bof\s+([\d,]+)/i);
  if (total) data.comment_count = Number(total[1].replaceAll(',', ''));
  else if (comments.length && !comments.find('.topic_pager a').length) {
    data.comment_count = comments.find('.community_post:not(.is_reply)').length;
  }
  if (data.comment_count === undefined) warnings.push('total comentarii indisponibil, valoarea anterioara pastrata');
  return { data, warnings };
}


export async function fetchPublishedAt(input, html, apiKey = process.env.ITCH_API_KEY) {
  if (!apiKey?.trim()) return null;
  const url = gameUrl(input);
  try {
    const $ = load(html || '');
    let id = $('meta[name="itch:path"]').attr('content')?.match(/^games\/(\d+)$/)?.[1];
    if (!id) {
      const metadata = await fetchPublic(url.href + '/data.json', 'json');
      id = String(metadata.id || '');
    }
    if (!/^\d+$/.test(id)) return null;
    // The legacy route supports Bearer authentication, so the key stays out of the URL.
    const response = await fetch('https://itch.io/api/1/key/game/' + id, {
      headers: { 'User-Agent': 'Mozilla/5.0', Authorization: 'Bearer ' + apiKey.trim() },
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (data.errors?.length || String(data.game?.id) !== id) return null;
    const published = data.game?.published_at;
    if (typeof published !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:[ T]|$)/.test(published)) return null;
    // Keep the API's calendar date without local timezone conversion.
    const date = published.slice(0, 10);
    return isoDate(date) === date ? date : null;
  } catch {
    // API errors must never disclose the Authorization header or response body.
    return null;
  }
}

export async function fetchGame(input) {
  const url = gameUrl(input);
  const cookie = (process.env.ITCHIO_COOKIE || '').trim();
  let html;
  let authenticationWarning;
  if (cookie) {
    try {
      html = await fetchPublic(url.href, 'text', { itchioCookie: cookie });
    } catch {
      authenticationWarning = 'autentificare indisponibila, verifica sau reinnoieste ITCHIO_COOKIE';
    }
  }
  if (!html) html = await fetchPublic(url.href);
  const parsed = parseItchio(html);
  if (authenticationWarning) parsed.warnings.push(authenticationWarning);
  if (!parsed.data.release_date && process.env.ITCH_API_KEY?.trim()) {
    const published = await fetchPublishedAt(url.href, html);
    if (published) {
      parsed.data.release_date = published;
      parsed.warnings = parsed.warnings.filter(message =>
        message !== 'data lansarii indisponibila, valoarea existenta pastrata');
      parsed.warnings.push('release_date foloseste published_at din API itch.io');
    } else {
      parsed.warnings.push('published_at indisponibil prin API itch.io');
    }
  }
  return convertPriceToEur(parsed);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSync('Itchio', 'itchio_url', fetchGame).catch(() => {
    console.error('Sincronizarea Itchio a esuat. Verifica accesul Google, antetele si statusul randurilor.');
    process.exitCode = 1;
  });
}
