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
test('client uses exact slug, correct country and caches tag reference data',async()=>{
  const paths=[];
  const fetcher=async url=>{
    const p=new URL(url).pathname+new URL(url).search;paths.push(p);
    if(p.startsWith('/offer-by-slug/'))return Response.json({id});
    if(p==='/offers/'+id+'?locale=en-US')return Response.json({...offer,countriesBlacklist:['DE']});
    if(p==='/tags')return Response.json(tags);
    if(p.endsWith('/polls'))return Response.json({averageRating:4.6});
    if(p.endsWith('/ratings'))return new Response('',{status:200});
    if(p.endsWith('/price?country=FR'))return Response.json(price(269,269));
    throw Error('unexpected path');
  };
  const client=epicClient(fetcher,async()=>{});
  for(let i=0;i<2;i++){const result=await client.fetchGame('https://store.epicgames.com/p/'+slug);assert.equal(result.data.price_current,'2,69 €');assert.deepEqual(result.warnings,['pret EUR din regiunea FR']);}
  assert.equal(paths.filter(x=>x==='/tags').length,1);assert.ok(!paths.some(x=>x.endsWith('country=DE')));
});
test('429 prevents further network requests',async()=>{
  let calls=0;
  const client=epicClient(async()=>{calls++;return new Response('',{status:429});},async()=>{});
  await assert.rejects(client.fetchGame('https://store.epicgames.com/p/'+slug),/429/);
  assert.equal(client.rateLimited,true);
  await assert.rejects(client.fetchGame('https://store.epicgames.com/p/'+slug),/429/);
  assert.equal(calls,1);
});
