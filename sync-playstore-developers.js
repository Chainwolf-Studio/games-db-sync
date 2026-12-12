import gplay from 'google-play-scraper';
import { google } from 'googleapis';
import { SOURCE_SHEET, TEST_SHEET, SOURCE_HEADERS, GAME_HEADERS, parseDeveloperUrl, packageId, enabled, collectDeveloper } from './playstore-discovery.js';

const spreadsheetId = '1BSMwXovXJxuX8XyfQA5kxZJPT54Kgkpzg4APXDTZb7k';
const letter = index => { let s = ''; for (let i = index + 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
const range = title => `'${title.replaceAll("'", "''")}'`;
const now = () => new Date().toLocaleString('ro-RO', { timeZone: 'Europe/Bucharest' });
const sleep = () => new Promise(resolve => setTimeout(resolve, 1500));

async function main() {
  const auth = new google.auth.GoogleAuth({ credentials: JSON.parse(process.env.GOOGLE_CREDENTIALS), scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  const sheets = google.sheets({ version: 'v4', auth });
  const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: 'sheets.properties' });
  const titles = new Set(meta.data.sheets.map(s => s.properties.title));
  const missing = [SOURCE_SHEET, TEST_SHEET].filter(title => !titles.has(title));
  if (missing.length) await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: missing.map(title => ({ addSheet: { properties: { title } } })) } });
  const read = async title => (await sheets.spreadsheets.values.get({ spreadsheetId, range: range(title) })).data.values || [];
  const write = async (title, row, values, headers) => {
    const data = Object.entries(values).filter(([key, value]) => headers.includes(key) && value !== undefined && value !== null)
      .map(([key, value]) => ({ range: `${range(title)}!${letter(headers.indexOf(key))}${row}`, values: [[value]] }));
    if (data.length) await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: 'RAW', data } });
  };
  const ensureHeaders = async (title, fallback) => {
    const rows = await read(title);
    if (!rows.length || !rows[0].some(v => String(v).trim())) {
      await sheets.spreadsheets.values.update({ spreadsheetId, range: `${range(title)}!A1`, valueInputOption: 'RAW', requestBody: { values: [fallback] } });
      return fallback;
    }
    const headers = rows[0].map(v => String(v).trim());
    for (const key of fallback) if (!headers.includes(key)) {
      await sheets.spreadsheets.values.update({ spreadsheetId, range: `${range(title)}!${letter(headers.length)}1`, valueInputOption: 'RAW', requestBody: { values: [[key]] } });
      headers.push(key);
    }
    return headers;
  };
  const sourceHeaders = await ensureHeaders(SOURCE_SHEET, SOURCE_HEADERS);
  // Copy only production headers, never production rows or manual data.
  const production = await sheets.spreadsheets.values.get({ spreadsheetId, range: "'PlayStore'!1:1" });
  const base = (production.data.values?.[0] || GAME_HEADERS).map(v => String(v).trim());
  const gameHeaders = await ensureHeaders(TEST_SHEET, [...new Set([...base.filter(Boolean), ...GAME_HEADERS])]);
  console.log('Filele de test sunt pregatite.');
  if (process.env.SETUP_ONLY === '1') return;
  const sourceRows = await read(SOURCE_SHEET);
  const gameRows = await read(TEST_SHEET);
  const existing = new Map();
  for (let i = 1; i < gameRows.length; i++) {
    const pkg = packageId(gameRows[i][gameHeaders.indexOf('package_id')]);
    if (pkg && !existing.has(pkg)) existing.set(pkg, i + 1);
  }
  let nextRow = Math.max(2, gameRows.length + 1), checked = 0, errors = 0;
  const processedDevelopers = new Set();
  for (let i = 1; i < sourceRows.length; i++) {
    const source = sourceRows[i];
    const raw = String(source[sourceHeaders.indexOf('developer_url')] || '').trim();
    if (!raw || !enabled(source[sourceHeaders.indexOf('enabled')])) continue;
    let developer;
    try { developer = parseDeveloperUrl(raw); } catch {
      await write(SOURCE_SHEET, i + 1, { sync_status: 'Eroare — link de developer invalid' }, sourceHeaders);
      errors++; continue;
    }
    if (processedDevelopers.has(developer.id)) continue;
    processedDevelopers.add(developer.id);
    let added = 0;
    try {
      const result = await collectDeveloper({ id: developer.id, api: gplay, wait: sleep, onGame: async data => {
        const row = existing.get(data.package_id);
        const values = { ...data, last_synced: now() };
        if (!row) Object.assign(values, { source_developer_url: developer.url, discovered_at: now() });
        await write(TEST_SHEET, row || nextRow, values, gameHeaders);
        if (!row) { existing.set(data.package_id, nextRow++); added++; }
      } });
      const status = result.failed || result.capped ? 'Partial — unele pagini au esuat sau limita listei a fost atinsa' : result.games ? 'OK' : 'Verificare — nu s-au gasit jocuri in regiunea DE';
      await write(SOURCE_SHEET, i + 1, { last_checked: now(), sync_status: status, games_found: result.games, games_added: added }, sourceHeaders);
      if (result.failed || result.capped) errors++;
      checked++;
      // Do not export source links, game titles or manual Sheet contents to public logs.
      console.log('Developer verificat; rezultatul este disponibil in filele de test.');
    } catch {
      errors++;
      await write(SOURCE_SHEET, i + 1, { last_checked: now(), sync_status: 'Eroare — colectare incompleta; randurile existente sunt pastrate' }, sourceHeaders);
      console.log('Colectare incompleta; verifica fila de developeri.');
    }
    await sleep();
  }
  console.log(checked ? 'Test incheiat; verifica rezultatele in Google Sheets.' : 'Adauga un link in developer_url si ruleaza din nou testul.');
  if (errors) process.exitCode = 1;
}

main().catch(() => { console.error('Testul Play Store a esuat. Verifica accesul botului la document si filele de test.'); process.exitCode = 1; });
