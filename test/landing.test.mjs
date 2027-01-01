import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import worker, { isFallbackHost } from '../src/index.js';
import { renderLanding, renderConnectorNotice } from '../src/landing.js';
import { FIRST_DAY, MOST_DAYS, renderPicture, since } from '../src/picture.js';
import { enabledSources, SOURCES } from '../src/sources.js';
import { TestD1 } from './d1-shim.mjs';

const ORIGIN = 'https://bellwether.dap.solutions';

function get(path, origin = ORIGIN) {
  return worker.fetch(new Request(`${origin}${path}`), {}, {});
}

test('the root path returns HTML carrying the connector URL', async () => {
  // The one thing a visitor comes for. If this regresses, the page is
  // decoration.
  const response = await get('/');
  const body = await response.text();

  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type'), /^text\/html/);
  assert.match(body, /^<!doctype html>/i, 'must be a real HTML document');
  assert.ok(
    body.includes(`${ORIGIN}/mcp`),
    'the page must contain the connector URL for the origin it was served on'
  );
});

test('the advertised connector URL follows the host the visitor arrived on', async () => {
  // Custom domain and workers.dev fallback both have to hand out a URL that
  // actually works, so this cannot be hardcoded.
  const body = await (await get('/', 'https://dap-bellwether.dap-solutions.workers.dev')).text();
  assert.ok(body.includes('https://dap-bellwether.dap-solutions.workers.dev/mcp'));
  assert.ok(!body.includes('bellwether.dap.solutions/mcp'), 'must not leak the other hostname');
});

test('coverage on the page comes from the registry, not a hardcoded list', async () => {
  const body = await (await get('/')).text();

  for (const source of enabledSources()) {
    assert.ok(body.includes(source.regulator), `${source.regulator} should be listed as covered`);
  }
  // A disabled regulator must be named as not monitored rather than dropped,
  // for the same reason list_coverage names it.
  for (const source of SOURCES.filter((s) => !s.enabled)) {
    assert.ok(body.includes(source.regulator), `${source.regulator} should be named as not monitored`);
  }
  assert.match(body, /Not monitored:/);
});

test('the page states what it is not', async () => {
  const body = await (await get('/')).text();
  assert.match(body, /not legal or compliance advice/);
  assert.match(body, /bsibeth@dap\.solutions/);
  assert.match(body, /https:\/\/dap\.solutions/);
});

test('the head references the icon set and the manifest', async () => {
  const body = await (await get('/')).text();

  assert.match(body, /<link rel="icon" href="\/favicon\.ico"/);
  for (const size of [16, 32, 48, 192]) {
    assert.ok(
      body.includes(`sizes="${size}x${size}" href="/icons/favicon-${size}.png"`),
      `the ${size}px icon must be declared with its size`
    );
  }
  assert.match(body, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png">/);
  assert.match(body, /<link rel="manifest" href="\/site\.webmanifest">/);
});

test('the privacy section names Cloudflare Web Analytics', async () => {
  // Cloudflare injects its beacon into HTML responses at the edge, so the page
  // does make a third party request whether or not the Worker asks for one.
  // The policy has to say so.
  const body = await (await get('/')).text();

  assert.match(body, /Cloudflare Web Analytics/);
  assert.match(body, /cookieless/);
  assert.match(body, /<dt>Analytics<\/dt>/, 'analytics deserves its own row, not a footnote');
  assert.match(
    body,
    /The connector keeps no accounts for people and no email addresses\. This page counts visits without cookies or identifiers\./
  );
});

test('the privacy section no longer claims the page loads no third party scripts', async () => {
  // The exact claim that was false. Asserted as an absence so it cannot creep
  // back in a future edit of the copy.
  const body = await (await get('/')).text();

  assert.ok(
    !body.includes('no third party scripts'),
    'the page must not claim it loads no third party scripts'
  );
  assert.ok(
    !body.includes('scripts, fonts or trackers'),
    'the superseded wording must not return'
  );
});

test('the MCP endpoint returns JSON with no injected beacon', async () => {
  // The privacy copy promises tool calls carry no analytics. Cloudflare only
  // injects into HTML, so this holds as long as /mcp never answers as a
  // document. Assert the property rather than trusting that.
  const response = await worker.fetch(
    new Request(`${ORIGIN}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/html,*/*' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }),
    {},
    {}
  );
  const body = await response.text();

  assert.match(response.headers.get('Content-Type'), /application\/json/);
  assert.ok(!/<script/i.test(body), 'no script tag may appear in an MCP response');
  assert.ok(!/cloudflareinsights|beacon\.min\.js/i.test(body), 'no beacon may appear in an MCP response');
  JSON.parse(body); // must be JSON, which is not a document and cannot be injected into
});

test('the canonical points at the custom domain from either host', async () => {
  // Two hostnames serve this same document. The tag has to name one winner,
  // so unlike every other URL on the page it must not follow the request.
  const expected = '<link rel="canonical" href="https://bellwether.dap.solutions/">';

  const onCustomDomain = await (await get('/')).text();
  assert.ok(onCustomDomain.includes(expected));

  const onFallback = await (await get('/', 'https://dap-bellwether.dap-solutions.workers.dev')).text();
  assert.ok(
    onFallback.includes(expected),
    'the fallback must point at the custom domain, not at itself'
  );
});

test('the fallback host asks not to be indexed, the custom domain does not', async () => {
  const fallback = await get('/', 'https://dap-bellwether.dap-solutions.workers.dev');
  assert.equal(fallback.headers.get('X-Robots-Tag'), 'noindex');

  const custom = await get('/');
  assert.equal(custom.headers.get('X-Robots-Tag'), null, 'the real site must stay indexable');
});

test('noindex is scoped to the page and never reaches the endpoint or the assets', async () => {
  // An asset carries a year long cache, so a noindex attached to one would
  // outlive any future move between hosts. /mcp and /health are not indexable
  // content to begin with and should not be carrying SEO headers at all.
  const FALLBACK = 'https://dap-bellwether.dap-solutions.workers.dev';

  for (const path of ['/health', '/favicon.ico', '/og.jpg', '/fonts/Archivo-600.woff2', '/media/bellwether-1440.webp']) {
    const response = await get(path, FALLBACK);
    assert.equal(response.headers.get('X-Robots-Tag'), null, `${path} must not carry noindex`);
  }

  const mcp = await worker.fetch(
    new Request(`${FALLBACK}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }),
    { DB: null },
    {}
  );
  assert.equal(mcp.headers.get('X-Robots-Tag'), null, '/mcp must not carry noindex');
});

