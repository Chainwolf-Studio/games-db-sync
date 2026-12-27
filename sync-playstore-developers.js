import gplay from 'google-play-scraper';
import { packageId, parseDeveloperUrl, createPlayStoreDiscovery } from './playstore-discovery.js';
import { syncDevelopers } from './mobile-developer-sync.js';

const client = createPlayStoreDiscovery(gplay);

syncDevelopers({
  sheetName: 'PlayStore', sourceSheet: 'PlayStore Developers', idColumn: 'package_id',
  parseId: packageId, parseDeveloper: parseDeveloperUrl,
  appUrl: id => `https://play.google.com/store/apps/details?id=${encodeURIComponent(id)}`,
  delayMs: 1500,
  discover: client.discover,
  validateNew: client.validateNew,
  shouldStop: () => client.rateLimited,
  incompleteStatus: 'Partial — catalog incomplet sau categorie indisponibila',
  emptyStatus: 'OK — niciun joc eligibil identificat in regiunea DE',
}).catch(() => { console.error('Descoperirea Play Store a esuat. Verifica filele si accesul botului.'); process.exitCode = 1; });
