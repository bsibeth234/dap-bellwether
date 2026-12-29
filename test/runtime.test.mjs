/**
 * The regulator watch from end to end on the engine that runs it in production: the Worker as wrangler
 * bundles it, in workerd, with a real D1 database, through Miniflare (wrangler brings it).
 *
 * The other tests run the same code on Node with SQLite. This one is for what only the real engine can say:
 * that it signs and verifies Ed25519, that D1 takes the watch's SQL, that both crons arrive as expected and
 * that alerts leave the Worker, and that a card is priced and charged. Everything outside it is played here: the
 * regulators' feeds, the payment service, Stripe and the buyer's server. No network and no money.
 *
 * Skipped where Miniflare is not installed. In CI it must run: a skip there is a failure.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, verify as cryptoVerify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

import { grant, stripeStandIn } from './fixtures/stripe.mjs';
import { enabledSources, sourceById } from '../src/sources.js';
import { WATCH_CRON } from '../src/watch-config.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(join(root, file), 'utf8');
const ORIGIN = 'https://bellwether.dap.solutions';
const HOOK = 'https://agent.example.com/alerts';
const FACILITATOR = 'https://facilitator.example.com';
const COLLECT_CRON = '0 * * * *';

let miniflare = null;
try {
  miniflare = await import('miniflare');
} catch (err) {
  if (process.env.CI) throw err;
}

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64');
const decode = (text) => JSON.parse(Buffer.from(text, 'base64').toString('utf8'));

/** A schema file as D1 takes it: one statement at a time, without its comments. */
function statements(sql) {
  return sql
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}