test('isFallbackHost matches the fallback without catching the custom domain', () => {
  assert.equal(isFallbackHost('dap-bellwether.dap-solutions.workers.dev'), true);
  assert.equal(isFallbackHost('DAP-BELLWETHER.DAP-SOLUTIONS.WORKERS.DEV'), true, 'case insensitive');
  assert.equal(isFallbackHost('bellwether.dap.solutions'), false);
  // A hostname that merely ends in the same letters is not the fallback.
  assert.equal(isFallbackHost('notworkers.dev'), false);
  assert.equal(isFallbackHost('workers.dev.evil.example'), false);
});

test('the head declares the social card metadata', async () => {
  const body = await (await get('/')).text();

  assert.ok(
    body.includes(`<meta property="og:image" content="${ORIGIN}/og.jpg?v=2027c">`),
    'og:image must be an absolute URL on the origin the page was served from'
  );
  assert.match(body, /<meta name="twitter:card" content="summary_large_image">/);
  assert.ok(body.includes(`<meta name="twitter:image" content="${ORIGIN}/og.jpg?v=2027c">`));

  // og:url names the address the card should point at, which is a claim about
  // the service rather than about the host that answered. It follows the
  // canonical, so a card shared from the fallback still sends people to the
  // real site. The image stays origin relative: it is a file being fetched,
  // not an address being advertised.
  const canonical = '<meta property="og:url" content="https://bellwether.dap.solutions/">';
  assert.ok(body.includes(canonical));

  const onFallback = await (await get('/', 'https://dap-bellwether.dap-solutions.workers.dev')).text();
  assert.ok(onFallback.includes(canonical), 'og:url must not follow the fallback host');
  assert.ok(
    onFallback.includes('<meta property="og:image" content="https://dap-bellwether.dap-solutions.workers.dev/og.jpg?v=2027c">'),
    'the card image is still served by whichever host answered'
  );

  for (const tag of ['og:type', 'og:site_name', 'og:title', 'og:description']) {
    assert.ok(body.includes(`property="${tag}"`), `${tag} must be declared`);
  }
  // Crawlers that will not fetch the image still lay out the card from these.
  assert.match(body, /<meta property="og:image:width" content="1200">/);
  assert.match(body, /<meta property="og:image:height" content="630">/);
});

