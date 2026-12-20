import { pathToFileURL } from 'node:url';
import { epicClient, epicSlug } from './epicgames-data.js';
import { runSync } from './platform-sync.js';
const client = epicClient();
export const fetchGame = input => client.fetchGame(input);
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  async function main() {
    // Optional explicit slug selection for safe, targeted testing.
    const targets = process.env.TARGET_EPIC_SLUGS ? new Set(JSON.parse(process.env.TARGET_EPIC_SLUGS)) : null;
    const select = targets ? input => { try { return targets.has(epicSlug(input)); } catch { return false; } } : undefined;
    await runSync('EpicGames', 'url', fetchGame, { select, shouldStop: () => client.rateLimited });
  }
  main().catch(() => {
    console.error('Sincronizarea EpicGames a esuat. Verifica antetele, accesul Google si statusul randurilor.');
    process.exitCode = 1;
  });
}
