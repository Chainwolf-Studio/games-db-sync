import assert from 'node:assert/strict';
import { parseItchio, fetchPublishedAt, fetchGame as itch } from './sync-itchio.js';
import { parseGamejolt, fetchGame as gj } from './sync-gamejolt.js';
import { convertPriceToEur, fetchPublic, columnLetter } from './platform-sync.js';

const panel = '<h1 class="game_title">Game &amp; Test</h1><div class="game_info_panel_widget"><table><tr><td>Status</td><td>In development</td></tr><tr><td>Author</td><td>Studio</td></tr></table></div>';
const offer = price => '<script type="application/ld+json">'+JSON.stringify({'@type':'Product',offers:{price,priceCurrency:'USD'}})+'</script>';
let result = parseItchio(panel+offer(0));
assert.equal(result.data.price_current, '');
assert.equal(result.data.name, 'Game & Test');
assert.equal(parseItchio(panel+offer('7.99')).data.price_current,'7,99');
assert.equal(parseItchio(panel.replace('In development','Released')+offer(0)).data.price_current,'Free');
assert.equal(parseItchio(panel+'<div class="game_comments_widget"><div class="page_label topic_pager">of 1</div><div class="community_post"></div><div class="community_post is_reply"></div></div>').data.comment_count,1);
assert.equal(parseItchio(panel+'<div class="game_comments_widget"><div class="topic_pager"><span class="page_label">Viewing 1 to 40 of 7,092</span></div></div>').data.comment_count,7092);
assert.equal(parseItchio(panel).data.comment_count,undefined);
assert.throws(()=>parseItchio('<h1>Just a moment...</h1>'));

const zeroBootstrap = '<script>init_ViewGame("#view", {"game":{"id":1,"actual_price":0,"min_price":0,"type":1}});</script>';
const downloadNow = '<div class="buy_row"><a class="buy_btn">Download Now</a>Name your own price</div>';
assert.equal(parseItchio(panel.replace('In development','Released')+zeroBootstrap+downloadNow).data.price_current,'Free');
assert.equal(parseItchio(panel+zeroBootstrap+downloadNow).data.price_current,'Free');
assert.equal(parseItchio(panel+zeroBootstrap).data.price_current,'');
assert.equal(parseItchio(panel+zeroBootstrap+'<div class="demo_download"><div class="upload_list"><div class="upload"></div></div></div>').data.price_current,'');
assert.equal(parseItchio(panel+zeroBootstrap+'<div class="upload_list"><div class="upload"></div></div>').data.price_current,'Free');
assert.equal(parseItchio(panel+zeroBootstrap+'<div class="html_embed_widget"></div>').data.price_current,'Free');
assert.equal(parseItchio(panel.replace('In development','Released')+'<script>init_ViewGame("#view", {"game":{"actual_price":799,"min_price":799}});</script>').data.price_current,'');
assert.equal(parseItchio(panel+zeroBootstrap+downloadNow+offer('7.99')).data.price_current,'7,99');


const dated = (label, markup, status = 'Released') => panel.replace('In development',status).replace('</table>', '<tr><td>'+label+'</td><td>'+markup+'</td></tr></table>');
assert.equal(parseItchio(dated('Release date','<abbr title="23 December 2020 @ 05:00 UTC">Dec 23, 2020</abbr>')).data.release_date,'2020-12-23');
assert.equal(parseItchio(dated('Release date','<time datetime="2024-06-15T12:30:00Z">yesterday</time>')).data.release_date,'2024-06-15');
assert.equal(parseItchio(dated('Release date','Jun 15, 2024')).data.release_date,'2024-06-15');
assert.equal(parseItchio(dated('Published','<abbr title="15 June 2024 @ 12:30 UTC">yesterday</abbr>')).data.release_date,'2024-06-15');
assert.equal(parseItchio(dated('Published','<abbr title="15 June 2024 @ 12:30 UTC">yesterday</abbr>','In development')).data.release_date,undefined);
assert.equal(parseItchio(dated('Updated','<abbr title="15 June 2024 @ 12:30 UTC">yesterday</abbr>')).data.release_date,undefined);
assert.equal(parseItchio(panel).data.release_date,undefined);
assert.equal(parseItchio(dated('Release date','not a date')).data.release_date,undefined);


