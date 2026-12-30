import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSteamDeveloper, steamAppId, creatorName, parseCatalogPage, steamDiscoveryClient } from './steam-discovery.js';
import { itemIndex, reserveItems, groupDeveloperSources } from './mobile-developer-sync.js';

const root='https://store.steampowered.com';
const creator=root+'/developer/Breadcrumbs';
const card=(id,kind='creator')=>kind==='creator'
  ? '<div class="recommendation"><a class="store_capsule" data-ds-appid="'+id+'" data-ds-itemkey="App_'+id+'" href="'+root+'/app/'+id+'/"></a></div>'
  : '<a class="search_result_row" data-ds-appid="'+id+'" href="'+root+'/app/'+id+'/"></a>';
const page=(ids,total,start,kind)=>({success:1,total_count:total,start,results_html:ids.map(id=>card(id,kind)).join('')});
const meta='<html><head><title>Steam Developer: Breadcrumbs Interactive</title></head><body class="creatorhome"></body></html>';

test('supports explicit creator, publisher and developer/publisher search links; strips filters',()=>{
  assert.equal(parseSteamDeveloper(creator+'/?l=english').id,'creator:developer:breadcrumbs');
  assert.equal(parseSteamDeveloper(root+'/publisher/galacticcrowsinc').role,'publisher');
  const s=parseSteamDeveloper(root+'/search/?developer=Sand%20Sailor%20Studio&category1=21&hide_ignored=1');
  assert.equal(s.name,'Sand Sailor Studio');assert.equal(s.role,'developer');
  assert.equal(parseSteamDeveloper(root+'/search/?publisher=Name').role,'publisher');
  for(const u of ['https://steam.example/developer/test',root+'/app/3815000',root+'/search/?term=foo',root+'/search/?developer=a&publisher=b',root+'/search/?developer=a&developer=b',root+'/developer/a/admin'])assert.throws(()=>parseSteamDeveloper(u));
});
test('Steam canonical IDs and existing store_url dedup',async()=>{
  for(const v of ['3815000',3815000,root+'/app/3815000/Geamana_Village/?x=1'])assert.equal(steamAppId(v),'3815000');
  for(const v of [0,'-1','1.5',root+'/sub/3815000','https://evil.example/app/3815000','4294967296'])assert.equal(steamAppId(v),null);
  const rows=[['appid','store_url','manual'],['3815000','','keep'],['',root+'/app/1966200/','keep']];
  const index=itemIndex(rows[0],rows,'appid',steamAppId,'store_url');
  assert.equal(index.get('3815000'),2);assert.equal(index.get('1966200'),3);
  const saved=[];
  const reserve=reserveItems({index,nextRow:4,parseId:steamAppId,save:async(row,id)=>saved.push([row,id])});
  assert.equal(await reserve(['3815000','1966200','888530','888530']),1);
  assert.equal(await reserve(['888530']),0);assert.deepEqual(saved,[[4,'888530']]);
});
test('parses only filtered result rows, ignores unrelated featured links, validates counts',()=>{
  const p=page(['888530'],1,0,'creator');p.results_html+='<a data-ds-appid="1462090" href="'+root+'/app/1462090/"></a>';
  assert.deepEqual(parseCatalogPage(p,'creator',0),{ids:['888530'],total:1});
  assert.throws(()=>parseCatalogPage(page([],2,0,'creator'),'creator',0));
  assert.throws(()=>parseCatalogPage(page(['1'],2,1,'creator'),'creator',0));
  assert.equal(creatorName(meta),'Breadcrumbs Interactive');
  assert.throws(()=>creatorName('<title>Steam Store</title>'));
});
test('released and upcoming tabs paginated separately with game filter',async()=>{
  const source=parseSteamDeveloper(creator); const requests=[];
  const fetcher=async url=>{
    const u=new URL(url);requests.push(u);
    if(u.pathname.endsWith('/Breadcrumbs/'))return new Response(meta);
    const start=Number(u.searchParams.get('start'));
    assert.equal(u.searchParams.get('app_types'),'game');
    if(u.searchParams.get('sort')==='newreleases') return Response.json(start===0?page(['888530'],2,0,'creator'):page(['20'],2,1,'creator'));
    if(u.searchParams.get('sort')==='upcoming') return Response.json(page(['1966200'],1,0,'creator'));
    throw Error('unexpected');
  };
  const out=await steamDiscoveryClient(fetcher,async()=>{}).discover(source.id,source);
  assert.deepEqual(out,{ids:['888530','20','1966200'],capped:false,name:'Breadcrumbs Interactive'});
  assert.equal(requests.length,4);
});
test('search filters category1=998, retains upcoming results, paginates',async()=>{
  const source=parseSteamDeveloper(root+'/search/?developer=Sand%20Sailor%20Studio');
  const client=steamDiscoveryClient(async url=>{
    const u=new URL(url);
    assert.equal(u.pathname,'/search/results/');assert.equal(u.searchParams.get('category1'),'998');assert.equal(u.searchParams.get('developer'),'Sand Sailor Studio');
    assert.equal(u.searchParams.has('hide_preorder'),false);
    const start=Number(u.searchParams.get('start'));
    return Response.json(start===0?page(['1898300'],2,0,'search'):page(['865980'],2,1,'search'));
  },async()=>{});
  assert.deepEqual(await client.discover(source.id,source),{ids:['1898300','865980'],capped:false,name:'Sand Sailor Studio'});
});
test('repeated/empty page stops safely and marks incomplete rather than looping',async()=>{
  const source=parseSteamDeveloper(root+'/search/?developer=Studio');let calls=0;
  const client=steamDiscoveryClient(async url=>{
    calls++;const start=Number(new URL(url).searchParams.get('start'));return Response.json(page(['10'],4,start,'search'));
  },async()=>{});
  assert.deepEqual(await client.discover(source.id,source),{ids:['10'],capped:true,name:'Studio'});assert.equal(calls,2);
});
test('partial upcoming tab does not discard confirmed released titles',async()=>{
  const source=parseSteamDeveloper(creator);
  const client=steamDiscoveryClient(async url=>{
    const u=new URL(url);if(u.pathname.endsWith('/Breadcrumbs/'))return new Response(meta);
    if(u.searchParams.get('sort')==='upcoming')return new Response('',{status:503});
    return Response.json(page(['888530'],1,0,'creator'));
  },async()=>{});
  assert.deepEqual(await client.discover(source.id,source),{ids:['888530'],capped:true,name:'Breadcrumbs Interactive'});
});
test('appdetails independently rejects demos DLC music and accepts upcoming game',async()=>{
  const types={'1':'game','2':'demo','3':'dlc','4':'music'};
  const client=steamDiscoveryClient(async url=>{
    const id=new URL(url).searchParams.get('appids');
    return Response.json({[id]:{success:true,data:{steam_appid:Number(id),type:types[id],release_date:{coming_soon:true}}}});
  },async()=>{});
  assert.equal(await client.validateNew('1'),true);
  for(const id of ['2','3','4'])assert.equal(await client.validateNew(id),false);
  await assert.rejects(client.validateNew('5'));
});
test('429 stops more network requests',async()=>{
  let count=0;const client=steamDiscoveryClient(async()=>{count++;return new Response('',{status:429});},async()=>{});
  await assert.rejects(client.validateNew('1'));assert.equal(client.rateLimited,true);
  await assert.rejects(client.validateNew('2'));assert.equal(count,1);
});

