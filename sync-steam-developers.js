import { syncDevelopers } from './mobile-developer-sync.js';
import { steamAppId, parseSteamDeveloper, steamDiscoveryClient } from './steam-discovery.js';

async function main() {
  const seedUrls = process.env.SEED_DEVELOPER_URLS ? JSON.parse(process.env.SEED_DEVELOPER_URLS) : [];
  if (!Array.isArray(seedUrls) || seedUrls.length > 100 || seedUrls.some(x => typeof x !== 'string')) throw Error('invalid_seeds');
  const client = steamDiscoveryClient();
  await syncDevelopers({
    sheetName:'Steam', sourceSheet:'Steam Developers', idColumn:'appid', urlColumn:'store_url',
    parseId:steamAppId, parseDeveloper:parseSteamDeveloper, discover:client.discover,
    appUrl:id=>'https://store.steampowered.com/app/'+id+'/', delayMs:1000,
    extraSourceHeaders:['name'], seedUrls, backfillId:true, validateNew:client.validateNew,
    shouldStop:()=>client.rateLimited,
    incompleteStatus:'Partial — catalog incomplet sau tip joc neconfirmat; reverifica',
  });
}
main().catch(() => { console.error('Descoperirea Steam a esuat. Verifica filele si accesul botului.'); process.exitCode=1; });
