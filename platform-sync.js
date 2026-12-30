import { google } from 'googleapis';

const SPREADSHEET_ID = '1BSMwXovXJxuX8XyfQA5kxZJPT54Kgkpzg4APXDTZb7k';
const UA = 'Mozilla/5.0 (compatible; GamesDBSync/1.0)';
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function fetchPublic(url, format = 'text', { itchioCookie = '' } = {}) {
  const target = new URL(url);
  const headers = { 'User-Agent': UA, Accept: format === 'json' ? 'application/json' : 'text/html' };
  if (itchioCookie) {
    if (target.protocol !== 'https:' || target.username || target.password || target.port ||
        !(target.hostname === 'itch.io' || /^[a-z0-9-]+\.itch\.io$/.test(target.hostname))) {
      throw new Error('Cookie-ul itch.io poate fi trimis numai catre itch.io prin HTTPS');
    }
    if (/[\r\n]/.test(itchioCookie)) throw new Error('ITCHIO_COOKIE trebuie sa contina o singura linie');
    if (/[^\x09\x20-\x7e]/.test(itchioCookie)) {
      throw new Error('ITCHIO_COOKIE contine caractere nepermise pentru un cookie HTTP');
    }
    headers.Cookie = itchioCookie;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, {
        headers,
        // Refuse redirects on authenticated requests so the session cannot be forwarded.
        redirect: itchioCookie ? 'error' : 'follow',
        signal: AbortSignal.timeout(30000),
      });
      if (response.ok) return format === 'json' ? await response.json() : await response.text();
      if (response.status === 404) throw new Error('Pagina inexistenta (404)');
      if (![429, 500, 502, 503, 504].includes(response.status)) {
        throw new Error(`Acces refuzat sau indisponibil (HTTP ${response.status})`);
      }
      if (attempt === 2) throw new Error(`HTTP ${response.status} dupa 3 incercari`);
    } catch (error) {
      if (attempt === 2 || /^Pagina inexistenta|^Acces refuzat/.test(error.message)) {
        // Network/header errors may include request details. Keep authenticated failures generic.
        if (itchioCookie) throw new Error('Cererea autentificata itch.io a esuat');
        throw error;
      }
    }
    await sleep(2000 * (attempt + 1));
  }
}

export function isoDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

export function columnLetter(index) {
  let result = '';
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    result = String.fromCharCode(65 + (value - 1) % 26) + result;
  }
  return result;
}


let exchangeRates;
async function getCurrencyToEur(currency) {
  if (currency === 'EUR') return 1;
  exchangeRates ??= (async () => {
    try {
      const response = await fetch('https://api.frankfurter.dev/v1/latest?base=EUR', {
        signal: AbortSignal.timeout(10000),
      });
      if (response.ok) return (await response.json()).rates;
    } catch { /* A failed rate lookup leaves existing price cells intact. */ }
    return null;
  })();
  const rate = (await exchangeRates)?.[currency];
  return Number.isFinite(rate) && rate > 0 ? 1 / rate : null;
}

export async function convertPriceToEur(result) {
  const { data, warnings } = result;
  if (data.price_current === undefined || data.price_current === null || data.price_current === '') return result;
  if (data.price_current === 'Free') {
    data.price_currency = 'EUR';
    return result;
  }
  const amount = Number(String(data.price_current).replace(',', '.'));
  const currency = String(data.price_currency || '').toUpperCase();
  const rate = await getCurrencyToEur(currency);
  if (!Number.isFinite(amount) || amount < 0 || rate === null) {
    delete data.price_current;
    delete data.price_currency;
    warnings.push('conversie EUR indisponibila, pretul anterior pastrat');
    return result;
  }
  data.price_current = amount === 0 ? 'Free' : (amount * rate).toFixed(2).replace('.', ',') + ' €';
  data.price_currency = 'EUR';
  return result;
}

export async function runSync(sheetName, urlColumn, fetchGame, { select, shouldStop } = {}) {
  const limit = Number(process.env.LIMIT || 0);
  if (!Number.isInteger(limit) || limit < 0) throw new Error('LIMIT trebuie sa fie un intreg pozitiv sau 0');
  const auth = new google.auth.GoogleAuth({
    credentials: JSON.parse(process.env.GOOGLE_CREDENTIALS),
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  const sheets = google.sheets({ version: 'v4', auth });
  const range = `'${sheetName}'`;
  const read = await sheets.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range });
  const rows = read.data.values || [];
  if (!rows.length) throw new Error(`Fila ${sheetName} nu are antete`);
  const columns = new Map(rows[0].map((name, index) => [String(name).trim(), index]));
  for (const key of [urlColumn, 'name', 'sync_status', 'last_synced']) {
    if (!columns.has(key)) throw new Error(`Lipseste coloana ${key} din ${sheetName}`);
  }
  let attempted = 0;
  let failed = 0;
  for (let row = 1; row < rows.length; row++) {
    if (limit && attempted >= limit) break;
    const url = String(rows[row][columns.get(urlColumn)] || '').trim();
    if (!url || (select && !select(url))) continue;
    if (process.env.NEW_ONLY === '1' && String(rows[row][columns.get('name')] || '').trim()) continue;
    attempted++;
    let values;
    try {
      const { data, warnings = [] } = await fetchGame(url);
      if (!data.name) throw new Error('Pagina nu contine un joc identificabil');
      values = { ...data,
        last_synced: new Date().toLocaleString('ro-RO', { timeZone: 'Europe/Bucharest' }),
        sync_status: warnings.length ? `Partial — ${warnings.join('; ')}` : 'OK',
      };
      console.log(`${sheetName} rand ${row + 1}: ${values.sync_status}`);
    } catch (error) {
      failed++;
      // Store only a controlled message, never Google request/error objects.
      values = { sync_status: `Eroare — ${error.message.slice(0, 200)}` };
      console.log(`${sheetName} rand ${row + 1}: eroare de preluare`);
    }
    const updates = Object.entries(values)
      .filter(([key, value]) => columns.has(key) && value !== undefined && value !== null)
      .map(([key, value]) => ({
        range: `${range}!${columnLetter(columns.get(key))}${row + 1}`,
        values: [[value]],
      }));
    // Commit each row, so a later timeout does not discard earlier progress.
    await sheets.spreadsheets.values.batchUpdate({ spreadsheetId: SPREADSHEET_ID,
      requestBody: { valueInputOption: 'RAW', data: updates },
    });
    const stop = shouldStop?.();
    if (stop) {
      console.log(typeof stop === 'string'
        ? `${sheetName}: sincronizare oprita controlat — ${stop}`
        : `${sheetName}: sincronizare oprita controlat din cauza limitarii traficului`);
      process.exitCode = 1;
      break;
    }
    await sleep(2000);
  }
  console.log(`${sheetName}: ${attempted} incercate, ${failed} esuate`);
  if (failed) process.exitCode = 1;
}
