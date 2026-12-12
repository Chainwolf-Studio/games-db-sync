import { google } from 'googleapis';

const spreadsheetId = '1BSMwXovXJxuX8XyfQA5kxZJPT54Kgkpzg4APXDTZb7k';
const sourceHeaders = ['developer_url', 'enabled', 'last_checked', 'sync_status', 'games_found', 'games_added'];
export const column = index => { let s = ''; for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
const quote = name => `'${name.replaceAll("'", "''")}'`;
const timestamp = () => new Date().toLocaleString('ro-RO', { timeZone: 'Europe/Bucharest' });

export function itemIndex(headers, rows, idColumn, parseId) {
  const index = new Map();
  for (let i = 1; i < rows.length; i++) {
    const id = parseId(rows[i][headers.indexOf(idColumn)]) || parseId(rows[i][headers.indexOf('url')]);
    if (id && !index.has(id)) index.set(id, i + 1);
  }
  return index;
}

// ID reservation is committed before the next candidate is processed. Replaying a
// developer, or discovering the same app through another link, cannot append it again.
export function reserveItems({ index, nextRow, save, parseId }) {
  return async ids => {
    let added = 0;
    for (const raw of ids) {
      const id = parseId(raw);
      if (!id || index.has(id)) continue;
      await save(nextRow, id);
      index.set(id, nextRow++);
      added++;
    }
    return added;
  };
}

export async function syncDevelopers({ sheetName, sourceSheet, idColumn, parseId, parseDeveloper, discover, appUrl, delayMs }) {
  const auth = new google.auth.GoogleAuth({ credentials: JSON.parse(process.env.GOOGLE_CREDENTIALS), scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  const sheets = google.sheets({ version: 'v4', auth });
  const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: 'sheets.properties' });
  const target = meta.data.sheets.find(s => s.properties.title === sheetName)?.properties;
  if (!target) throw new Error('main_sheet_missing');
  if (!meta.data.sheets.some(s => s.properties.title === sourceSheet)) {
    await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: [{ addSheet: { properties: { title: sourceSheet } } }] } });
  }
  const read = async title => (await sheets.spreadsheets.values.get({ spreadsheetId, range: quote(title) })).data.values || [];
  const write = async (title, row, values, headers) => {
    const data = Object.entries(values).filter(([key, value]) => headers.includes(key) && value !== undefined)
      .map(([key, value]) => ({ range: `${quote(title)}!${column(headers.indexOf(key))}${row}`, values: [[value]] }));
    if (data.length) await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: 'RAW', data } });
  };
  let sources = await read(sourceSheet);
  let headers = (sources[0] || []).map(x => String(x).trim());
  if (!headers.some(Boolean)) {
    headers = [...sourceHeaders];
    await sheets.spreadsheets.values.update({ spreadsheetId, range: `${quote(sourceSheet)}!A1`, valueInputOption: 'RAW', requestBody: { values: [headers] } });
  } else {
    for (const key of sourceHeaders) if (!headers.includes(key)) {
      await sheets.spreadsheets.values.update({ spreadsheetId, range: `${quote(sourceSheet)}!${column(headers.length)}1`, valueInputOption: 'RAW', requestBody: { values: [[key]] } });
      headers.push(key);
    }
  }
  sources = await read(sourceSheet);
  const seed = process.env.DEVELOPER_URL ? parseDeveloper(process.env.DEVELOPER_URL) : null;
  if (seed && !sources.slice(1).some(row => { try { return parseDeveloper(row[headers.indexOf('developer_url')]).id === seed.id; } catch { return false; } })) {
    await write(sourceSheet, Math.max(2, sources.length + 1), { developer_url: seed.url, enabled: true }, headers);
    sources = await read(sourceSheet);
  }
  if (process.env.SETUP_ONLY === '1') { console.log('Fila de developeri este pregatita.'); return; }
  const rows = await read(sheetName), mainHeaders = (rows[0] || []).map(x => String(x).trim());
  if (!mainHeaders.includes(idColumn)) throw new Error('main_id_column_missing');
  const index = itemIndex(mainHeaders, rows, idColumn, parseId);
  let rowCount = target.gridProperties.rowCount;
  const reserve = reserveItems({ index, parseId, nextRow: Math.max(2, rows.length + 1), save: async (row, id) => {
    if (row > rowCount) {
      const length = Math.max(100, row - rowCount);
      await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: [{ appendDimension: { sheetId: target.sheetId, dimension: 'ROWS', length } }] } });
      rowCount += length;
    }
    // Only existing ID/URL columns are written. No metadata or manual cells are touched.
    await write(sheetName, row, { [idColumn]: id, url: appUrl(id) }, mainHeaders);
  } });
  let errors = 0;
  const visited = new Set();
  for (let i = 1; i < sources.length; i++) {
    const raw = String(sources[i][headers.indexOf('developer_url')] || '').trim();
    if (!raw || ['0', 'false', 'no', 'nu'].includes(String(sources[i][headers.indexOf('enabled')] ?? '').trim().toLowerCase())) continue;
    let developer;
    try { developer = parseDeveloper(raw); } catch {
      await write(sourceSheet, i + 1, { sync_status: 'Eroare — link de developer invalid' }, headers); errors++; continue;
    }
    if ((seed && seed.id !== developer.id) || visited.has(developer.id)) continue;
    visited.add(developer.id);
    try {
      const { ids, capped = false } = await discover(developer.id);
      const unique = [...new Set(ids.map(parseId).filter(Boolean))];
      const added = await reserve(unique);
      if (process.env.ASSERT_NO_ADDITIONS === '1' && added !== 0) throw new Error('unexpected_new_items_on_replay');
      await write(sourceSheet, i + 1, { last_checked: timestamp(), games_found: unique.length, games_added: added,
        sync_status: capped ? 'Partial — limita catalogului a fost atinsa' : unique.length ? 'OK' : 'Verificare — catalog gol in regiunea DE' }, headers);
      if (capped) errors++;
      console.log('Catalog verificat; intrarile noi sunt disponibile in fila principala.');
    } catch {
      await write(sourceSheet, i + 1, { last_checked: timestamp(), sync_status: 'Eroare — descoperire incompleta; intrarile existente sunt pastrate' }, headers);
      errors++;
      console.log('Descoperire incompleta; verifica fila de developeri.');
    }
    await new Promise(resolve => setTimeout(resolve, delayMs));
  }
  if (errors) process.exitCode = 1;
}
