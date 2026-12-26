import { load } from 'cheerio';

const STORE = 'https://store.steampowered.com';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const UA = 'Mozilla/5.0 (compatible; GamesDBSync/1.0)';
const pageSize = 50;
const maxPages = 100;

export function steamAppId(value) {
  const raw = String(value ?? '').trim();
  let id = raw;
  if (!/^\d+$/.test(raw)) {
    try {
      const url = new URL(raw);
      if (url.protocol !== 'https:' || url.hostname !== 'store.steampowered.com' ||
          url.username || url.password || url.port) return null;
      id = url.pathname.match(/^\/app\/(\d+)(?:\/|$)/)?.[1];
    } catch { return null; }
  }
  if (!id || !/^\d+$/.test(id)) return null;
  const n = Number(id);
  return Number.isInteger(n) && n > 0 && n <= 0xffffffff ? String(n) : null;
}

export function parseSteamDeveloper(input) {
  let u;
  try { u = new URL(String(input ?? '').trim()); } catch { throw Error('invalid_steam_developer_url'); }
  if (u.protocol !== 'https:' || u.hostname !== 'store.steampowered.com' ||
      u.username || u.password || u.port) throw Error('invalid_steam_developer_url');
  const creator = u.pathname.match(/^\/(developer|publisher)\/([a-z0-9_-]+)\/?$/i);
  if (creator) {
    const role = creator[1].toLowerCase(), vanity = creator[2];
    return { id: 'creator:'+role+':'+vanity.toLowerCase(), kind:'creator', role, vanity,
      url: STORE+'/'+role+'/'+vanity+'/' };
  }
  // Steam also exposes official creator homes under their numeric curator clan ID.
  // Ignore the optional vanity suffix and canonicalize aliases to the numeric URL.
  const curator = u.pathname.match(/^\/curator\/(\d+)(?:-[a-z0-9_-]+)?\/?$/i);
  if (curator) {
    const clan = Number(curator[1]);
    if (!Number.isSafeInteger(clan) || clan < 1 || clan > 0xffffffff) throw Error('invalid_steam_curator_id');
    const id = String(clan);
    return { id:'creator:curator:'+id, kind:'creator', role:'curator', vanity:id,
      url: STORE+'/curator/'+id+'/' };
  }
  if (/^\/search\/?$/.test(u.pathname)) {
    const keys = ['developer','publisher'].filter(k => u.searchParams.has(k));
    if (keys.length !== 1 || u.searchParams.getAll(keys[0]).length !== 1) throw Error('invalid_steam_developer_search');
    const role = keys[0], name = u.searchParams.get(role).trim();
    if (!name || name.length > 200 || /[\x00-\x1f\x7f]/.test(name)) throw Error('invalid_steam_developer_search');
    return { id:'search:'+role+':'+name.toLowerCase(), kind:'search', role, name,
      url: STORE+'/search/?'+new URLSearchParams({[role]:name}) };
  }
  throw Error('invalid_steam_developer_url');
}

export function creatorName(html) {
  const $ = load(html);
  if (!$('body.creatorhome').length) throw Error('invalid_steam_creator_page');
  const title = $('title').first().text().trim().match(/^Steam (Developer|Publisher|Franchise|Curator):\s*(.+)$/i);
  if (!title?.[2]?.trim()) throw Error('invalid_steam_creator_title');
  // A normal Steam curator recommends other people's games. A numeric creator
  // home looks similar, but Steam explicitly marks it as a creator homepage.
  if (title[1].toLowerCase() === 'curator' &&
      !$('script').toArray().some(el => /\b(?:var\s+)?g_bIsCreatorHome\s*=\s*true\b/.test($(el).text())))
    throw Error('steam_curator_not_creator_home');
  return title[2].trim();
}

// Never collect featured items, bundles or DLC merely because their links occur
// somewhere on a creator page: accept only the filtered catalog result rows.
export function parseCatalogPage(payload, kind, expectedStart) {
  const total = Number(payload?.total_count), start = Number(payload?.start);
  if (!payload || Number(payload.success) !== 1 || !Number.isSafeInteger(total) || total < 0 ||
      !Number.isSafeInteger(start) || start !== expectedStart || typeof payload.results_html !== 'string')
    throw Error('invalid_steam_catalog_response');
  const $ = load(payload.results_html);
  const items = kind === 'creator' ? $('.recommendation a.store_capsule[data-ds-appid]') : $('a.search_result_row[data-ds-appid]');
  const ids = [];
  for (const el of items.toArray()) {
    const attr = steamAppId($(el).attr('data-ds-appid'));
    const link = steamAppId($(el).attr('href'));
    if (!attr || attr !== link) throw Error('invalid_steam_catalog_item');
    const key = $(el).attr('data-ds-itemkey');
    if (key && key !== 'App_'+attr) throw Error('invalid_steam_catalog_item');
    ids.push(attr);
  }
  // An empty page is legitimate only at the advertised end of the catalog.
  if (!ids.length && start < total) throw Error('steam_catalog_missing_rows');
  if (ids.length > Math.max(0,total-start)) throw Error('steam_catalog_count_mismatch');
  return { ids, total };
}

