import { syncDevelopers } from './mobile-developer-sync.js';
import { appstoreId, appstoreDeveloper, discoverApple } from './appstore-discovery.js';

syncDevelopers({
  sheetName: 'AppStore', sourceSheet: 'AppStore Developers', idColumn: 'appstore_id',
  parseId: appstoreId, parseDeveloper: appstoreDeveloper, discover: id => discoverApple(id),
  appUrl: id => `https://apps.apple.com/de/app/id${id}`, delayMs: 3500,
  incompleteStatus: 'Partial — catalog incomplet sau categorie indisponibila',
  emptyStatus: 'OK — niciun joc eligibil identificat in regiunea DE',
}).catch(() => { console.error('Descoperirea App Store a esuat. Verifica filele si accesul botului.'); process.exitCode = 1; });
