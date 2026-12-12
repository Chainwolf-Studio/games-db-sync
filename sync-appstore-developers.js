import { syncDevelopers } from './mobile-developer-sync.js';
import { appstoreId, appstoreDeveloper, discoverApple } from './appstore-discovery.js';

syncDevelopers({
  sheetName: 'AppStore', sourceSheet: 'AppStore Developers', idColumn: 'appstore_id',
  parseId: appstoreId, parseDeveloper: appstoreDeveloper, discover: discoverApple,
  appUrl: id => `https://apps.apple.com/de/app/id${id}`, delayMs: 3500,
}).catch(() => { console.error('Descoperirea App Store a esuat. Verifica filele si accesul botului.'); process.exitCode = 1; });