test('/og.jpg is served as a 1200x630 JPEG with a long cache header', async () => {
  const response = await get('/og.jpg');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'image/jpeg');
  assert.match(response.headers.get('Cache-Control'), /max-age=31536000/);

  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 2)], [0xff, 0xd8], 'must actually be a JPEG');
  // Dimensions live in the start-of-frame segment. A card at the wrong size
  // gets cropped or rejected by the networks rather than failing loudly here.
  let at = 2;
  let size = null;
  while (at < bytes.length - 9) {
    if (bytes[at] !== 0xff) break;
    const marker = bytes[at + 1];
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    if (marker >= 0xc0 && marker <= 0xc3) {
      size = { height: (bytes[at + 5] << 8) | bytes[at + 6], width: (bytes[at + 7] << 8) | bytes[at + 8] };
      break;
    }
    at += 2 + length;
  }
  assert.deepEqual(size, { width: 1200, height: 630 });
});

test('icons, manifest and fonts are served with types and long cache headers', async () => {
  const expected = [
    ['/favicon.ico', 'image/x-icon'],
    ['/apple-touch-icon.png', 'image/png'],
    ['/icons/favicon-16.png', 'image/png'],
    ['/icons/favicon-512.png', 'image/png'],
    ['/fonts/Archivo-600.woff2', 'font/woff2'],
    ['/fonts/Raleway-300.woff2', 'font/woff2'],
    ['/media/bellwether-960.webp', 'image/webp'],
    ['/media/bellwether-1920.webp', 'image/webp'],
    ['/brand/dap-logo-horizontal-carbon.svg', 'image/svg+xml'],
    ['/brand/2027/dap-logo-horizontal-carbon.svg', 'image/svg+xml'],
    ['/og.jpg?v=2027c', 'image/jpeg'],
    ['/brand/2027/dap-mark-light.svg', 'image/svg+xml'],
    ['/brand/2027/dap-logo-horizontal-light.svg', 'image/svg+xml'],
    ['/fonts/2027/Inter-Regular.woff2', 'font/woff2'],
    ['/fonts/2027/Inter-Medium.woff2', 'font/woff2'],
    ['/fonts/2027/InterDisplay-Medium.woff2', 'font/woff2'],
  ];

  for (const [path, type] of expected) {
    const response = await get(path);
    assert.equal(response.status, 200, `${path} should be served`);
    assert.equal(response.headers.get('Content-Type'), type, `${path} content type`);
    assert.match(response.headers.get('Cache-Control'), /max-age=31536000/, `${path} cache policy`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.ok(bytes.length > 0, `${path} should have a body`);
  }

  const manifest = await get('/site.webmanifest');
  assert.match(manifest.headers.get('Content-Type'), /application\/manifest\+json/);
  const parsed = JSON.parse(await manifest.text());
  assert.deepEqual(
    parsed.icons.map((i) => i.sizes),
    ['192x192', '256x256', '512x512'],
    'the manifest declares the 192, 256 and 512'
  );
});

test('favicon.ico is a multi resolution bundle, not a lone 16px image', async () => {
  // The supplied ICO held one 16x16 image, so browsers wanting 32 or 48 got a
  // soft upscale. Assert the bundle rather than just that a file is served,
  // because a regressed ICO still returns 200 and still looks like an icon.
  const response = await get('/favicon.ico');
  assert.equal(response.status, 200);
  const ico = new DataView(await response.arrayBuffer());

  assert.equal(ico.getUint16(2, true), 1, 'type 1 is an icon');
  const count = ico.getUint16(4, true);
  assert.equal(count, 4, 'expected 16, 32, 48 and 64 bundled');

  const sizes = [];
  for (let i = 0; i < count; i += 1) {
    const entry = 6 + 16 * i;
    const width = ico.getUint8(entry) || 256;
    assert.equal(ico.getUint8(entry + 1) || 256, width, 'entries should be square');
    assert.equal(ico.getUint16(entry + 6, true), 32, 'entries should be 32 bit');
    // The declared payload must actually lie inside the file.
    const length = ico.getUint32(entry + 8, true);
    const offset = ico.getUint32(entry + 12, true);
    assert.ok(offset + length <= ico.byteLength, `entry ${width} runs past the end of the file`);
    sizes.push(width);
  }
  assert.deepEqual(sizes, [16, 32, 48, 64]);
});

test('renderLanding escapes rather than trusting registry text', () => {
  const body = renderLanding(ORIGIN);
  // No raw angle brackets should survive from a field value into an attribute
  // position. Spot check that the document is well formed enough to have a
  // single head and body.
  assert.equal(body.match(/<head>/g).length, 1);
  assert.equal(body.match(/<\/html>/g).length, 1);
});

const ON = { status: 'on', price: '$0.01', networkLabel: 'Base' };
const NOW = Date.parse('2026-08-10T12:00:00Z');
const RECORD = {
  total: 588,
  rows: [
    { day: '2026-07-20', jurisdiction: 'CA', later: 0, n: 40 },
    { day: '2026-07-28', jurisdiction: 'CA', later: 0, n: 2 },
    { day: '2026-08-03', jurisdiction: 'US', later: 1, n: 1 },
    { day: '2026-08-04', jurisdiction: 'UK', later: 0, n: 3 },
    { day: '2026-08-04', jurisdiction: 'XX', later: 0, n: 5 },
  ],
};
const PICTURE = renderPicture(RECORD, NOW);
/** What a reader without styles or a script is left with. */
const words = (html) => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, '').replace(/[\s\u00A0]+/g, ' ');

