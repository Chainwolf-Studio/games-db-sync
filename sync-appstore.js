/**
 * Sincronizare App Store -> Google Sheets (GitHub Actions).
 * Sursa: iTunes Lookup API (gratuit, public). Fara scraping, fara cheie.
 */

import { google } from 'googleapis';
import { appstoreId, lookupApple } from './appstore-discovery.js';

const SPREADSHEET_ID = '1BSMwXovXJxuX8XyfQA5kxZJPT54Kgkpzg4APXDTZb7k';
const SHEET_NAME = 'AppStore';
const COUNTRY = 'DE';      // DE = preturi in EUR
const LANG = 'en_us';
const SLEEP_MS = 3500;
const LIMIT = parseInt(process.env.LIMIT || '0', 10);
const NEW_ONLY = process.env.NEW_ONLY === '1';  // 1 = proceseaza doar randuri fara 'name'

function getAuth() {
  const creds = JSON.parse(process.env.GOOGLE_CREDENTIALS);
  return new google.auth.GoogleAuth({
    credentials: creds,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function fetchApp(id) {
  try {
    const results = await lookupApple(id);
    const a = results.find(item => String(item.trackId) === id && item.wrapperType === 'software');
    if (!a) return null;

    const icon = a.artworkUrl512 || a.artworkUrl100 || a.artworkUrl60 || '';
    let release = '';
    if (a.releaseDate) { const d = new Date(a.releaseDate); if (!isNaN(d.getTime())) release = d.toISOString().substring(0, 10); }

    let priceText = a.formattedPrice || '';
    const priceNum = (typeof a.price === 'number') ? a.price : null;
    const isFree = (priceNum === 0) || /free|gratis/i.test(priceText);
    priceText = isFree ? 'Free' : a.currency === 'EUR' ? priceText : undefined;

    // Categorie curata: scoatem "Games", pastram subcategoriile
    const catList = Array.isArray(a.genres) ? a.genres.filter(x => x && x.toLowerCase() !== 'games') : [];
    const category = catList.length ? catList.join(', ') : (a.primaryGenreName || '');

    const ratingScore = (typeof a.averageUserRating === 'number') ? Math.round(a.averageUserRating * 10) / 10 : '';
    const ratingCount = (typeof a.userRatingCount === 'number') ? a.userRatingCount : 0;

    // IAP: aproximam (free -> probabil DA)
    const iap = isFree ? 'TRUE' : '';  // gol la platite -> completare manuala

    return {
      appstore_id: id,
      name: a.trackName || '',
      icon: icon,
      capsule_image: icon,
      url: a.trackViewUrl || `https://apps.apple.com/de/app/id${id}`,
      publisher: a.artistName || a.sellerName || '',
      developer: a.artistName || a.sellerName || '',
      release_date: release,
      price: priceText,
      rating_count: ratingCount,
      rating_score: ratingScore,
      category: category,
      in_app_purchases: iap,
    };
  } catch (e) { return null; }
}

async function main() {
  const auth = getAuth();
  const sheets = google.sheets({ version: 'v4', auth });

  const read = await sheets.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range: SHEET_NAME });
  const rows = read.data.values || [];
  if (rows.length < 2) { console.log('Fila goala.'); return; }

  const header = rows[0].map(h => String(h).trim());
  const col = {}; header.forEach((h, i) => { if (h) col[h] = i; });
  if (col['appstore_id'] === undefined) { console.error('Nu gasesc coloana appstore_id'); process.exit(1); }

  const updates = [];
  let processed = 0, failed = 0;
  const now = new Date().toLocaleString('ro-RO', { timeZone: 'Europe/Bucharest' });

  for (let r = 1; r < rows.length; r++) {
    if (LIMIT > 0 && processed >= LIMIT) break;
    const id = appstoreId(rows[r][col['appstore_id']]) || appstoreId(rows[r][col['url']]);
    if (!id) continue;

    if (NEW_ONLY && col['name'] !== undefined && String(rows[r][col['name']]||'').trim() !== '') continue;
    console.log('Actualizare intrare App Store...');
    const data = await fetchApp(id);

    if (data) {
      Object.keys(data).forEach(key => {
        if (col[key] === undefined || data[key] === undefined) return;
        if (['developer', 'in_app_purchases'].includes(key) && String(rows[r][col[key]] || '').trim()) return;
        // nu scrie IAP gol peste valoare manuala existenta
        if (key === 'in_app_purchases' && data[key] === '') return;
        updates.push({ range: `${SHEET_NAME}!${colLetter(col[key])}${r + 1}`, values: [[data[key]]] });
      });
      if (col['sync_status'] !== undefined) updates.push({ range: `${SHEET_NAME}!${colLetter(col['sync_status'])}${r + 1}`, values: [['OK']] });
      if (col['last_synced'] !== undefined) updates.push({ range: `${SHEET_NAME}!${colLetter(col['last_synced'])}${r + 1}`, values: [[now]] });
      processed++;
      console.log('    OK');
    } else {
      failed++;
      if (col['sync_status'] !== undefined) updates.push({ range: `${SHEET_NAME}!${colLetter(col['sync_status'])}${r + 1}`, values: [['Not found']] });
      console.log('    esuat');
    }
    await sleep(SLEEP_MS);
  }

  if (updates.length) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: SPREADSHEET_ID,
      requestBody: { valueInputOption: 'USER_ENTERED', data: updates },
    });
  }
  console.log(`\nGata. Procesate: ${processed}, esuate: ${failed}, celule: ${updates.length}`);
}

function colLetter(idx) {
  let s = ''; idx = idx + 1;
  while (idx > 0) { const m = (idx - 1) % 26; s = String.fromCharCode(65 + m) + s; idx = Math.floor((idx - 1) / 26); }
  return s;
}

main().catch(() => { console.error('Sincronizarea App Store a esuat.'); process.exit(1); });
