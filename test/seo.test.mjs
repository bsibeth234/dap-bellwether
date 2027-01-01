// What a search engine reads about Bellwether (src/seo.js, 1 January 2027): the sitemap, its line in robots.txt, and the
// page's facts as structured data, each from the registry, the page's own words or the live price, never typed.
import test from 'node:test';
import assert from 'node:assert/strict';

import worker from '../src/index.js';
import { CANONICAL_URL, renderLanding } from '../src/landing.js';
import { dataBlock, pageData } from '../src/seo.js';
import { enabledSources } from '../src/sources.js';

const ORIGIN = 'https://bellwether.dap.solutions';
const FALLBACK = 'https://dap-bellwether.dap-solutions.workers.dev';
const get = (path, origin = ORIGIN) => worker.fetch(new Request(`${origin}${path}`), {}, {});
const dataOf = (html) => {
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  assert.equal(blocks.length, 1, 'one data block a page');
  return JSON.parse(blocks[0][1]);
};
const descriptionOf = (html) => html.match(/<meta name="description" content="([^"]+)">/)[1].replace(/&#39;/g, "'").replace(/&amp;/g, '&');

test('the sitemap names the one indexed page, and robots.txt names the sitemap', async () => {
  const response = await get('/sitemap.xml');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type'), /^application\/xml/);
  const xml = await response.text();
  assert.deepEqual([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]), [CANONICAL_URL]);
  assert.match(await (await get('/robots.txt')).text(), /^Sitemap: https:\/\/bellwether\.dap\.solutions\/sitemap\.xml$/m);
});

test('the workers.dev fallback has no sitemap and names none', async () => {
  assert.equal((await get('/sitemap.xml', FALLBACK)).status, 404);
  assert.doesNotMatch(await (await get('/robots.txt', FALLBACK)).text(), /Sitemap/);
});

test('the page says what it is as data: its own description, the places in the registry, and the firm by its own id', () => {
  const html = renderLanding(ORIGIN);
  const data = dataOf(html);
  assert.equal(data['@type'], 'WebApplication');
  assert.equal(data.url, CANONICAL_URL);
  assert.equal(data.description, descriptionOf(html));
  assert.equal(data.provider['@id'], 'https://dap.solutions/#organization');
  const places = { CA: 'Canada', US: 'United States', UK: 'United Kingdom', EU: 'European Union' };
  assert.deepEqual(data.areaServed.map((p) => p.name).sort(), [...new Set(enabledSources().map((s) => places[s.jurisdiction]))].sort());
  assert.equal(data.offers, undefined, 'no price while nothing is priced');
  for (const claim of ['aggregateRating', 'review', 'isAccessibleForFree']) assert.ok(!(claim in data), claim);
});

test('a price stands in the data only while calls are priced, and is the live one', () => {
  const data = dataOf(renderLanding(ORIGIN, { status: 'on', price: '$0.01', network: 'Base' }));
  assert.deepEqual([data.offers.price, data.offers.priceCurrency], ['0.01', 'USD']);
  assert.equal(pageData({ home: CANONICAL_URL, description: 'd', price: 'soon' }).offers, undefined);
});

test('nothing in the data can end the script element early', () => {
  assert.doesNotMatch(dataBlock({ a: '</script><b>' }).slice(0, -'</script>'.length), /<\/|<b>/);
});
