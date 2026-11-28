import { load } from 'cheerio';
import { pathToFileURL } from 'node:url';
import { fetchPublic, isoDate, runSync } from './platform-sync.js';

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
  const data = {
    name: $('.game_title').first().text().trim() || $('meta[property="og:title"]').attr('content')?.replace(/ by .+$/, ''),
    capsule_image: $('meta[property="og:image"]').attr('content') || '',
    developer: text('Author') || text('Authors'),
    release_date: isoDate(info['Release date']?.find('abbr').attr('title')?.replace(' @ ', ' ')),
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
  const unreleased = /^(in development|prototype|on hold|canceled|cancelled)$/i.test(data.release_status);
  if (offer && (!unreleased || Number(offer.price) > 0)) {
    const amount = Number(offer.price);
    data.price_current = amount === 0 ? 'Free' : amount.toFixed(2).replace('.', ',');
    data.price_currency = offer.priceCurrency || '';
  }

  const comments = $('.game_comments_widget');
  // Match the platform's total of top-level comments, excluding replies.
  const total = comments.find('.topic_pager .page_label').first().text().match(/\bof\s+([\d,]+)/i);
  if (total) data.comment_count = Number(total[1].replaceAll(',', ''));
  else if (comments.length && !comments.find('.topic_pager a').length) {
    data.comment_count = comments.find('.community_post:not(.is_reply)').length;
  }
  return { data, warnings: data.comment_count === undefined ? ['total comentarii indisponibil, valoarea anterioara pastrata'] : [] };
}

export async function fetchGame(input) {
  const url = gameUrl(input);
  return parseItchio(await fetchPublic(url.href));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSync('Itchio', 'itchio_url', fetchGame).catch(() => {
    console.error('Sincronizarea Itchio a esuat. Verifica accesul Google, antetele si statusul randurilor.');
    process.exitCode = 1;
  });
}
