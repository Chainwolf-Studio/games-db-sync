import gplay from 'google-play-scraper';
import { packageId, parseDeveloperUrl } from './playstore-discovery.js';
import { syncDevelopers } from './mobile-developer-sync.js';

syncDevelopers({
  sheetName: 'PlayStore', sourceSheet: 'PlayStore Developers', idColumn: 'package_id',
  parseId: packageId, parseDeveloper: parseDeveloperUrl,
  appUrl: id => `https://play.google.com/store/apps/details?id=${encodeURIComponent(id)}`,
  delayMs: 1500,
  discover: async id => {
    const apps = await gplay.developer({ devId: id, country: 'de', lang: 'en', num: 1000 });
    if (!Array.isArray(apps)) throw new Error('invalid_listing');
    return { ids: apps.map(a => a.appId), capped: apps.length >= 1000 };
  },
}).catch(() => { console.error('Descoperirea Play Store a esuat. Verifica filele si accesul botului.'); process.exitCode = 1; });
