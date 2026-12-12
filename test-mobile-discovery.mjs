import assert from 'node:assert/strict';
import {test} from 'node:test';
import {appstoreId,appstoreDeveloper,discoverApple} from './appstore-discovery.js';
import {packageId} from './playstore-discovery.js';
import {itemIndex,reserveItems} from './mobile-developer-sync.js';

test('App Store app and developer URLs are parsed separately across regions and legacy links',()=>{
  assert.equal(appstoreId('https://apps.apple.com/ro/app/name/id123456?l=ro'),'123456');
  assert.equal(appstoreId('https://itunes.apple.com/us/app/id123456'),'123456');
  assert.equal(appstoreId(123456),'123456');
  assert.equal(appstoreId('https://apps.apple.com/us/developer/name/id123456'),null);
  assert.equal(appstoreId('https://evil.example/app/id123456'),null);
  assert.equal(appstoreDeveloper('https://apps.apple.com/ro/developer/name/id123456').id,'123456');
  assert.equal(appstoreDeveloper('https://www.appbrain.com/appstore/dev/promedia-studio-srl/1481830022').url,'https://apps.apple.com/de/developer/id1481830022');
  assert.throws(()=>appstoreDeveloper('https://apps.apple.com/us/app/id123456'));
});

test('Apple catalog excludes artist wrapper and unrelated developers, deduplicates iOS IDs, keeps non-games',async()=>{
  const fetcher=async url=>{
    assert.equal(url.searchParams.get('entity'),'software');
    assert.equal(url.searchParams.get('limit'),'200');
    assert.equal(url.searchParams.get('country'),'DE');
    return {ok:true,json:async()=>({results:[
      {wrapperType:'artist',artistId:123},
      {wrapperType:'software',artistId:123,trackId:100,primaryGenreName:'Lifestyle'},
      {wrapperType:'software',artistId:123,trackId:100},
      {wrapperType:'software',artistId:123,trackId:101},
      {wrapperType:'software',artistId:999,trackId:102},
    ]})};
  };
  assert.deepEqual(await discoverApple('123',fetcher),{ids:['100','101'],capped:false});
  await assert.rejects(discoverApple('123',async()=>({ok:false})),/apple_lookup_failed/);
});

test('both stores preserve individual-link rows, reserve new IDs once across developers and reruns, and never write manual cells',async()=>{
  for(const [key,parseId,first,second,url] of [
    ['package_id',packageId,'com.example.old','com.example.new','https://play.google.com/store/apps/details?id=com.example.old&hl=ro'],
    ['appstore_id',appstoreId,'100','101','https://apps.apple.com/ro/app/name/id100'],
  ]){
    const headers=[key,'url','name','developer','notes'];
    const rows=[headers,['',url,'Old title','Manual studio','Keep me']];
    const original=JSON.stringify(rows[1]);
    const index=itemIndex(headers,rows,key,parseId);
    const save=async(row,id)=>{rows[row-1]=[id];};
    const reserve=reserveItems({index,nextRow:3,parseId,save});
    assert.equal(await reserve([first,second,second]),1);
    assert.equal(await reserve([first,second]),0);
    const replay=reserveItems({index:itemIndex(headers,rows,key,parseId),nextRow:rows.length+1,parseId,save});
    assert.equal(await replay([first,second]),0);
    assert.equal(rows.length,3);
    assert.equal(JSON.stringify(rows[1]),original);
  }
});

test('failed ID reservation is not treated as an imported item and can be retried',async()=>{
  const index=new Map();let failing=true;
  const reserve=reserveItems({index,nextRow:2,parseId:appstoreId,save:async()=>{if(failing)throw new Error('sheet_failed');}});
  await assert.rejects(reserve(['123']),/sheet_failed/);
  assert.equal(index.has('123'),false);
  failing=false;
  assert.equal(await reserve(['123']),1);
});
