import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fetchRatedApp,structuredRatings,appRatings,positiveCount} from './playstore-ratings.js';
import {trackingValues} from './mobile-tracking.js';

const base={title:'Example',price:2.99,currency:'EUR',appId:'com.example.app'};
const wait=async()=>{};

test('complete DE ratings need no extra requests',async()=>{
  let calls=0;
  const result=await fetchRatedApp(base.appId,{api:{app:async()=>{calls++;return {...base,score:4.34,ratings:1234};}},wait,fetcher:()=>{throw new Error('unexpected_request');}});
  assert.equal(calls,1);
  assert.deepEqual(result.metrics,{rating:4.3,rating_count:1234});
  assert.equal(result.country,'de');
});

test('retry recovers an incomplete response without using alternate storefronts',async()=>{
  let calls=0;
  const result=await fetchRatedApp(base.appId,{api:{app:async({country})=>{assert.equal(country,'de');return ++calls===1?base:{...base,score:4.5,ratings:321};}},wait});
  assert.equal(calls,2);
  assert.equal(result.metrics.rating_count,321);
});

test('JSON-LD accepts exact ratingCount and refuses to substitute textual review counts',()=>{
  const html='<script type="application/ld+json">'+JSON.stringify({'@graph':[{'@type':'SoftwareApplication',aggregateRating:{ratingValue:'4.52',ratingCount:'12345',reviewCount:'81'}}]})+'</script>';
  assert.deepEqual(structuredRatings(html),{rating:4.5,rating_count:12345});
  assert.deepEqual(structuredRatings(html.replace('ratingCount','otherCount')),{});
  assert.equal(positiveCount('12K'),undefined);
  assert.equal(positiveCount(NaN),undefined);
  assert.equal(appRatings({score:NaN,ratings:0}).rating_count,undefined);
});

test('regional fallback keeps its rating/count pair together and leaves EUR price metadata intact',async()=>{
  const countries=[];
  const result=await fetchRatedApp(base.appId,{api:{app:async({country})=>{
    countries.push(country);
    return country==='ro'?{title:'Other language',price:19,currency:'RON',score:4.8,ratings:900}: {...base,score:4.1};
  }},wait,fetcher:async()=>({ok:true,text:async()=>'<html></html>'})});
  assert.deepEqual(countries,['de','de','ro']);
  assert.deepEqual(result.metrics,{rating:4.8,rating_count:900});
  assert.equal(result.country,'ro');
  assert.equal(result.app.currency,'EUR');
  assert.equal(result.app.price,2.99);
});

test('unavailable ratings never produce blank/zero updates that erase prior valid values',async()=>{
  const result=await fetchRatedApp(base.appId,{api:{app:async()=>({...base,score:0,ratings:0})},wait,fetcher:async()=>({ok:false})});
  assert.deepEqual(result.metrics,{});
  const saved={rating:4.5,rating_count:5000};
  for(const [key,value]of Object.entries(result.metrics))if(value!==undefined)saved[key]=value;
  assert.deepEqual(saved,{rating:4.5,rating_count:5000});
});

test('tracking fills only existing columns and preserves first-tracked date and existing source',()=>{
  const headers=['source_developer_url','discovered_at','in_main_playstore','developer'];
  const first=trackingValues({headers,row:[],sourceUrl:'source',timestamp:()=> 'first',flag:'in_main_playstore'});
  assert.deepEqual(first,{source_developer_url:'source',discovered_at:'first',in_main_playstore:true});
  const again=trackingValues({headers,row:['source','first',true,'Manual'],sourceUrl:'other',timestamp:()=> 'later',flag:'in_main_playstore'});
  assert.deepEqual(again,{});
  assert.deepEqual(trackingValues({headers:['developer'],row:['Manual'],sourceUrl:'source',timestamp:()=> 'now',flag:'in_main_playstore'}),{});
});