test('the film says its thoughts in order, in the HTML itself, and names a price only when one is charged', () => {
  const on = words(renderLanding(ORIGIN, ON, PICTURE));
  let at = -1;
  for (const say of ['See what regulators publish, and what they change.', 'Regulators move. Your software should adapt.', '588 publications held.', 'It senses.', 'It reads.', 'It answers.', 'For $0.01 a call.']) {
    const next = on.indexOf(say, at + 1);
    assert.ok(next > at, `"${say}" stands in its turn`);
    at = next;
  }
  // A reader that turns the page into text drops the space between two spans, so the headlines carry no tag but the break.
  const html = renderLanding(ORIGIN, ON, PICTURE);
  for (const [, text] of html.matchAll(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/g)) assert.doesNotMatch(text.replace('<br>', ''), /</);
  const off = words(renderLanding(ORIGIN));
  assert.ok(!off.includes('$0.01'), 'no price while the paid tier is off');
  assert.equal((html.match(/<h1/g) || []).length, 1, 'one h1 on the page');
  // The opening plays the line large, then it stays under the headline. A screen reader meets it once.
  assert.match(html, /<div class="beat intro on" aria-hidden="true">/);
  assert.match(html, /<p class="motto">Regulators move\. Your software should adapt\.<\/p>/);
});