const steamDescription = '<div class="formatted_description"><a href="https://store.steampowered.com/app/12345/Game/">Steam</a></div>';
assert.equal(parseItchio(panel+steamDescription).data.has_steam,true);
assert.equal(parseItchio(panel).data.has_steam,false);
assert.equal(parseItchio(panel+'<div class="formatted_description"><iframe src="https://store.steampowered.com/widget/12345/"></iframe></div>').data.has_steam,true);
assert.equal(parseItchio(panel+'<div class="game_info_panel_widget"><a href="//store.steampowered.com/app/12345">Steam</a></div>').data.has_steam,true);
assert.equal(parseItchio(panel+'<div class="game_comments_widget"><a href="https://store.steampowered.com/app/12345">Steam</a></div>').data.has_steam,false);
assert.equal(parseItchio(panel+'<div class="formatted_description"><a href="https://store.steampowered.com.evil.example/app/12345">Fake</a></div>').data.has_steam,false);
assert.equal(parseItchio(panel+'<div class="formatted_description"><a href="javascript:alert(1)">Other</a></div>').data.has_steam,false);

const game={id:1,title:'Game',development_status:2,like_count:0,follower_count:12,developer:{display_name:'Studio',follower_count:999},published_on:1600000000000};
const pack={id:2,status:'active',title:'Game Demo'};
const overview={profileCount:123456,packages:[pack],sellables:[{type:'free',primary:true,title:'Game Demo',resource:pack}],microdata:{}};
result=parseGamejolt({game,commentsCount:0},overview);
assert.equal(result.data.price_current,'');
assert.equal(result.data.followers,12);
assert.equal(result.data.view_count,123456);
assert.equal(result.data.comment_count,0);
assert.equal(result.data.like_count,0);
assert.equal(result.data.release_date,'2020-09-13');
assert.equal(result.data.published_date,undefined);
assert.equal(parseGamejolt({game}).data.release_date,'2020-09-13');
assert.equal(parseGamejolt({game}).data.price_current,undefined);
const full={...pack,title:'Game'};
const paid={...overview,packages:[full],sellables:[{type:'paid',title:'Game',resource:full,pricings:[{amount:799,currency_code:'USD'}]}]};
assert.equal(parseGamejolt({game},paid).data.price_current,'7,99');
const noCurrency={...paid,sellables:[{...paid.sellables[0],pricings:[{amount:'799'}]}]};
assert.equal(parseGamejolt({game},noCurrency).data.price_current,'7,99');
assert.equal(parseGamejolt({game},noCurrency).data.price_currency,'USD');
assert.equal(parseGamejolt({game:{...game,development_status:1}}, {...paid,sellables:[{type:'free',resource:full}]}).data.price_current,'Free');
for(const url of ['https://evil.example/game','http://a.itch.io/game','https://a.itch.io/game/devlog/1']) await assert.rejects(itch(url));
await assert.rejects(gj('https://evil.example/games/game/1'));
assert.equal(columnLetter(26),'AA');
assert.equal(columnLetter(701),'ZZ');

const originalFetch = globalThis.fetch;
const originalTimeout = globalThis.setTimeout;
const calls = [];
try {
  globalThis.fetch = async (url, options) => {
    calls.push({url:String(url),options});
    return new Response('{"ok":true}');
  };
  await fetchPublic('https://author.itch.io/game', 'text', {itchioCookie:'test_session=placeholder'});
  assert.equal(calls[0].options.headers.Cookie,'test_session=placeholder');
  assert.equal(calls[0].options.redirect,'error');
  await fetchPublic('https://gamejolt.com/site-api/test','json').catch(()=>{});
  assert.equal(calls[1].options.headers.Cookie,undefined);
  for (const target of ['https://evil.example/game','http://author.itch.io/game','https://author.itch.io.evil.example/game']) {
    await assert.rejects(fetchPublic(target,'text',{itchioCookie:'test_session=placeholder'}));
  }
  await assert.rejects(fetchPublic('https://author.itch.io/game','text',{itchioCookie:'invalid\r\nheader'}));
  await assert.rejects(fetchPublic('https://author.itch.io/game','text',{itchioCookie:'test_session=\u2026'}),
    error=>error.message==='ITCHIO_COOKIE contine caractere nepermise pentru un cookie HTTP');
  assert.equal(calls.length,2);
  globalThis.setTimeout = (fn, _ms, ...args) => originalTimeout(fn,0,...args);
  globalThis.fetch = async () => { throw new Error('sensitive request details test_session=placeholder'); };
  await assert.rejects(fetchPublic('https://author.itch.io/game','text',{itchioCookie:'test_session=placeholder'}),
    error=>error.message==='Cererea autentificata itch.io a esuat');
} finally {
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalTimeout;
}