const feed = (titles) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${titles
    .map((t) => `<item><title>${t}</title><link>https://example.test/${encodeURIComponent(t)}</link><description>About ${t}.</description><pubDate>Mon, 28 Dec 2026 14:00:00 GMT</pubDate><guid>${t}</guid></item>`)
    .join('')}</channel></rss>`;

test('a watch is bought, alerted, warned and receipted on the real engine', { skip: miniflare ? false : 'Miniflare is not installed here' }, async () => {
  const bundle = await build({
    entryPoints: [join(root, 'src', 'index.js')],
    bundle: true,
    write: false,
    format: 'esm',
    target: 'es2024',
    conditions: ['workerd', 'worker', 'browser'],
    external: ['node:*'],
  });
  const toml = read('wrangler.toml');
  const { kty, crv, x, d } = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });

  // The world outside the Worker.
  const titles = Object.fromEntries(enabledSources().map((s) => [s.feedUrl, ['Already out']]));
  const down = new Set();
  const settled = [];
  const posts = [];
  const stripeKey = `rk_live_${'A1b2'.repeat(10)}`;
  const stripe = stripeStandIn({ key: stripeKey, tokens: { spt_engine: grant(Date.now()) }, faults: ['lost'], Reply: miniflare.Response });
  const outside = async (request) => {
    const url = request.url;
    if (titles[url]) return down.has(url) ? new miniflare.Response('down', { status: 503 }) : new miniflare.Response(feed(titles[url]));
    if (url.startsWith(`${FACILITATOR}/`)) {
      const { paymentPayload, paymentRequirements } = await request.json();
      const payer = paymentPayload.payload.authorization.from;
      if (url.endsWith('/verify')) return miniflare.Response.json({ isValid: true, payer });
      settled.push(paymentRequirements.amount);
      return miniflare.Response.json({ success: true, transaction: `0x${'cd'.repeat(32)}`, network: paymentRequirements.network, payer, amount: paymentRequirements.amount });
    }
    if (url.startsWith('https://api.stripe.com/')) {
      const body = request.method === 'POST' ? await request.text() : undefined;
      return stripe.send(url, { method: request.method, headers: Object.fromEntries(request.headers), body }).catch(() => new miniflare.Response('lost', { status: 502 }));
    }
    if (url === HOOK) {
      const body = await request.json();
      if (body.type === 'watch.challenge') return miniflare.Response.json({ challenge: body.challenge });
      posts.push(body);
      return new miniflare.Response(null, { status: 204 });
    }
    return new miniflare.Response(`unexpected call to ${url}`, { status: 599 });
  };

  const text = (value) => ({ type: 'text', value });
  const mf = new miniflare.Miniflare({
    workers: [
      {
        config: {
          name: 'dap-bellwether',
          compatibilityDate: /^compatibility_date = "([^"]+)"$/m.exec(toml)[1],
          compatibilityFlags: JSON.parse(/^compatibility_flags = (\[.*\])$/m.exec(toml)[1]),
          manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: bundle.outputFiles[0].text } } },
          env: {
            DB: { type: 'd1', id: 'bellwether' },
            LICENCES: { type: 'd1', id: 'dap-licences' },
            X402_PAY_TO: text(`0x${'7a'.repeat(20)}`),
            X402_NETWORKS: text('eip155:8453'),
            X402_FACILITATOR_URL: text(FACILITATOR),
            ALLOWANCE_KEY: text('k'.repeat(64)),
            WATCH_SIGNING_KEY: text(JSON.stringify({ kty, crv, x, d })),
            WATCH_LISTED: text('false'),
            STRIPE_SECRET_KEY: text(stripeKey),
            STRIPE_PROFILE_ID: text('profile_61TestBellwether'),
          },
        },
        dev: { outboundService: { type: 'fetcher', handler: outside } },
      },
    ],
  });
  try {
    for (const [binding, file] of [['DB', 'schema.sql'], ['LICENCES', 'licences.sql']]) {
      const db = await mf.getD1Database(binding);
      // Twice, because the switch-on script may be run again on a live database.
      for (let i = 0; i < 2; i += 1) for (const sql of statements(read(file))) await db.prepare(sql).run();
    }
    const worker = await mf.getWorker();
    const cron = async (name) => {
      const { outcome } = await worker.scheduled({ cron: name, scheduledTime: new Date() });
      assert.equal(outcome, 'ok', name);
    };
    const collect = async () => {
      await cron(COLLECT_CRON);
      await cron(WATCH_CRON);
    };
    const get = async (path) => mf.dispatchFetch(`${ORIGIN}${path}`);
    const order = (headers = {}) =>
      mf.dispatchFetch(`${ORIGIN}/api/watch/llms`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ regulator: 'SEC', webhook: HOOK }) });

    const health = await (await get('/health')).json();
    assert.deepEqual(health.watch, { status: 'on', listed: false, cards: { status: 'on', livemode: true } }, 'the engine signs, verifies and finds its tables');
    assert.equal((await order()).status, 503, 'not on sale before a first check');
    await collect();

    const priced = await order();
    assert.equal(priced.status, 402, await priced.text());
    const accepted = decode(priced.headers.get('PAYMENT-REQUIRED')).accepts[0];
    assert.equal(accepted.amount, '1000000');
    const now = Math.floor(Date.now() / 1000);
    const payment = {
      'PAYMENT-SIGNATURE': encode({
        x402Version: 2,
        accepted,
        payload: {
          signature: `0x${'ab'.repeat(65)}`,
          authorization: { from: `0x${'11'.repeat(20)}`, to: accepted.payTo, value: accepted.amount, validAfter: String(now - 10), validBefore: String(now + 60), nonce: `0x${'22'.repeat(32)}` },
        },
      }),
    };
    const bought = await order(payment);
    const answer = await bought.json();
    assert.equal(bought.status, 200, JSON.stringify(answer));
    assert.deepEqual(settled, ['1000000']);
    assert.equal((await order(payment)).status, 402, 'the same payment buys nothing more');

    const { keys } = await (await get('/.well-known/jwks.json')).json();
    const verified = (receipt) => {
      const [header, payload, signature] = receipt.split('.');
      const { kid } = JSON.parse(Buffer.from(header, 'base64url'));
      const key = createPublicKey({ key: keys.find((k) => k.kid === kid), format: 'jwk' });
      assert.equal(cryptoVerify(null, Buffer.from(`${header}.${payload}`), key, Buffer.from(signature, 'base64url')), true);
      return JSON.parse(Buffer.from(payload, 'base64url'));
    };
    assert.equal(verified(answer.receipt).payment.settlement, 'settled');

    // The same thing by card, on another regulator. The first answer from Stripe is lost on the way.
    const cardOrder = (headers = {}) => mf.dispatchFetch(`${ORIGIN}/api/watch/stripe`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{"regulator":"FCA"}' });
    const offered = await cardOrder();
    assert.equal(offered.status, 402, await offered.text());
    const challenge = Object.fromEntries([...offered.headers.get('WWW-Authenticate').matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    const byCard = { Authorization: `Payment ${Buffer.from(JSON.stringify({ challenge, payload: { spt: 'spt_engine' } })).toString('base64url')}` };
    const cardAnswers = [];
    for (let i = 0; i < 2; i += 1) {
      const sale = await cardOrder(byCard);
      const said = await sale.json();
      assert.equal(sale.status, 200, JSON.stringify(said));
      assert.equal(JSON.parse(Buffer.from(sale.headers.get('Payment-Receipt'), 'base64url')).reference, stripe.seen.charged[0].id);
      cardAnswers.push(said);
    }
    assert.equal(cardAnswers[0].watch.id, cardAnswers[1].watch.id);
    assert.equal(verified(cardAnswers[0].receipt).payment.rail, 'stripe');
    assert.equal(stripe.seen.charged.length, 1, 'charged once');

    // Something new, then an outage, then the feed is back.
    const press = sourceById('us-sec-press').feedUrl;
    titles[press].push('A new rule');
    await collect();
    down.add(press);
    await collect();
    await collect();
    down.delete(press);
    await collect();

    assert.deepEqual(posts.map((p) => p.event.type), ['watch.started', 'watch.change', 'watch.check_missed', 'watch.check_restored']);
    assert.equal(posts[1].event.change.record.title, 'A new rule');
    for (const post of posts) assert.deepEqual(verified(post.receipt).event, post.event);

    const watch = await (await get(`/api/watch/status?id=${answer.watch.id}`)).json();
    assert.equal(watch.events.length, 4);
    assert.deepEqual(watch.checks.map((c) => c.status), ['ok', 'missed', 'missed', 'ok']);
    for (const check of watch.checks) assert.equal(verified(check.receipt).status, check.status);

    const db = await mf.getD1Database('DB');
    const { results: sales } = await db.prepare(statements(read('scripts/watch-sales.sql'))[0]).all();
    assert.deepEqual(sales.map((s) => [s.listing, s.rail, s.settlement, s.watches]).sort(), [['llms', 'x402', 'settled', 1], ['stripe', 'stripe', 'settled', 1]]);

    // The end, thirty days on: the sale is moved into the past rather than the clock into the future.
    const past = (days) => new Date(Date.now() - days * 86400000).toISOString();
    await db.prepare('UPDATE watches SET created_at = ?, ends_at = ?, days_judged = 30').bind(past(31), past(1)).run();
    await collect();
    const over = await (await get(`/api/watch/status?id=${answer.watch.id}`)).json();
    assert.equal(over.watch.status, 'ended');
    assert.equal(verified(over.summary).changes_alerted, 1);
    assert.equal(posts.at(-1).event.type, 'watch.ended');
  } finally {
    await mf.dispose();
  }
});