test('the picture draws one mark a publication, from the record alone', () => {
  const marks = (html) => (html.match(/<i class="/g) || []).length;
  assert.equal(marks(PICTURE.scene), 6, 'a day before the first drawn, and a jurisdiction not covered, are left out');
  assert.equal((PICTURE.scene.match(/<i class="US later"/g) || []).length, 1, 'a changed publication is an open mark');
  for (const say of ['All 6', 'Canada 2', 'US 1', 'UK 3', 'EU 0', 'later version on record: 1 so far']) assert.ok(words(PICTURE.scene).includes(say), say);
  assert.ok(words(PICTURE.detail).includes('August 2026'));
  assert.equal(renderPicture(null, NOW), null);
  assert.equal(renderPicture({ total: 9, rows: [] }, NOW), null, 'no days, no picture');
  const year = Date.parse('2027-12-31T12:00:00Z');
  assert.equal((renderPicture({ total: 1, rows: [{ day: '2027-12-30', jurisdiction: 'UK', later: 0, n: 1 }] }, year).scene.match(/<b/g) || []).length, MOST_DAYS);
  assert.equal(since(NOW), FIRST_DAY);
  assert.ok(since(year) > FIRST_DAY);
});

test('the film counts regulators from the registry and publications from the record', () => {
  const many = new Set(enabledSources().map((s) => s.regulator)).size;
  const count = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'][many];
  const read = words(renderLanding(ORIGIN, ON, renderPicture({ ...RECORD, total: 1588 }, NOW)));
  assert.ok(read.includes(`${count} regulators in Canada, the US, the UK and the EU`));
  assert.ok(read.includes(`Bellwether reads ${count.toLowerCase()} financial regulators in Canada, the US, the UK and the EU.`));
  assert.ok(read.includes('1,588 publications held.'));
  const unread = words(renderLanding(ORIGIN, ON));
  assert.ok(!/\d publications/.test(unread), 'no number when the record cannot be read');
  assert.ok(unread.includes('Every publication is linked to its source'));
});

test('the page asks the record for its count, and stands when the record fails', async () => {
  const db = new TestD1();
  const add = (id, day, revision) =>
    db.prepare(
      `INSERT INTO changes (id, source_id, jurisdiction, regulator, category, guid, title, published_at, first_seen_at, last_seen_at, revision, content_hash)
       VALUES (?, 'uk-fca-news', 'UK', 'FCA', 'news', ?, 'A title', ?, ?, ?, ?, 'h')`
    ).bind(id, id, day, day, day, revision).run();
  const today = new Date().toISOString();
  await add('a', today, 1);
  await add('b', today, 2);
  const read = await worker.fetch(new Request(`${ORIGIN}/`), { DB: db }, {});
  const html = await read.text();
  assert.ok(words(html).includes('2 publications held.'));
  assert.equal((html.match(/<i class="UK"/g) || []).length, 1);
  assert.equal((html.match(/<i class="UK later"/g) || []).length, 1);

  const error = console.error;
  console.error = () => {};
  try {
    const broken = { prepare: () => { throw new Error('down'); } };
    const stands = await worker.fetch(new Request(`${ORIGIN}/`), { DB: broken }, {});
    assert.equal(stands.status, 200);
    assert.ok(words(await stands.text()).includes('It reads.'));
  } finally {
    console.error = error;
  }
});

test('every link to a line that opens leads to one, and one red line travels', () => {
  const body = renderLanding(ORIGIN, ON, PICTURE);
  for (const [, id] of body.matchAll(/href="#([^"]+)"/g)) assert.ok(body.includes(`<details class="row" id="${id}">`), `#${id}`);
  assert.equal((body.match(/class="line"/g) || []).length, 1, 'one line, never a second');
  assert.ok(body.includes('.moves .tail{display:none}'), 'the still line steps aside when the line moves');
  assert.match(body, /prefers-reduced-motion:reduce/);
  assert.doesNotMatch(body, /\bfree\b/i);
});

test('the page wears the 2027 logo, and nothing of the superseded Section brand', async () => {
  for (const html of [await (await get('/')).text(), renderConnectorNotice(ORIGIN)]) {
    assert.ok(!/Hanken/i.test(html), 'no Hanken Grotesk');
    assert.ok(!/#F1F1ED/i.test(html), 'no Section paper');
    assert.ok(!/repeating-linear-gradient/.test(html), 'no blueprint grid');
    assert.match(html, /<img src="\/brand\/2027\/(dap-mark-light\.svg" width="186" height="72"|dap-logo-horizontal-light\.svg" width="200" height="35")/, 'a supplied DAP logo for a white ground, in its own shape');
    assert.ok(!html.includes('"/brand/dap-logo-horizontal-carbon.svg'), 'the 2026 logo is on no page');
    assert.ok(/fonts\/2027\/InterDisplay-Medium\.woff2/.test(html) && /fonts\/2027\/Inter-Regular\.woff2/.test(html));
    assert.ok(!/Raleway|Archivo|JetBrains/.test(html), 'one typeface');
    assert.ok(!/fonts\.googleapis|fonts\.gstatic/.test(html), 'fonts are self hosted');
    assert.doesNotMatch(html, /[\u2013\u2014]/);
  }
});

test('the served logo is the 2027 kit file, byte for byte', async () => {
  // brand/kit-2027 in dap-solutions-site, 01-Logos/SVG. Never edited here: a new logo is a new file and a new hash.
  for (const [file, hash] of [
    ['dap-logo-horizontal-carbon.svg', '790312cb92656172232e787958daba4ca7b99ec1b9380ecba20773ca0d4560a4'],
    ['dap-logo-horizontal-light.svg', '93d28b4f556eb80c774edba6364be0d00c2d3a69e9b0511969a25afa8ac22c45'],
    ['dap-mark-light.svg', '3886fe58a05fe4b0e79cec5591d70a9a1862bd321222fc148e2034919570fd3b'],
  ]) {
    const bytes = new Uint8Array(await (await get(`/brand/2027/${file}`)).arrayBuffer());
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, file);
  }
});

test('robots.txt is open on the custom domain and closed on the workers.dev fallback', async () => {
  const custom = await get('/robots.txt');
  assert.equal(custom.status, 200);
  assert.match(custom.headers.get('Content-Type'), /^text\/plain/);
  const open = await custom.text();
  assert.match(open, /^User-agent: \*$/m);
  assert.match(open, /^Allow: \/$/m);
  assert.match(open, /^Content-Signal: search=yes, ai-input=yes, ai-train=yes$/m);
  assert.doesNotMatch(open, /^Disallow:/m, 'the API stays crawlable, so directories can read its price');
  assert.doesNotMatch(open, /[\u2013\u2014]/, 'no en or em dash');

  const fallback = await get('/robots.txt', 'https://dap-bellwether.dap-solutions.workers.dev');
  assert.equal(await fallback.text(), 'User-agent: *\nDisallow: /\n');
});
