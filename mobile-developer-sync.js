import { google } from 'googleapis';
import { trackingValues } from './mobile-tracking.js';

const spreadsheetId = '1BSMwXovXJxuX8XyfQA5kxZJPT54Kgkpzg4APXDTZb7k';
const sourceHeaders = ['developer_url', 'enabled', 'last_checked', 'sync_status', 'games_found', 'games_added'];
export const column = index => { let s = ''; for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
const quote = name => `'${name.replaceAll("'", "''")}'`;
const timestamp = () => new Date().toLocaleString('ro-RO', { timeZone: 'Europe/Bucharest' });

export function itemIndex(headers, rows, idColumn, parseId, urlColumn = 'url') {
  const index = new Map();
  for (let i = 1; i < rows.length; i++) {
    const id = parseId(rows[i][headers.indexOf(idColumn)]) || parseId(rows[i][headers.indexOf(urlColumn)]) || parseId(rows[i][headers.indexOf('url')]);
    if (id && !index.has(id)) index.set(id, i + 1);
  }
  return index;
}

// ID reservation is committed before the next candidate is processed. Replaying a
// developer, or discovering the same app through another link, cannot append it again.
export function reserveItems({ index, nextRow, save, parseId, onExisting = async () => {} }) {
  return async ids => {
    let added = 0;
    for (const raw of ids) {
      const id = parseId(raw);
      if (!id) continue;
      if (index.has(id)) { await onExisting(index.get(id), id); continue; }
      await save(nextRow, id);
      index.set(id, nextRow++);
      added++;
    }
    return added;
  };
}

const discoveryFields = ['name', 'last_checked', 'sync_status', 'games_found', 'games_added'];
const sourceValue = (row, headers, key) => row[headers.indexOf(key)];
const hasValue = value => String(value ?? '').trim() !== '';

export function isNewDeveloperSource(row, headers) {
  // A checkbox in enabled (including TRUE) does not count as discovery data.
  // Zero counts and prior errors/partial results are not blank/new rows.
  return hasValue(sourceValue(row, headers, 'developer_url')) &&
    discoveryFields.every(key => !hasValue(sourceValue(row, headers, key)));
}

function verifiedSource(row, headers, rowNumber) {
  const read = key => sourceValue(row, headers, key);
  const lastChecked = read('last_checked');
  const rawStatus = String(read('sync_status') ?? '').trim();
  const status = rawStatus.replace(/^Duplicat — randul \d+: /, '');
  if (!hasValue(lastChecked) || !/^OK(?:$| — )/.test(status)) return null;
  const found = Number(read('games_found'));
  return { row: rowNumber, result: {
    name: hasValue(read('name')) ? read('name') : undefined,
    last_checked: lastChecked,
    games_found: hasValue(read('games_found')) && Number.isSafeInteger(found) && found >= 0 ? found : undefined,
    sync_status: status,
  }, isDuplicate: rawStatus !== status };
}

// Group equivalent developer URLs before making remote requests. A disabled
// duplicate never suppresses a later enabled source. In new-only mode, a new
// alias of an already verified developer can inherit the genuine saved result
// without rechecking the catalog or touching the previously processed row.
export function groupDeveloperSources(sources, headers, parseDeveloper, seedIds = new Set(), { newOnly = false } = {}) {
  const plan = [], byId = new Map(), verified = new Map();
  const urlColumn = headers.indexOf('developer_url'), enabledColumn = headers.indexOf('enabled');
  for (let i = 1; i < sources.length; i++) {
    const raw = String(sources[i][urlColumn] || '').trim();
    if (!raw || ['0', 'false', 'no', 'nu'].includes(String(sources[i][enabledColumn] ?? '').trim().toLowerCase())) continue;
    const row = i + 1;
    const eligible = !newOnly || isNewDeveloperSource(sources[i], headers);
    let developer;
    try { developer = parseDeveloper(raw); } catch { if (eligible) plan.push({ row, invalid: true }); continue; }
    if (seedIds.size && !seedIds.has(developer.id)) continue;
    if (!eligible) {
      const known = verifiedSource(sources[i], headers, row);
      const old = verified.get(developer.id);
      if (known && (!old || (old.isDuplicate && !known.isDuplicate))) verified.set(developer.id, known);
      continue;
    }
    const prior = byId.get(developer.id);
    if (prior) { prior.duplicateRows.push(row); continue; }
    const group = { row, developer, duplicateRows: [] };
    byId.set(developer.id, group);
    plan.push(group);
  }
  if (newOnly) for (const [id, group] of byId) {
    const previous = verified.get(id);
    if (previous) group.previous = { row: previous.row, result: previous.result };
  }
  return plan;
}

export function duplicateSourceValues(row, result) {
  return {
    name: result.name,
    last_checked: result.last_checked,
    games_found: result.games_found,
    // Only the canonical row counts additions, avoiding double counting.
    games_added: 0,
    sync_status: `Duplicat — randul ${row}: ${result.sync_status}`,
  };
}

export async function syncDevelopers({ sheetName, sourceSheet, idColumn, parseId, parseDeveloper, discover, appUrl, delayMs,
  urlColumn = 'url', extraSourceHeaders = [], seedUrls = [], validateNew, backfillId = false, shouldStop,
  incompleteStatus = 'Partial — limita catalogului a fost atinsa',
  emptyStatus = 'Verificare — catalog gol in regiunea DE' }) {
  const requiredHeaders = [...new Set([...sourceHeaders, ...extraSourceHeaders])];
  const auth = new google.auth.GoogleAuth({ credentials: JSON.parse(process.env.GOOGLE_CREDENTIALS), scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  const sheets = google.sheets({ version: 'v4', auth });
  const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: 'sheets.properties' });
  const target = meta.data.sheets.find(s => s.properties.title === sheetName)?.properties;
  if (!target) throw new Error('main_sheet_missing');
  if (!meta.data.sheets.some(s => s.properties.title === sourceSheet)) {
    await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: [{ addSheet: { properties: { title: sourceSheet } } }] } });
  }
  const read = async title => (await sheets.spreadsheets.values.get({ spreadsheetId, range: quote(title) })).data.values || [];
  let lastWrite = 0;
  const write = async (title, row, values, headers) => {
    const data = Object.entries(values).filter(([key, value]) => headers.includes(key) && value !== undefined)
      .map(([key, value]) => ({ range: `${quote(title)}!${column(headers.indexOf(key))}${row}`, values: [[value]] }));
    if (data.length) {
      const delay = Math.max(0, 1100 - (Date.now() - lastWrite));
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      lastWrite = Date.now();
      await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: 'RAW', data } });
    }
  };
  let sources = await read(sourceSheet);
  let headers = (sources[0] || []).map(x => String(x).trim());
  if (!headers.some(Boolean)) {
    headers = [...requiredHeaders];
    await sheets.spreadsheets.values.update({ spreadsheetId, range: `${quote(sourceSheet)}!A1`, valueInputOption: 'RAW', requestBody: { values: [headers] } });
  } else {
    for (const key of requiredHeaders) if (!headers.includes(key)) {
      await sheets.spreadsheets.values.update({ spreadsheetId, range: `${quote(sourceSheet)}!${column(headers.length)}1`, valueInputOption: 'RAW', requestBody: { values: [[key]] } });
      headers.push(key);
    }
  }
  sources = await read(sourceSheet);
  const seed = process.env.DEVELOPER_URL ? parseDeveloper(process.env.DEVELOPER_URL) : null;
  const seeds = seed ? [seed] : seedUrls.map(parseDeveloper);
  const seedIds = new Set(seeds.map(s => s.id));
  for (const entry of seeds) {
    if (sources.slice(1).some(row => { try { return parseDeveloper(row[headers.indexOf('developer_url')]).id === entry.id; } catch { return false; } })) continue;
    await write(sourceSheet, Math.max(2, sources.length + 1), { developer_url: entry.url, enabled: true }, headers);
    sources = await read(sourceSheet);
  }
  if (process.env.SETUP_ONLY === '1') { console.log('Fila de developeri este pregatita.'); return; }
  const newOnly = process.env.DEVELOPER_NEW_ONLY === '1';
  const plan = groupDeveloperSources(sources, headers, parseDeveloper, seedIds, { newOnly });
  if (newOnly) {
    const selected = plan.reduce((count, group) => count + 1 + (group.duplicateRows?.length || 0), 0);
    console.log(`Mod doar randuri noi: ${selected} surse neprocesate eligibile.`);
    if (!plan.length) return;
  }
  const rows = await read(sheetName), mainHeaders = (rows[0] || []).map(x => String(x).trim());
  if (!mainHeaders.includes(idColumn)) throw new Error('main_id_column_missing');
  const index = itemIndex(mainHeaders, rows, idColumn, parseId, urlColumn);
  let rowCount = target.gridProperties.rowCount;
  let activeDeveloperUrl = '';
  const tracked = row => trackingValues({headers:mainHeaders, row:rows[row-1], sourceUrl:activeDeveloperUrl, timestamp,
    flag:sheetName==='PlayStore' ? 'in_main_playstore' : ''});
  const saveMain = async (row, values) => {
    await write(sheetName, row, values, mainHeaders);
    rows[row-1] ||= [];
    for (const [key,value] of Object.entries(values)) if (mainHeaders.includes(key)) rows[row-1][mainHeaders.indexOf(key)] = value;
  };
  const reserve = reserveItems({ index, parseId, nextRow: Math.max(2, rows.length + 1),
    onExisting: (row, id) => saveMain(row, {
      ...(backfillId && !String(rows[row-1]?.[mainHeaders.indexOf(idColumn)] ?? '').trim() ? { [idColumn]: id } : {}),
      ...tracked(row),
    }), save: async (row, id) => {
    if (row > rowCount) {
      const length = Math.max(100, row - rowCount);
      await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: [{ appendDimension: { sheetId: target.sheetId, dimension: 'ROWS', length } }] } });
      rowCount += length;
    }
    // Populate tracking fields only when these columns already exist. Preserve
    // the original first-tracked timestamp and all manually maintained fields.
    await saveMain(row, { [idColumn]: id, [urlColumn]: appUrl(id), ...tracked(row) });
  } });
  let errors = 0;
  for (const { row, developer, duplicateRows = [], invalid, previous } of plan) {
    if (invalid) {
      await write(sourceSheet, row, { sync_status: 'Eroare — link de developer invalid' }, headers); errors++; continue;
    }
    if (previous) {
      const reused = duplicateSourceValues(previous.row, previous.result);
      for (const sourceRow of [row, ...duplicateRows]) {
        try { await write(sourceSheet, sourceRow, reused, headers); }
        catch { errors++; console.log('Eroare la actualizarea statusului unui link duplicat.'); }
      }
      console.log('Link nou duplicat: catalogul verificat anterior a fost reutilizat.');
      continue;
    }
    let result;
    try {
      const { ids, capped = false, incomplete: discoveryIncomplete = false, name } = await discover(developer.id, developer);
      const unique = [...new Set(ids.map(parseId).filter(Boolean))];
      activeDeveloperUrl = developer.url;
      let added = 0, found = 0, incomplete = capped || discoveryIncomplete;
      if (validateNew) {
        for (const id of unique) {
          if (!index.has(id)) {
            try { if (!await validateNew(id)) continue; }
            catch { incomplete = true; if (shouldStop?.()) break; continue; }
          }
          found++;
          added += await reserve([id]);
        }
      } else {
        found = unique.length;
        added = await reserve(unique);
      }
      if (process.env.ASSERT_NO_ADDITIONS === '1' && added !== 0) throw new Error('unexpected_new_items_on_replay');
      result = { name, last_checked: timestamp(), games_found: found, games_added: added,
        sync_status: incomplete ? incompleteStatus : found ? 'OK' : emptyStatus };
      if (incomplete) errors++;
      console.log('Catalog verificat; intrarile noi sunt disponibile in fila principala.');
    } catch {
      result = { last_checked: timestamp(), sync_status: 'Eroare — descoperire incompleta; intrarile existente sunt pastrate' };
      errors++;
      console.log('Descoperire incompleta; verifica fila de developeri.');
    }
    // Update all equivalent source rows using the same actual result, even if a
    // later developer is throttled. Do not query or import the catalog twice.
    await write(sourceSheet, row, result, headers);
    for (const duplicateRow of duplicateRows) {
      try { await write(sourceSheet, duplicateRow, duplicateSourceValues(row, result), headers); }
      catch { errors++; console.log('Eroare la actualizarea statusului unui link duplicat.'); }
    }
    if (shouldStop?.()) { console.log('Descoperire oprita controlat din cauza limitarii traficului.'); errors++; break; }
    await new Promise(resolve => setTimeout(resolve, delayMs));
  }
  if (errors) process.exitCode = 1;
}