const apiFetch = globalThis.fetch;
const apiRequests = [];
try {
  globalThis.fetch = async (url, options) => {
    apiRequests.push({url:String(url),options});
    if (String(url).endsWith('/data.json')) return Response.json({id:123});
    return Response.json({game:{id:123,published_at:'2021-06-30 23:46:45'}});
  };
  const metaA='<meta name="itch:path" content="games/123">';
  const metaB="<meta content='games/123' name='itch:path'>";
  assert.equal(await fetchPublishedAt('https://author.itch.io/game',metaA,'test-api-key'),'2021-06-30');
  assert.equal(apiRequests.length,1);
  assert.equal(apiRequests[0].url,'https://itch.io/api/1/key/game/123');
  assert.equal(apiRequests[0].options.headers.Authorization,'Bearer test-api-key');
  assert.equal(apiRequests[0].options.redirect,'error');
  assert.equal(await fetchPublishedAt('https://author.itch.io/game',metaB,'test-api-key'),'2021-06-30');
  assert.equal(await fetchPublishedAt('https://author.itch.io/game','','test-api-key'),'2021-06-30');
  assert.ok(apiRequests.some(request=>request.url==='https://author.itch.io/game/data.json'&&!request.options?.headers?.Authorization));
  const before = apiRequests.length;
  assert.equal(await fetchPublishedAt('https://author.itch.io/game',metaA,''),null);
  assert.equal(apiRequests.length,before);
  await assert.rejects(fetchPublishedAt('https://evil.example/game',metaA,'test-api-key'));
  globalThis.fetch = async () => Response.json({errors:['permission denied']});
  assert.equal(await fetchPublishedAt('https://author.itch.io/game',metaA,'test-api-key'),null);
  globalThis.fetch = async () => Response.json({game:{id:999,published_at:'2021-06-30 23:46:45'}});
  assert.equal(await fetchPublishedAt('https://author.itch.io/game',metaA,'test-api-key'),null);
  globalThis.fetch = async () => Response.json({game:{id:123,published_at:'2021-02-30 12:00:00'}});
  assert.equal(await fetchPublishedAt('https://author.itch.io/game',metaA,'test-api-key'),null);
  globalThis.fetch = async () => { throw new Error('private request details test-api-key'); };
  assert.equal(await fetchPublishedAt('https://author.itch.io/game',metaA,'test-api-key'),null);
} finally {
  globalThis.fetch = apiFetch;
}


const currencyFetch = globalThis.fetch;
let currencyRequests = 0;
try {
  globalThis.fetch = async () => { currencyRequests++; return Response.json({rates:{USD:1.25,GBP:0.8}}); };
  const conversion = (price,currency) => convertPriceToEur({data:{price_current:price,price_currency:currency},warnings:[]});
  let converted=await conversion('10,00','USD');
  assert.equal(converted.data.price_current,'8,00 €');
  assert.equal(converted.data.price_currency,'EUR');
  assert.equal((await conversion('10,00','GBP')).data.price_current,'12,50 €');
  assert.equal((await conversion('10,00','EUR')).data.price_current,'10,00 €');
  assert.equal((await conversion('0,00','USD')).data.price_current,'Free');
  assert.deepEqual((await conversion('Free','USD')).data,{price_current:'Free',price_currency:'EUR'});
  assert.deepEqual((await conversion('','')).data,{price_current:'',price_currency:''});
  converted=await conversion('10,00','XYZ');
  assert.equal(converted.data.price_current,undefined);
  assert.equal(converted.data.price_currency,undefined);
  assert.equal(converted.warnings.length,1);
  assert.equal((await conversion('invalid','USD')).data.price_current,undefined);
  assert.equal(currencyRequests,1);
} finally { globalThis.fetch=currencyFetch; }

console.log('Platform parsing, API dates and EUR conversion checks passed');
