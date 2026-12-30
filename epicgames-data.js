const BASE = 'https://api.egdata.app/v1';
const ID = /^[a-f0-9]{32}$/i;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const clean = v => typeof v === 'string' && v.trim() ? v.trim() : undefined;
const list = a => [...new Set(a.filter(Boolean))].sort().join(', ') || undefined;
const number = (v, max) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : undefined;
export function epicSlug(input) {
  let u;
  try { u = new URL(String(input).trim()); } catch { throw new Error('Link Epic Games invalid'); }
  const m = u.pathname.match(/^\/(?:[a-z]{2}(?:-[a-zA-Z]{2,4})?\/)?p\/([a-z0-9-]+)\/?$/);
  if (u.protocol !== 'https:' || u.hostname !== 'store.epicgames.com' || u.username || u.password || u.port || !m) {
    throw new Error('Foloseste linkul HTTPS store.epicgames.com/p/joc');
  }
  return m[1];
}
function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
}
function eligibility(offer, country) {
  return !offer.countriesBlacklist?.includes(country) &&
    (!offer.countriesWhitelist?.length || offer.countriesWhitelist.includes(country));
}
function actualBase(offer) {
  return ['BASE_GAME', 'PRE_PURCHASE'].includes(offer.offerType) &&
    !offer.isCodeRedemptionOnly;
}
function regionPrice(record, id) {
  const p = record?.price;
  if (record?.offerId !== id || p?.currencyCode !== 'EUR' ||
      !Number.isSafeInteger(p.originalPrice) || p.originalPrice < 0 ||
      !Number.isSafeInteger(p.discountPrice) || p.discountPrice < 0 ||
      p.discountPrice > p.originalPrice) return undefined;
  const euro = amount => amount === 0 ? 'Free' : (amount / 100).toFixed(2).replace('.', ',') + ' €';
  return { price_current: euro(p.discountPrice), price_original: euro(p.originalPrice),
    price_discount: p.originalPrice ? Math.round((p.originalPrice - p.discountPrice) / p.originalPrice * 100) : 0 };
}
export function parseEpic({slug, id, offer, tags, prices = {}, polls, critics, priceLookupFailed = false, now = Date.now()}) {
  if (!ID.test(id) || offer?.id !== id || !clean(offer.title) || !actualBase(offer)) {
    throw new Error('Oferta Epic nu este jocul principal');
  }
  const slugs = [offer.productSlug, offer.urlSlug, ...(offer.offerMappings || []).map(x => x.pageSlug)].filter(Boolean);
  if (!slugs.includes(slug)) throw new Error('Oferta nu corespunde linkului Epic');
  const release = date(offer.pcReleaseDate) || date(offer.releaseDate);
  const storeDate = Date.parse(offer.releaseDate || offer.effectiveDate || offer.pcReleaseDate || '');
  const comingSoon = offer.offerType === 'PRE_PURCHASE' || offer.prePurchase === true || (Number.isFinite(storeDate) && storeDate > now);
  const early = (offer.tags || []).some(t => String(t.id) === '1310' || /^early access$/i.test(t.name || ''));
  const status = comingSoon ? 'Coming Soon' : early ? 'Early Access' :
    Number.isFinite(storeDate) ? 'Released' : undefined;
  const data = { epic_slug: slug, name: clean(offer.title), developer: clean(offer.developerDisplayName),
    publisher: clean(offer.publisherDisplayName), release_date: release, status };
  // Wide capsule is the storefront's landscape offer image, not a screenshot.
  for (const type of ['OfferImageWide','OfferImageTall','Thumbnail']) {
    const image = (offer.keyImages || []).find(x => x.type === type && /^https:\/\//.test(x.url || ''));
    if (image) { data.capsule_image = image.url; break; }
  }
  const warnings = [];
  if (Array.isArray(tags) && tags.length) {
    const groups = new Map(tags.map(t => [String(t.id), t.groupName]));
    for (const [field, group] of [['genres','genre'],['features','feature'],['platforms','platform']]) {
      data[field] = list((offer.tags || []).filter(t => groups.get(String(t.id)) === group).map(t => clean(t.name)));
    }
  } else warnings.push('clasificarea tagurilor indisponibila');
  if (!release) warnings.push('data lansarii indisponibila');
  // Never use a price for a demo, DLC, redemption-only offer or a region where the game is blocked.
  for (const country of ['DE','FR']) {
    if (!eligibility(offer,country)) continue;
    const value = regionPrice(prices[country], id);
    if (!value) continue;
    if (value.price_current === 'Free' && !['Released','Early Access'].includes(status)) break;
    Object.assign(data,value);
    if (country !== 'DE') warnings.push('pret EUR din regiunea FR');
    break;
  }
  if (data.price_current === undefined) {
    if (comingSoon && !priceLookupFailed) Object.assign(data,{price_current:'',price_original:'',price_discount:''});
    else warnings.push('pret EUR indisponibil, valoarea anterioara pastrata');
  }
  const rating = number((polls?.poll || polls)?.averageRating,5);
  if (rating !== undefined && rating > 0) data.review_rating = rating;
  const score = number(critics?.criticAverage,100);
  const recommend = number(critics?.recommendPercentage,100);
  if (score !== undefined) data.opencritic_score = score;
  if (recommend !== undefined) data.opencritic_recommend = recommend;
  return {data,warnings};
}
// EGData retired its unversioned endpoints (HTTP 410). V1 uses project API
// keys and wraps all successful data responses in { data, meta }.
export function epicClient(fetcher = fetch, wait = sleep, apiKey = process.env.EGDATA_API_KEY) {
  let tagCache, stopReason, rateLimited = false;
  const key = String(apiKey || '').trim();
  const validKey = /^[\x21-\x7e]+$/.test(key);
  async function get(path, {optional=false}={}) {
    if (stopReason) throw new Error(stopReason);
    if (!validKey) throw new Error('Lipseste sau este invalid secretul EGDATA_API_KEY');
    for(let i=0;i<2;i++){
      // All requests are sequential, including retries. Stay conservatively
      // below the documented free-tier 60 requests/minute per project.
      await wait(1100);
      let response;
      try {
        response = await fetcher(BASE+path,{headers:{'User-Agent':'GamesDBSync/1.0','Accept':'application/json','X-API-Key':key},redirect:'error',signal:AbortSignal.timeout(12000)});
      } catch {
        if(i===0){await wait(1500);continue;}
        throw new Error('EGData indisponibil temporar');
      }
      if(response.status===429){
        rateLimited=true;stopReason='EGData limitare trafic (429); incearca mai tarziu';
      } else if(response.status===401 || response.status===403) {
        stopReason='EGData autentificare sau permisiuni invalide (HTTP '+response.status+'); verifica EGDATA_API_KEY';
      } else if(response.status===410) {
        stopReason='EGData endpoint retras (HTTP 410); verifica versiunea API';
      }
      if(stopReason) throw new Error(stopReason);
      if(response.status===404 && optional) return null;
      if(response.status>=500 && i===0){await wait(1500);continue;}
      if(!response.ok) throw new Error('EGData HTTP '+response.status);
      try {
        const body = await response.text();
        const payload = JSON.parse(body);
        if (!payload || !Object.hasOwn(payload,'data')) throw new Error('missing envelope');
        return payload.data;
      } catch { throw new Error('Raspuns EGData v1 invalid'); }
    }
    throw new Error('EGData indisponibil');
  }
  return {async fetchGame(input){
    const slug = epicSlug(input);
    const resolved = await get('/offer-by-slug/'+encodeURIComponent(slug));
    const id = resolved?.id ?? resolved?.offerId;
    if(!ID.test(id || '')) throw new Error('Identificator Epic indisponibil');
    const offer = await get('/offers/'+id+'?locale=en-US');
    // Validate identity before making additional requests.
    if(offer?.id!==id || !actualBase(offer)) throw new Error('Oferta Epic nu este jocul principal');
    const ancillary = [];
    async function optional(path,label){
      try{return await get(path,{optional:true});}catch{ancillary.push(label+' indisponibil temporar');return undefined;}
    }
    // A transient tag error can be retried on the next game. No parallel
    // requests: all endpoints count toward the same project's minute quota.
    if (tagCache === undefined) tagCache = await optional('/tags','catalog taguri');
    const tags = tagCache;
    const polls = await optional('/offers/'+id+'/polls','rating jucatori');
    const critics = await optional('/offers/'+id+'/ratings','OpenCritic');
    const prices = {};
    for(const country of ['DE','FR']){
      if(!eligibility(offer,country)) continue;
      prices[country] = await optional('/offers/'+id+'/price?country='+country,'pret '+country);
      if(regionPrice(prices[country],id)) break;
    }
    const result = parseEpic({slug,id,offer,tags,prices,polls,critics,priceLookupFailed:ancillary.some(w=>w.startsWith('pret '))});
    result.warnings.push(...ancillary);
    return result;
  }, get rateLimited(){return rateLimited;}, get stopReason(){return stopReason;}};
}
