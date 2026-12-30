import test from 'node:test';
import assert from 'node:assert/strict';
import { epicSlug, parseEpic, epicClient } from './epicgames-data.js';

const slug='test-game-123abc', id='a'.repeat(32);
const tags=[{id:'1',groupName:'genre'},{id:'2',groupName:'feature'},{id:'3',groupName:'platform'}];
const offer={id,title:'Test Game',offerType:'BASE_GAME',developerDisplayName:'Dev',publisherDisplayName:'Pub',
  pcReleaseDate:'2024-06-01T10:00:00Z',releaseDate:'2024-08-01T10:00:00Z',offerMappings:[{pageSlug:slug}],
  tags:[{id:'1',name:'Adventure'},{id:'2',name:'Co-op'},{id:'3',name:'Windows'},{id:'999',name:'Great for Beginners'}],
  keyImages:[{type:'OfferImageTall',url:'https://example.com/tall.jpg'},{type:'OfferImageWide',url:'https://example.com/wide.jpg'}]};
const price=(current,original,currencyCode='EUR')=>({offerId:id,price:{currencyCode,discountPrice:current,originalPrice:original}});
const run=(extra={})=>parseEpic({slug,id,offer,tags,now:Date.parse('2026-12-20T12:00:00Z'),...extra});

test('accepts canonical and localized product links and rejects invalid destinations',()=>{
  assert.equal(epicSlug('https://store.epicgames.com/p/'+slug+'?lang=ro#detail'),slug);
  assert.equal(epicSlug('https://store.epicgames.com/en-US/p/'+slug),slug);
  for(const u of ['http://store.epicgames.com/p/'+slug,'https://evil.example/p/'+slug,'https://store.epicgames.com@evil.example/p/'+slug,'https://store.epicgames.com/browse','https://store.epicgames.com/p/a/b','https://user@store.epicgames.com/p/'+slug]) assert.throws(()=>epicSlug(u));
});
test('correct PC release date, grouped tags, image, EUR discounts and distinct ratings',()=>{
  const {data,warnings}=run({prices:{DE:price(1499,1999)},polls:{averageRating:4.58},critics:{criticAverage:75,recommendPercentage:59}});
  assert.equal(data.release_date,'2024-06-01');assert.equal(data.status,'Released');
  assert.equal(data.genres,'Adventure');assert.equal(data.features,'Co-op');assert.equal(data.platforms,'Windows');
  assert.equal(data.capsule_image,'https://example.com/wide.jpg');assert.equal(data.price_current,'14,99 €');
  assert.equal(data.price_original,'19,99 €');assert.equal(data.price_discount,25);
  assert.equal(data.review_rating,4.58);assert.equal(data.opencritic_score,75);assert.equal(data.opencritic_recommend,59);
  assert.deepEqual(warnings,[]);
});
test('DE unavailable uses valid FR EUR price, not a blocked offer',()=>{
  const {data,warnings}=run({offer:{...offer,countriesBlacklist:['DE']},prices:{DE:price(100,100),FR:price(269,269)}});
  assert.equal(data.price_current,'2,69 €');assert.ok(warnings.includes('pret EUR din regiunea FR'));
});
test('missing prices and ratings leave existing cells intact',()=>{
  const {data}=run({prices:{DE:price(200,200,'USD')},polls:{averageRating:null}});
  assert.equal(data.price_current,undefined);assert.equal(data.review_rating,undefined);assert.equal(data.opencritic_score,undefined);
});
test('free released game and temporary 100% discount',()=>{
  assert.equal(run({prices:{DE:price(0,0)}}).data.price_current,'Free');
  assert.equal(run({prices:{DE:price(0,1000)}}).data.price_discount,100);
});
test('unreleased free placeholder does not become price Free, paid preorder allowed',()=>{
  const future={...offer,releaseDate:'2027-01-01T00:00:00Z',pcReleaseDate:'2027-01-01T00:00:00Z'};
  const free=run({offer:future,prices:{DE:price(0,0)}}).data;
  assert.equal(free.status,'Coming Soon');assert.equal(free.price_current,'');assert.equal(free.price_original,'');
  assert.equal(run({offer:future,prices:{DE:price(1499,1499)}}).data.price_current,'14,99 €');
});
test('no release evidence means a zero placeholder is not free',()=>{
  const uncertain={...offer,releaseDate:null,pcReleaseDate:null,effectiveDate:null};
  assert.equal(run({offer:uncertain,prices:{DE:price(0,0)}}).data.price_current,undefined);
  assert.equal(run({offer:{...uncertain,tags:[{id:'1310',name:'EARLY ACCESS'}]},prices:{DE:price(0,0)}}).data.price_current,'Free');
});
test('reject demos and unrelated offers',()=>{
  for(const o of [{...offer,offerType:'DEMO'},{...offer,isCodeRedemptionOnly:true},{...offer,offerMappings:[{pageSlug:'other'}]}]) assert.throws(()=>run({offer:o}));
});
const envelope = data => Response.json({data,meta:{}});
const gameUrl='https://store.epicgames.com/p/'+slug;
const testKey='test-egdata-key';
test('v1 client authenticates exact slug, unwraps data, paces requests and caches tags',async()=>{
  const paths=[],delays=[];
  const fetcher=async (url,options)=>{
    const u=new URL(url),p=u.pathname+u.search;paths.push(p);
    assert.equal(u.origin,'https://api.egdata.app');
    assert.equal(options.headers['X-API-Key'],testKey);
    assert.equal(options.redirect,'error');
    if(p.startsWith('/v1/offer-by-slug/'))return envelope({id});
    if(p==='/v1/offers/'+id+'?locale=en-US')return envelope({...offer,countriesBlacklist:['DE']});
    if(p==='/v1/tags')return envelope(tags);
    if(p.endsWith('/polls'))return envelope({poll:{averageRating:4.6}});
    if(p.endsWith('/ratings'))return envelope({criticAverage:75,recommendPercentage:59});
    if(p.endsWith('/price?country=FR'))return envelope(price(269,269));
    throw Error('unexpected path');
  };
  const client=epicClient(fetcher,async ms=>delays.push(ms),testKey);
  for(let i=0;i<2;i++){
    const result=await client.fetchGame(gameUrl);
    assert.equal(result.data.price_current,'2,69 €');
    assert.equal(result.data.review_rating,4.6);
    assert.equal(result.data.opencritic_score,75);
    assert.deepEqual(result.warnings,['pret EUR din regiunea FR']);
  }
  assert.equal(paths.filter(x=>x==='/v1/tags').length,1);
  assert.ok(!paths.some(x=>x.endsWith('country=DE')));
  assert.equal(delays.length,paths.length);
  assert.ok(delays.every(ms=>ms>=1100));
});
test('missing or malformed credentials never make an HTTP request',async()=>{
  let calls=0;
  for(const key of ['', 'bad\nheader']){
    const client=epicClient(async()=>{calls++;return envelope({id});},async()=>{},key);
    await assert.rejects(client.fetchGame(gameUrl),/EGDATA_API_KEY/);
  }
  assert.equal(calls,0);
});
test('429 prevents further network requests',async()=>{
  let calls=0;
  const client=epicClient(async()=>{calls++;return new Response('',{status:429});},async()=>{},testKey);
  await assert.rejects(client.fetchGame(gameUrl),/429/);
  assert.equal(client.rateLimited,true);
  await assert.rejects(client.fetchGame(gameUrl),/429/);
  assert.equal(calls,1);
});
test('authentication failure or retired endpoint stops the run, without logging response or key',async()=>{
  for(const status of [401,403,410]){
    let calls=0;
    const client=epicClient(async()=>{calls++;return new Response('private response containing '+testKey,{status});},async()=>{},testKey);
    await assert.rejects(client.fetchGame(gameUrl),error=>error.message.includes(String(status))&&!error.message.includes(testKey));
    assert.ok(client.stopReason);
    assert.equal(client.rateLimited,false);
    await assert.rejects(client.fetchGame(gameUrl));
    assert.equal(calls,1);
  }
});
test('v1 optional 404 or null results do not overwrite existing ratings and prices',async()=>{
  const fetcher=async url=>{
    const p=new URL(url).pathname;
    if(p.startsWith('/v1/offer-by-slug/'))return envelope({id});
    if(p==='/v1/offers/'+id)return envelope(offer);
    if(p==='/v1/tags')return envelope(tags);
    if(p.endsWith('/polls'))return envelope({poll:null});
    return new Response('',{status:404});
  };
  const result=await epicClient(fetcher,async()=>{},testKey).fetchGame(gameUrl);
  assert.equal(result.data.name,offer.title);
  assert.equal(result.data.price_current,undefined);
  assert.equal(result.data.review_rating,undefined);
  assert.equal(result.data.opencritic_score,undefined);
});
test('rejects non-v1 envelopes and never forwards internal response text or credentials',async()=>{
  const client=epicClient(async()=>Response.json({id,private:testKey}),async()=>{},testKey);
  await assert.rejects(client.fetchGame(gameUrl),error=>error.message==='Raspuns EGData v1 invalid'&&!error.message.includes(testKey));
});
