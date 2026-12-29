import assert from 'node:assert/strict';
import {test} from 'node:test';
import {appstoreId,appstoreDeveloper,discoverApple,isAppleGame} from './appstore-discovery.js';
import {packageId,parseDeveloperUrl} from './playstore-discovery.js';
import {itemIndex,reserveItems,groupDeveloperSources,duplicateSourceValues} from './mobile-developer-sync.js';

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

test('Apple developer catalog accepts primary or secondary Games only, excludes apps and other developers, and deduplicates IDs',async()=>{
  const fetcher=async url=>{
    assert.equal(url.searchParams.get('entity'),'software');
    assert.equal(url.searchParams.get('limit'),'200');
    assert.equal(url.searchParams.get('country'),'DE');
    return {ok:true,json:async()=>({results:[
      {wrapperType:'artist',artistId:123,artistName:'Example Studio'},
      {wrapperType:'software',artistId:123,trackId:100,primaryGenreName:'Lifestyle'},
      {wrapperType:'software',artistId:123,trackId:101,primaryGenreName:'Games'},
      {wrapperType:'software',artistId:123,trackId:101,primaryGenreName:'Games'},
      {wrapperType:'software',artistId:123,trackId:102,primaryGenreName:'Entertainment',genres:['Entertainment','Games']},
      {wrapperType:'software',artistId:123,trackId:103,genreIds:['6014','7001']},
      {wrapperType:'software',artistId:123,trackId:104,primaryGenreId:6014},
      {wrapperType:'software',artistId:999,trackId:105,primaryGenreName:'Games'},
      {wrapperType:'software',artistId:123,trackId:106,primaryGenreId:6001},
    ]})};
  };
  assert.deepEqual(await discoverApple('123',fetcher),{ids:['101','102','103','104'],capped:false,name:'Example Studio'});
  await assert.rejects(discoverApple('123',async()=>({ok:false})),/apple_lookup_failed/);
  assert.equal(isAppleGame({primaryGenreName:'Education'}),false);
  assert.equal(isAppleGame({primaryGenreName:' Games '}),true);
});

test('Apple missing categories produce a partial catalog; the 200-item cap considers apps before filtering',async()=>{
  const lookup = results => async()=>({ok:true,json:async()=>({results})});
  assert.deepEqual(await discoverApple('123',lookup([
    {wrapperType:'software',artistId:123,trackId:100},
    {wrapperType:'software',artistId:123,trackId:101,primaryGenreName:'Games'}
  ])),{ids:['101'],capped:false,incomplete:true});
  assert.deepEqual(await discoverApple('123',lookup(Array.from({length:200},(_,i)=>({
    wrapperType:'software',artistId:123,trackId:i+100,primaryGenreName:i===0?'Games':'Lifestyle'
  })))),{ids:['100'],capped:true});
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

test('Play Store equivalent developer links share one catalog and mark each active source row',()=>{
  const headers=['developer_url','name','enabled','last_checked','sync_status','games_found','games_added'];
  const rows=[headers,
    ['https://play.google.com/store/apps/dev?id=123&hl=en-US&gl=US'],
    ['https://play.google.com/store/apps/developer?id=Example+Studio'],
    ['https://play.google.com/store/apps/dev?id=123'],
    ['https://play.google.com/store/apps/developer?id=Example%20Studio&hl=en'],
    ['https://play.google.com/store/apps/dev?id=456','','FALSE'],
    ['https://play.google.com/store/apps/dev?id=456'],
    ['https://play.google.com/store/apps/dev?id=456','','FALSE'],
    ['not a developer link'],
  ];
  const plan=groupDeveloperSources(rows,headers,parseDeveloperUrl);
  assert.deepEqual(plan.map(g=>[g.row,g.developer?.id,g.duplicateRows,g.invalid]),[
    [2,'123',[4],undefined],[3,'Example Studio',[5],undefined],[7,'456',[],undefined],[9,undefined,undefined,true]
  ]);
  assert.deepEqual(groupDeveloperSources(rows,headers,parseDeveloperUrl,new Set(['123'])).map(g=>g.row),[2,9]);
  const result={name:'Studio',last_checked:'now',games_found:8,games_added:2,sync_status:'OK'};
  assert.deepEqual(duplicateSourceValues(2,result),{
    name:'Studio',last_checked:'now',games_found:8,games_added:0,sync_status:'Duplicat — randul 2: OK'
  });
  const partial=duplicateSourceValues(2,{...result,sync_status:'Partial — catalog incomplet'});
  assert.equal(partial.sync_status,'Duplicat — randul 2: Partial — catalog incomplet');
  assert.equal(duplicateSourceValues(2,{last_checked:'now',sync_status:'Eroare'}).games_found,undefined);
});

test('same App Store developer ID from Apple and AppBrain links is queried once',()=>{
  const rows=[['developer_url','enabled'],['https://apps.apple.com/de/developer/id123'],['https://www.appbrain.com/appstore/dev/studio/123']];
  const plan=groupDeveloperSources(rows,rows[0],appstoreDeveloper);
  assert.equal(plan.length,1);
  assert.deepEqual(plan[0].duplicateRows,[3]);
});
