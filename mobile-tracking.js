export function trackingValues({headers, row = [], sourceUrl = '', timestamp, flag = ''}) {
  const result = {};
  const blank = key => !String(row[headers.indexOf(key)] ?? '').trim();
  if (headers.includes('source_developer_url') && blank('source_developer_url') && sourceUrl) result.source_developer_url = sourceUrl;
  if (headers.includes('discovered_at') && blank('discovered_at')) result.discovered_at = timestamp();
  if (flag && headers.includes(flag) && String(row[headers.indexOf(flag)]).toUpperCase() !== 'TRUE') result[flag] = true;
  return result;
}