export function steamDiscoveryClient(fetcher = fetch, wait = sleep) {
  let throttled = false;
  async function get(url, json = true) {
    if (throttled) throw Error('steam_rate_limited');
    for (let attempt=0;attempt<2;attempt++) {
      let response;
      try {
        response = await fetcher(url,{headers:{'User-Agent':UA,Accept:json?'application/json':'text/html','Accept-Language':'en-US'},signal:AbortSignal.timeout(15000),redirect:'follow'});
      } catch {
        if (attempt===0) { await wait(1000); continue; }
        throw Error('steam_request_failed');
      }
      if(response.status===429) { throttled=true; throw Error('steam_rate_limited'); }
      if(response.status>=500 && attempt===0) { await wait(1000); continue; }
      if(!response.ok) throw Error('steam_http_'+response.status);
      if(response.url && new URL(response.url).origin!==STORE) throw Error('invalid_steam_redirect');
      try { return json ? await response.json() : await response.text(); }
      catch { throw Error('steam_invalid_response'); }
    }
    throw Error('steam_request_failed');
  }
  async function paginate(base, params, kind) {
    const ids = new Set();
    let start=0, total, capped=false;
    for(let page=0;page<maxPages;page++) {
      let result;
      try {
        const query = new URLSearchParams({...params,start:String(start),count:String(pageSize),l:'english',cc:'de'});
        result = parseCatalogPage(await get(base+'?'+query),kind,start);
      } catch(e) {
        if (page===0) throw e;
        capped=true; break;
      }
      if(total!==undefined && total!==result.total) { capped=true; }
      total=result.total;
      const previousSize=ids.size;
      for(const id of result.ids) ids.add(id);
      // A repeated page is a broken pagination response, not permission to loop.
      if(result.ids.length && ids.size===previousSize) { capped=true; break; }
      start+=result.ids.length;
      if(start>=total) return {ids:[...ids],capped:capped || ids.size!==total};
      if(!result.ids.length) {capped=true;break;}
      await wait(500);
    }
    return {ids:[...ids],capped:true};
  }
  async function discover(_id, source) {
    if (!source) throw Error('steam_source_missing');
    if(source.kind==='search') {
      const out=await paginate(STORE+'/search/results/',{[source.role]:source.name,category1:'998',infinite:'1'},'search');
      return {...out,name:source.name};
    }
    const root=source.url;
    const name=creatorName(await get(root+'?'+new URLSearchParams({v1:'1',l:'english',cc:'de'}),false));
    const ids=new Set();
    let capped=false, successes=0;
    for(const sort of ['newreleases','upcoming']) {
      try {
        const result=await paginate(root+'ajaxgetfilteredrecommendations/',{query:'',tagids:'',sort,app_types:'game',curations:'',reset:'false',v1:'1'},'creator');
        result.ids.forEach(id=>ids.add(id)); capped ||= result.capped; successes++;
      } catch { capped=true; }
    }
    if(!successes) throw Error('steam_creator_listing_failed');
    return {ids:[...ids],capped,name};
  }
  async function validateNew(id) {
    if(!steamAppId(id) || throttled) throw Error('steam_validation_unavailable');
    for(const cc of ['de','fr','us']) {
      let data;
      try {
        const query=new URLSearchParams({appids:id,cc,l:'english',filters:'basic,release_date'});
        const response=await get(STORE+'/api/appdetails?'+query);
        data=response?.[id]?.success===true ? response[id].data : null;
      } catch {
        if(throttled) throw Error('steam_rate_limited');
      }
      await wait(600);
      if(data && steamAppId(data.steam_appid)===id && typeof data.type==='string')
        return data.type==='game';
    }
    throw Error('steam_app_type_unconfirmed');
  }
  return {discover,validateNew,get rateLimited(){return throttled;}};
}
