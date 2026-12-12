import assert from 'node:assert/strict';
import {test} from 'node:test';
import {planAppStore,lookupAppBatch,appleValues,rowValues,syncAppStoreBatches} from './appstore-sync.js';

const headers=['appstore_id','url','name','developer','publisher','rating_score','rating_count','price','in_app_purchases','notes','sync_status'];
const app=id=>({wrapperType:'software',trackId:Number(id),trackName:'Game '+id,artistName:'Publisher',price:0,currency:'EUR',userRatingCount:123,averageUserRating:4.34});

test('54 apps use two lookups, deduplicate IDs, and commit the first batch before requesting the second',async()=>{
  const rows=[headers,...Array.from({length:54},(_,i)=>[String(i+100)]),['100']];
  let lookups=0,saves=0,pauses=0;
  const result=await syncAppStoreBatches({rows,
    lookup:async ids=>{lookups++;assert(ids.length<=50);if(lookups===2)assert.equal(saves,1);return new Map(ids.map(id=>[id,app(id)]));},
    save:async updates=>{saves++;assert.equal(updates.length,saves===1?51:4);},
    wait:async ms=>{assert.equal(ms,3500);pauses++;},progress:()=>{},timestamp:()=> 'now',
  });
  assert.equal(lookups,2);assert.equal(saves,2);assert.equal(pauses,1);
  assert.deepEqual(result,{processed:54,total:54,unavailable:0,failedBatches:0});
});

test('single links, new-only, explicit targets and limit work independently of failed lookups',()=>{
  const rows=[headers,['','https://apps.apple.com/ro/app/name/id100','Existing'],['101'],['102']];
  assert.deepEqual([...planAppStore(rows,{newOnly:true,limit:1}).selected.keys()],['101']);
  assert.deepEqual([...planAppStore(rows,{targets:new Set(['100'])}).selected.keys()],['100']);
  assert.throws(()=>planAppStore(rows,{limit:-1}));
});

test('batch URL carries multiple app IDs and DE/EUR storefront; response order does not affect matching',async()=>{
  const found=await lookupAppBatch(['100','101','100'],{fetcher:async url=>{
    assert.equal(url.searchParams.get('id'),'100,101');
    assert.equal(url.searchParams.get('country'),'DE');
    assert.equal(url.searchParams.get('limit'),'200');
    return {ok:true,json:async()=>({results:[app('101'),{wrapperType:'artist',artistId:100},app('100'),app('999')]})};
  }});
  assert.deepEqual([...found.keys()],['101','100']);
});

test('missing apps and missing rating fields do not erase saved values or manual cells',async()=>{
  const row=['100','','Old name','Manual studio','Old publisher',4.9,1000,'9,99 €','FALSE','Keep notes'];
  const rows=[headers,row,['101','','Missing game','Manual 2','Publisher 2',4.5,50]];
  let saved;
  await syncAppStoreBatches({rows,lookup:async()=>new Map([['100',{...app('100'),userRatingCount:undefined,averageUserRating:undefined}]]),save:async updates=>{saved=updates;},wait:async()=>{},timestamp:()=> 'now'});
  const values=saved[0].values;
  assert.equal(values.developer,undefined);assert.equal(values.in_app_purchases,undefined);assert.equal(values.notes,undefined);
  assert.equal(values.rating_score,undefined);assert.equal(values.rating_count,undefined);
  assert.deepEqual(Object.keys(saved[1].values),['sync_status']);
  assert.equal(row[3],'Manual studio');assert.equal(row[9],'Keep notes');
  assert.equal(appleValues({trackId:100,price:2.99,currency:'USD'}).price,undefined);
  assert.equal(appleValues({trackId:100}).release_date,undefined);
  assert.deepEqual(rowValues({other:'no',name:'yes'},['name'],[]),{name:'yes'});
});

test('a later Sheet failure keeps earlier checkpoints and does not retry the whole dataset',async()=>{
  const rows=[headers,...Array.from({length:51},(_,i)=>[String(i+100)])];
  let committed=0;
  await assert.rejects(syncAppStoreBatches({rows,lookup:async ids=>new Map(ids.map(id=>[id,app(id)])),save:async updates=>{if(committed)throw new Error('sheet_failed');committed+=updates.length;},wait:async()=>{}}),/sheet_failed/);
  assert.equal(committed,50);
});

test('manual formulas are preserved even when their displayed value is empty',async()=>{
  const rows=[headers,['100','','Existing','','Publisher','','','','']];
  const protectedRows=[headers,['100','','Existing','=IF(TRUE,"","")','Publisher','','','','=IF(TRUE,"","")']];
  let saved;
  await syncAppStoreBatches({rows,protectedRows,lookup:async()=>new Map([['100',app('100')]]),save:async updates=>{saved=updates;},wait:async()=>{}});
  assert.equal(saved[0].values.developer,undefined);
  assert.equal(saved[0].values.in_app_purchases,undefined);
});

test('network retries are bounded and long server rate limits are respected by stopping',async()=>{
  let calls=0;
  const found=await lookupAppBatch(['100'],{fetcher:async()=>{if(++calls===1)throw new TypeError('network');return {ok:true,json:async()=>({results:[app('100')]})};},wait:async()=>{}});
  assert.equal(calls,2);assert.equal(found.size,1);
  calls=0;
  await assert.rejects(lookupAppBatch(['100'],{fetcher:async()=>{calls++;return {ok:false,status:429,headers:{get:()=> '120'}};},wait:async()=>{throw new Error('must_not_retry_early');}}));
  assert.equal(calls,1);
});