test('numeric creator URLs and their descriptive aliases normalize to the same source',()=>{
  const base=root+'/curator/44750800';
  const parsed=parseSteamDeveloper(base);
  assert.equal(parsed.id,'creator:curator:44750800');
  assert.equal(parsed.url,base+'/');
  assert.deepEqual(parseSteamDeveloper(base+'-Street-Art-Studios/?l=english'),parsed);
  for(const u of [root+'/curator/0',root+'/curator/4294967296',root+'/curator/abc',base+'/admin',base+'/lists'])assert.throws(()=>parseSteamDeveloper(u));
});
test('numeric creator homepage is accepted, but ordinary review curator is rejected',async()=>{
  const html='<html><head><title>Steam Curator: Street Art Studios</title></head><body class="curator creatorhome"><script>var g_bIsCreatorHome = true;</script></body></html>';
  assert.equal(creatorName(html),'Street Art Studios');
  assert.throws(()=>creatorName(html.replace('= true','= false')));
  assert.throws(()=>creatorName(html.replace('curator creatorhome','curator')));
  const source=parseSteamDeveloper(root+'/curator/44750800-Street-Art-Studios');
  const client=steamDiscoveryClient(async url=>{
    const u=new URL(url);
    if(u.pathname==='/curator/44750800/')return new Response(html);
    assert.equal(u.pathname,'/curator/44750800/ajaxgetfilteredrecommendations/');
    assert.equal(u.searchParams.get('app_types'),'game');
    return Response.json(u.searchParams.get('sort')==='upcoming'?page(['1966200'],1,0,'creator'):page(['4342570'],1,0,'creator'));
  },async()=>{});
  assert.deepEqual(await client.discover(source.id,source),{ids:['4342570','1966200'],capped:false,name:'Street Art Studios'});
});
test('unrelated curator is rejected before fetching any game recommendations',async()=>{
  const source=parseSteamDeveloper(root+'/curator/12345');
  let calls=0;
  const client=steamDiscoveryClient(async()=>{
    calls++;return new Response('<title>Steam Curator: Reviews</title><body class="curator"><script>var g_bIsCreatorHome = false;</script></body>');
  },async()=>{});
  await assert.rejects(client.discover(source.id,source));assert.equal(calls,1);
});

test('new-only Steam discovery leaves checked source rows untouched and reuses equivalent creator aliases',()=>{
  const header=['developer_url','name','enabled','last_checked','sync_status','games_found','games_added'];
  const rows=[header,
    [root+'/curator/44750800-Street-Art-Studios','Example','','old','OK',7,0],
    [root+'/curator/44750800?l=english'],
    [root+'/developer/Breadcrumbs'],
    [root+'/search/?developer=Example','',true,'old','Partial — unavailable'],
    [root+'/publisher/Example','',false],
  ];
  const plan=groupDeveloperSources(rows,header,parseSteamDeveloper,new Set(),{newOnly:true});
  assert.deepEqual(plan.map(g=>[g.row,g.previous?.row]),[[3,2],[4,undefined]]);
});
