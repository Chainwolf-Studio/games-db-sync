import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { parseInstagramFollowers, parseTikTokFollowers, instagramFollowers, tiktokFollowers, twitterFollowers } from './social-followers.js';
import { needsSocialSync, SOCIAL_PRESENCE_FIELDS } from './social-media.js';

assert.equal(parseInstagramFollowers({data:{user:{edge_followed_by:{count:0}}}}),0);
assert.equal(parseInstagramFollowers({data:{user:{edge_followed_by:{count:1234}}}}),1234);
assert.equal(parseInstagramFollowers({}),null);
assert.equal(parseInstagramFollowers({data:{user:{edge_followed_by:{count:-1}}}}),null);
const tiktok = info => '<script type="application/json" id="__UNIVERSAL_DATA_FOR_REHYDRATION__">'+JSON.stringify({__DEFAULT_SCOPE__:{'webapp.user-detail':{statusCode:0,userInfo:info}}})+'</script>';
assert.equal(parseTikTokFollowers(tiktok({statsV2:{followerCount:'12345'},stats:{followerCount:12300}})),12345);
assert.equal(parseTikTokFollowers(tiktok({statsV2:{followerCount:'0'}})),0);
assert.equal(parseTikTokFollowers(tiktok({stats:{followerCount:9}})),9);
assert.equal(parseTikTokFollowers('<html>Challenge</html>'),null);
assert.equal(parseTikTokFollowers(tiktok({statsV2:{followerCount:'1.2M'}})),null);

const previousFetch = globalThis.fetch;
const previousTimeout = globalThis.setTimeout;
const previousCookies = process.env.X_COOKIES;
let calls = 0;
try {
  globalThis.setTimeout=(fn,_ms,...args)=>previousTimeout(fn,0,...args);
  globalThis.fetch=async()=>{calls++;return Response.json({data:{user:{edge_followed_by:{count:10}}}});};
  assert.equal(await instagramFollowers('cached_profile'),10);
  assert.equal(await instagramFollowers('CACHED_PROFILE'),10);
  assert.equal(calls,1);
  globalThis.fetch=async()=>{calls++;return new Response('',{status:429});};
  assert.equal(await instagramFollowers('blocked_profile'),null);
  assert.equal(await instagramFollowers('another_profile'),null);
  assert.equal(calls,2);
  // A missing data blob is not enough to conclude that TikTok blocked the
  // runner. The next profile must still get a request and its real count.
  globalThis.fetch=async()=>{calls++;return new Response('<html>Profile unavailable</html>');};
  assert.equal(await tiktokFollowers('profile'),null);
  assert.equal(await tiktokFollowers('PROFILE'),null); // cache the failed profile
  assert.equal(calls,3);
  globalThis.fetch=async()=>{calls++;return new Response(tiktok({statsV2:{followerCount:'1234'}}));};
  assert.equal(await tiktokFollowers('other_profile'),1234);
  assert.equal(calls,4);
  // A missing profile, an isolated network error or a 5xx must not prevent
  // collecting other profiles.
  globalThis.fetch=async()=>{calls++;return new Response('',{status:404});};
  assert.equal(await tiktokFollowers('missing_profile'),null);
  globalThis.fetch=async()=>{calls++;throw new Error('test network error');};
  assert.equal(await tiktokFollowers('network_error'),null);
  globalThis.fetch=async()=>{calls++;return new Response('',{status:503});};
  assert.equal(await tiktokFollowers('server_error'),null);
  globalThis.fetch=async()=>{calls++;return new Response(tiktok({statsV2:{followerCount:'0'}}));};
  assert.equal(await tiktokFollowers('zero_followers'),0);
  assert.equal(calls,8);
  // A real access/rate block must still pause further TikTok requests.
  globalThis.fetch=async()=>{calls++;return new Response('',{status:429});};
  assert.equal(await tiktokFollowers('rate_limited'),null);
  assert.equal(await tiktokFollowers('after_rate_limit'),null);
  assert.equal(calls,9);
  delete process.env.X_COOKIES;
  assert.equal(await twitterFollowers('nasa'),null);
  assert.equal(await twitterFollowers('nasa/../other'),null);
} finally {
  globalThis.fetch=previousFetch;
  globalThis.setTimeout=previousTimeout;
  if(previousCookies===undefined)delete process.env.X_COOKIES;
  else process.env.X_COOKIES=previousCookies;
}
const steamSource = await readFile(new URL('./sync-steam.js', import.meta.url), 'utf8');
const socialFunction = steamSource.match(/async function fetchSocial\(appid\)\{[\s\S]*?\n\}/)?.[0];
assert.ok(socialFunction);
const socialData = await vm.runInNewContext(socialFunction+'\nfetchSocial("123")', {
  fetchSteamPageHtml: async () => '<html></html>', extractSocial: () => ({}),
  youtubeSubscribers: async () => 10, blueskyFollowers: async () => 10,
  discordMembers: async () => 10, twitchFollowers: async () => 10,
  twitterFollowers: async () => null, instagramFollowers: async () => 0,
  tiktokFollowers: async () => 123,
});
assert.equal(Object.hasOwn(socialData,'twitter_followers'),false);
assert.equal(socialData.instagram_followers,0);
assert.equal(socialData.tiktok_followers,123);
console.log('Social count parsing, caching and failure-preservation checks passed');


// A completed metadata sync must not exclude a game from its first social sync.
const socialColumns = Object.fromEntries(['appid','name',...SOCIAL_PRESENCE_FIELDS,'tiktok_followers'].map((field,index)=>[field,index]));
assert.equal(needsSocialSync(['123','Already named'],socialColumns),true);
assert.equal(needsSocialSync(['123','Already named',...SOCIAL_PRESENCE_FIELDS.map(()=>'' )],socialColumns),true);
assert.equal(needsSocialSync(['123','Already named',...SOCIAL_PRESENCE_FIELDS.map(()=>false)],socialColumns),false);
assert.equal(needsSocialSync(['123','Already named',...SOCIAL_PRESENCE_FIELDS.map(()=> 'FALSE')],socialColumns),false);
const incompleteRow=['123','Already named',...SOCIAL_PRESENCE_FIELDS.map(()=> 'TRUE')];
incompleteRow[socialColumns.has_tiktok]='';
assert.equal(needsSocialSync(incompleteRow,socialColumns),true);
assert.equal(needsSocialSync(['123','Already named',...SOCIAL_PRESENCE_FIELDS.map(()=> 'TRUE'),''],socialColumns),false);
assert.equal(needsSocialSync(['123','Already named',false],{appid:0,name:1,has_tiktok:2}),false);
assert.equal(needsSocialSync(['123','Already named'],{appid:0,name:1,has_tiktok:2}),true);
console.log('Social new-only selection checks passed');
