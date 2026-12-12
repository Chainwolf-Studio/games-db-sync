import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDeveloperUrl, packageId, gameData, collectDeveloper, enabled, gameIndex, gameWriter } from './playstore-discovery.js';

test('developer URLs support numeric IDs and encoded publisher names', () => {
  assert.equal(parseDeveloperUrl('https://play.google.com/store/apps/dev?id=123456&hl=en').id, '123456');
  assert.equal(parseDeveloperUrl('https://play.google.com/store/apps/developer?id=Example+Games').id, 'Example Games');
  for (const bad of ['https://evil.example/store/apps/dev?id=1', 'https://play.google.com/store/apps/details?id=com.game', 'https://play.google.com/store/apps/dev', 'http://play.google.com/store/apps/dev?id=1']) assert.throws(() => parseDeveloperUrl(bad));
  assert.equal(enabled('FALSE'), false);
  assert.equal(enabled(''), true);
});

test('same package ID is recognized from a canonical app URL', () => {
  assert.equal(packageId('com.example.game'), 'com.example.game');
  assert.equal(packageId('https://play.google.com/store/apps/details?id=com.example.game&hl=de'), 'com.example.game');
  assert.equal(packageId('https://example.com/?id=com.example.game'), null);
});

test('individual links and developer discoveries update one row and preserve manual cells across reruns', async () => {
  const headers = ['package_id', 'url', 'name', 'developer', 'publisher', 'discovered_at', 'in_main_playstore'];
  const rows = [headers,
    ['https://play.google.com/store/apps/details?id=com.example.one&hl=ro', '', 'Old name', 'Manual developer'],
    ['', 'https://play.google.com/store/apps/details?id=com.example.two', 'Old name 2', 'Manual developer 2'],
  ];
  assert.equal(gameIndex(headers, rows).get('com.example.one'), 2);
  assert.equal(gameIndex(headers, rows).get('com.example.two'), 3);
  const write = async (row, values) => {
    rows[row - 1] ||= [];
    for (const [key, value] of Object.entries(values)) if (headers.includes(key)) rows[row - 1][headers.indexOf(key)] = value;
  };
  const options = { headers, rows, write, timestamp: () => 'now', mainIndex: new Map([['com.example.one', 20]]) };
  const upsert = gameWriter(options);
  assert.equal(await upsert({ package_id: 'com.example.one', name: 'Updated', developer: 'Must not overwrite', publisher: 'Publisher' }, 'source'), false);
  assert.equal(await upsert({ package_id: 'com.example.two', name: 'Updated 2' }, 'source'), false);
  assert.equal(await upsert({ package_id: 'com.example.three', name: 'New' }, 'source'), true);
  assert.equal(await upsert({ package_id: 'com.example.three', name: 'New again' }, 'source'), false);
  assert.equal(rows.length, 4);
  assert.equal(rows[1][3], 'Manual developer');
  assert.equal(rows[2][3], 'Manual developer 2');
  assert.equal(rows[1][6], true);
  const rerun = gameWriter(options);
  assert.equal(await rerun({ package_id: 'com.example.three', name: 'Rerun' }, 'source'), false);
  assert.equal(rows.length, 4);
  assert.equal(rows[3][5], 'now');
});

test('mapping preserves manual developer, EUR pricing, and capsule image', () => {
  const data = gameData({ appId: 'com.example.game', title: 'Game', developer: 'Publisher', free: true, headerImage: 'cover', icon: 'icon' });
  assert.equal(data.publisher, 'Publisher');
  assert.equal(Object.hasOwn(data, 'developer'), false);
  assert.equal(data.capsule_image, 'cover');
  assert.equal(data.price, 'Free');
  assert.equal(gameData({ price: 2.5, currency: 'EUR' }).price, '2,50 €');
  assert.equal(gameData({ price: 2.5, currency: 'USD' }).price, undefined);
});

test('collection filters non-games, deduplicates, reports fetch failures and fetches beyond the default 60', async () => {
  const writes = [];
  const api = {
    developer: async opts => {
      assert.equal(opts.num, 1000);
      assert.equal(opts.country, 'de');
      return ['com.example.game', 'com.example.game', 'com.example.tool', 'com.example.failed'].map(appId => ({ appId }));
    },
    app: async ({ appId }) => {
      if (appId.endsWith('failed')) throw new Error('test');
      return { appId, title: 'Title', genreId: appId.endsWith('tool') ? 'TOOLS' : 'GAME_ACTION', free: true };
    },
  };
  const result = await collectDeveloper({ id: 'Example', api, gamesOnly: true, wait: async () => {}, onGame: async data => writes.push(data) });
  assert.deepEqual(result, { games: 1, failed: 1, capped: false });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].package_id, 'com.example.game');
  await assert.rejects(collectDeveloper({ id: 'Example', api, wait: async () => {}, onGame: async () => { throw new Error('write_failed'); } }), /write_failed/);
});

test('developer catalog includes all 19 titles even when four are outside game categories', async () => {
  const categories = [...Array(15).fill('GAME_CASUAL'), 'FOOD_AND_DRINK', 'ENTERTAINMENT', 'LIFESTYLE', 'LIFESTYLE'];
  const api = {
    developer: async () => categories.map((_, i) => ({ appId: `com.example.title${i}` })),
    app: async ({ appId }) => ({ appId, title: appId, genreId: categories[Number(appId.match(/\d+$/)[0])], free: true }),
  };
  const writes = [];
  const result = await collectDeveloper({ id: 'Studio', api, wait: async () => {}, onGame: async data => writes.push(data) });
  assert.equal(result.games, 19);
  assert.equal(result.failed, 0);
  assert.equal(writes.length, 19);
});
