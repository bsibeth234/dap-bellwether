/**
 * The regulator watch: buying one, what it is told, and what happens when something goes wrong.
 *
 * The database is the real schema and SQL over SQLite (d1-shim.mjs), the payment gate is the vendored one,
 * and only the payment service and the buyer's own server are stand ins. Receipts are checked with Node's
 * crypto against the published key, never with the code that signed them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, verify as cryptoVerify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TestD1 } from './d1-shim.mjs';
import { FEED } from './fixtures/test-regulator.mjs';
import worker, { collectsNow } from '../src/index.js';
import { recordIngestRun, recordSourceHealth, upsertChange } from '../src/db.js';
import { renderLanding } from '../src/landing.js';
import { runIngest } from '../src/ingest.js';
import { openApiDocument } from '../src/openapi.js';
import { enabledSources, sourceById } from '../src/sources.js';
import { handleWatch, page, parseOrder } from '../src/watch.js';
import { runWatches } from '../src/watch-run.js';
import { checkWebhook } from '../src/webhooks.js';
import {
  CHECK_HOURS,
  LISTINGS,
  MAX_ADDED_DAYS,
  WATCH_CRON,
  WATCH_DAYS,
  WATCH_DESCRIPTION,
  WATCH_PRICE,
  watchEndpoints,
  watchPath,
  watchableRegulators,
} from '../src/watch-config.js';
import { decodeHeader, encodeHeader } from '../src/x402/codec.ts';
import { checkOnce } from '../scripts/live-check.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(join(root, file), 'utf8');
const ORIGIN = 'https://bellwether.dap.solutions';
const PAY_TO = '0x' + '7a'.repeat(20);
const HOUR = 3600000;
const DAY = 24 * HOUR;
/** The time between collections in the tests that run for weeks. Any gap works: only days are judged. */
const STEP = 6 * HOUR;
/** Fifteen minutes after a collection run finished. */
const T0 = Date.UTC(2026, 11, 1, 12, 15, 0);
const HOOK = 'https://agent.example.com/alerts?token=secret-token';

const jwkOf = () => {
  const { kty, crv, x, d } = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  return { kty, crv, x, d };
};
const KEY = jwkOf();
const iso = (ms) => new Date(ms).toISOString();

function settings(db, extra = {}) {
  return {
    DB: db,
    X402_PAY_TO: PAY_TO,
    X402_NETWORKS: 'eip155:8453',
    ALLOWANCE_KEY: 'k'.repeat(64),
    CDP_API_KEY_ID: 'test-key-id',
    CDP_API_KEY_SECRET: 's'.repeat(88),
    WATCH_SIGNING_KEY: JSON.stringify(KEY),
    WATCH_LISTED: 'false',
    ...extra,
  };
}

function context() {
  return { jobs: [], waitUntil(p) { this.jobs.push(p); }, passThroughOnException() {} };
}

/** The payment service: settles by default, or does what a test asks at settlement. */
function facilitator({ valid = true, settle } = {}) {
  const seen = { verify: 0, settle: 0 };
  return {
    seen,
    async verify(payload) {
      seen.verify += 1;
      return valid ? { isValid: true, payer: payload.payload.authorization.from } : { isValid: false, invalidReason: 'insufficient_funds' };
    },
    async settle(payload, requirements) {
      seen.settle += 1;
      if (settle) return settle(payload, requirements);
      return { success: true, transaction: '0x' + 'cd'.repeat(32), network: requirements.network, payer: payload.payload.authorization.from, amount: requirements.amount };
    },
    async supported() {
      return { kinds: [] };
    },
  };
}

/** The buyer's server: answers its challenge, then answers each alert with the next status given. */
function buyer({ proves = true, statuses = [] } = {}) {
  const alerts = [];
  const challenges = [];
  const send = async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(init.redirect, 'manual', 'a redirect is never followed');
    if (body.type === 'watch.challenge') {
      challenges.push({ url, body });
      return proves ? Response.json({ challenge: body.challenge }) : new Response('ok');
    }
    alerts.push({ url, body, headers: init.headers });
    const status = statuses.length ? statuses.shift() : 200;
    if (status === 'throws') throw new Error('connection refused');
    return new Response(null, { status });
  };
  return { send, alerts, challenges };
}

/**
 * One collection run, written the way the ingest writes it, at a time the test chooses.
 * items: { sourceId: [{ guid, title, summary }] }. failed: source ids that could not be collected.
 */
async function collect(db, finishedAt, { items = {}, failed = [] } = {}) {
  const started = finishedAt - 30000;
  const stamp = iso(finishedAt - 20000);
  for (const source of enabledSources()) {
    if (failed.includes(source.id)) {
      await recordSourceHealth(db, source, { ok: false, error: 'HTTP 500', now: stamp });
      continue;
    }
    for (const item of items[source.id] || []) {
      await upsertChange(db, source, { url: `https://example.test/${item.guid}`, summary: 'A summary.', publishedAt: stamp, ...item }, stamp);
    }
    await recordSourceHealth(db, source, { ok: true, itemCount: 1, now: stamp });
  }
  await recordIngestRun(db, {
    startedAt: iso(started),
    finishedAt: iso(finishedAt),
    attempted: 9,
    ok: 9 - failed.length,
    failed: failed.length,
    inserted: 0,
    revised: 0,
    unchanged: 0,
  });
}

/** A service that has collected once and recorded it, so every regulator is on sale at T0. */
async function onSale(extra = {}) {
  const db = new TestD1();
  const env = settings(db, extra);
  await collect(db, T0 - 15 * 60000, { items: { 'us-sec-press': [{ guid: 'old', title: 'Published before the sale' }] } });
  await runWatches(env, { now: () => T0 - 5 * 60000 });
  return { db, env };
}

async function call(env, path, { method = 'POST', body, headers = {}, now = T0, service = facilitator(), send = buyer().send } = {}) {
  const ctx = context();
  const text = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
  const response = await handleWatch(new Request(`${ORIGIN}${path}`, { method, headers, body: text }), env, ctx, {
    facilitator: service,
    now: () => now,
    fetch: send,
  });
  await Promise.all(ctx.jobs);
  const raw = await response.text();
  return { response, status: response.status, json: raw ? JSON.parse(raw) : null, service };
}

/** A payment for whatever the 402 asked, as a wallet would sign it. */
function pay(priced, { nonce = '22', from = '11', validFor = 60, now = T0 } = {}) {
  const accepted = decodeHeader(priced.response.headers.get('PAYMENT-REQUIRED')).accepts[0];
  const seconds = Math.floor(now / 1000);
  return {
    'PAYMENT-SIGNATURE': encodeHeader({
      x402Version: 2,
      accepted,
      payload: {
        signature: '0x' + 'ab'.repeat(65),
        authorization: {
          from: '0x' + from.repeat(20),
          to: accepted.payTo,
          value: accepted.amount,
          validAfter: String(seconds - 10),
          validBefore: String(seconds + validFor),
          nonce: '0x' + nonce.repeat(32),
        },
      },
    }),
  };
}

/** Asks the price, pays it and returns the answer. */
async function buy(env, order = { regulator: 'SEC' }, { path = '/api/watch', payment = {}, ...options } = {}) {
  const priced = await call(env, path, { body: order, now: options.now });
  assert.equal(priced.status, 402, JSON.stringify(priced.json));
  return call(env, path, { body: order, headers: pay(priced, { now: options.now, ...payment }), ...options });
}

/** What a receipt says, once its signature has been checked against the published key. */
async function readReceipt(env, receipt) {
  const jwks = await (await worker.fetch(new Request(`${ORIGIN}/.well-known/jwks.json`), env, context())).json();
  const [header, payload, signature] = receipt.split('.');
  const { alg, kid } = JSON.parse(Buffer.from(header, 'base64url'));
  assert.equal(alg, 'EdDSA');
  const key = jwks.keys.find((k) => k.kid === kid);
  assert.ok(key && !('d' in key), 'the public key is published, and only the public half');
  const good = cryptoVerify(null, Buffer.from(`${header}.${payload}`), createPublicKey({ key, format: 'jwk' }), Buffer.from(signature, 'base64url'));
  assert.equal(good, true, 'the signature verifies');
  return JSON.parse(Buffer.from(payload, 'base64url'));
}

const rows = async (db, sql) => (await db.prepare(sql).all()).results;
const readWatch = async (env, id, extra = '') => (await call(env, `/api/watch/status?id=${id}${extra}`, { method: 'GET' })).json;
const kinds = (watch) => watch.events.map((e) => e.type.replace('watch.', ''));

/** Runs a collection and a watch run every STEP from one time to another. */
async function pass(db, env, from, to, options = {}) {
  for (let at = from; at <= to; at += STEP) {
    const plan = typeof options.run === 'function' ? options.run(at) : {};
    if (plan !== null) await collect(db, at, plan);
    await runWatches(env, { now: () => at + 3 * 60000, fetch: options.send || buyer().send });
  }
}

// ---------------------------------------------------------------- switched off, and unlisted

test('with no signing key the watch does not exist: no address, no document, no work', async () => {
  const db = new TestD1();
  const env = settings(db, { WATCH_SIGNING_KEY: undefined, WATCH_LISTED: 'true' });
  const get = async (path, init) => worker.fetch(new Request(`${ORIGIN}${path}`, init), env, context());
  for (const { path } of watchEndpoints()) {
    assert.equal((await get(path)).status, 404, path);
    assert.equal((await get(path, { method: 'POST', body: '{"regulator":"SEC"}' })).status, 404, path);
  }
  assert.equal((await get('/api/watch/status?id=wch_' + 'a'.repeat(32))).status, 404);
  assert.equal((await get('/.well-known/jwks.json')).status, 404);
  assert.deepEqual((await (await get('/health')).json()).watch, { status: 'off' });
  for (const path of ['/llms.txt', '/openapi.json', '/.well-known/x402']) {
    assert.doesNotMatch(await (await get(path)).text(), /api\/watch/, path);
  }
  const unread = { prepare() { throw new Error('the database was read'); } };
  assert.equal(await runWatches({ ...env, DB: unread }), null);
});

test('on but unlisted, every address asks exactly one dollar and nothing names any of them', async () => {
  const { env } = await onSale();
  assert.equal(watchEndpoints().length, LISTINGS.length + 1);
  for (const { path } of watchEndpoints()) {
    for (const probe of [{ method: 'GET' }, { method: 'POST' }, { method: 'POST', body: { regulator: 'sec' } }]) {
      const { response, status } = await call(env, path, probe);
      assert.equal(status, 402, path);
      const challenge = decodeHeader(response.headers.get('PAYMENT-REQUIRED'));
      assert.equal(challenge.accepts.length, 1);
      assert.equal(challenge.accepts[0].amount, '1000000');
      assert.equal(challenge.accepts[0].network, 'eip155:8453');
      assert.equal(challenge.accepts[0].payTo, PAY_TO);
      assert.equal(challenge.resource.url, `${ORIGIN}${path}`);
      assert.equal(challenge.extensions, undefined, 'no directory listing before the launch');
    }
  }
  for (const path of ['/', '/llms.txt', '/openapi.json', '/.well-known/x402']) {
    const text = await (await worker.fetch(new Request(`${ORIGIN}${path}`), env, context())).text();
    assert.doesNotMatch(text, /api\/watch|\$1\.00/, path);
  }
  const health = await (await worker.fetch(new Request(`${ORIGIN}/health`), env, context())).json();
  assert.deepEqual(health.watch, { status: 'on', listed: false });
  assert.ok(!JSON.stringify(health).includes(KEY.d));
});

test('the watch is listed in production, and the registry entry says what it costs', () => {
  assert.match(read('wrangler.toml'), /^WATCH_LISTED = "true"$/m);
  const server = JSON.parse(read('server.json'));
  assert.ok(server.description.includes(`${WATCH_PRICE} to watch for ${WATCH_DAYS} days`), server.description);
  assert.ok(server.description.length <= 100, 'the registry takes 100 characters');
});

test('the front page names the watch only while it can be bought, and a card only while one is taken', () => {
  const price = { status: 'on', price: '$0.01', networkLabel: 'Base' };
  for (const [pricing, watch] of [[price, undefined], [price, { listed: false }], [{ status: 'off' }, { listed: true }]]) {
    assert.doesNotMatch(renderLanding(ORIGIN, pricing, watch), /id="watch"|api\/watch/);
  }
  const page = (cards) => renderLanding(ORIGIN, price, { listed: true, cards });
  assert.match(page(false), /id="watch"[\s\S]*\$1\.00, paid once[\s\S]*\/api\/watch\/search[\s\S]*No refunds/);
  assert.doesNotMatch(page(false), /by card through Stripe/);
  assert.match(page(true), /in USDC with x402 or by card through Stripe/);
});

test('once listed, each document names its own address, and only the Bazaar address carries a Bazaar listing', async () => {
  const { env } = await onSale({ WATCH_LISTED: 'true' });
  const text = async (path) => (await worker.fetch(new Request(`${ORIGIN}${path}`), env, context())).text();
  const instructions = async () => {
    const response = await worker.fetch(
      new Request(`${ORIGIN}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) }),
      env,
      context()
    );
    return (await response.json()).result.instructions;
  };
  const named = { llms: await text('/llms.txt'), catalogue: (await text('/openapi.json')) + (await text('/.well-known/x402')), registry: await instructions(), search: await text('/') };
  for (const [listing, document] of Object.entries(named)) {
    const addresses = new Set([...document.matchAll(/\/api\/watch(?:\/[a-z]+)?/g)].map((m) => m[0]).filter((a) => a !== '/api/watch/status'));
    assert.deepEqual([...addresses], [watchPath(listing)], listing);
    assert.doesNotMatch(document, /\bfree\b|no charge/i, listing);
  }
  for (const { listing, path } of watchEndpoints()) {
    const { response } = await call(env, path, { method: 'GET' });
    const { extensions } = decodeHeader(response.headers.get('PAYMENT-REQUIRED'));
    if (listing !== 'bazaar') assert.equal(extensions, undefined, path);
    else assert.deepEqual(parseOrder(JSON.stringify(extensions.bazaar.info.input.body)).error, undefined, 'the example order is one we accept');
  }
  assert.ok(WATCH_DESCRIPTION.length < 300 && WATCH_DESCRIPTION.startsWith('Use when'));
  assert.match(WATCH_DESCRIPTION, /no refunds/, 'said before the payment, not after');
  assert.equal(openApiDocument({ listed: true }).paths[watchPath('catalogue')].post['x-payment-info'].price.amount, '1.00');
});

// ---------------------------------------------------------------- buying one

test('one payment buys one watch, with a receipt anyone can verify', async () => {
  const { db, env } = await onSale();
  const points = [];
  env.AGENT_CALLS = { writeDataPoint: (p) => points.push(p) };
  const { status, json, response, service } = await buy(env, { regulator: 'sec' }, { path: '/api/watch/llms' });
  assert.equal(status, 200, JSON.stringify(json));
  assert.deepEqual(service.seen, { verify: 1, settle: 1 });
  assert.match(json.watch.id, /^wch_[0-9a-f]{32}$/);
  assert.equal(json.watch.regulator, 'SEC');
  assert.equal(json.watch.feeds.length, 3);
  assert.equal(Date.parse(json.watch.ends_at) - Date.parse(json.watch.starts_at), WATCH_DAYS * DAY);
  assert.equal(decodeHeader(response.headers.get('PAYMENT-RESPONSE')).success, true);

  const receipt = await readReceipt(env, json.receipt);
  assert.equal(receipt.type, 'watch.receipt');
  assert.equal(receipt.watch_id, json.watch.id);
  assert.deepEqual(receipt.price, { amount: '1000000', asset: 'USDC', decimals: 6, network: 'eip155:8453' });
  assert.deepEqual(receipt.payment, { rail: 'x402', settlement: 'settled', transaction: '0x' + 'cd'.repeat(32) });
  assert.ok(!JSON.stringify(receipt).includes('11'.repeat(20)), 'the receipt does not name the wallet');

  const [row] = await rows(db, 'SELECT * FROM watches');
  assert.equal(row.listing, 'llms');
  assert.equal(row.settlement, 'settled');
  assert.match(row.payer_hash, /^[0-9a-f]{32}$/);
  assert.ok(!JSON.stringify(row).includes('11'.repeat(20)), 'the wallet itself is not stored');
  assert.deepEqual(await rows(db, "SELECT tool, outcome, calls FROM tool_usage_daily WHERE outcome = 'paid'"), [{ tool: 'api:watch/llms', outcome: 'paid', calls: 1 }].map((r) => Object.assign(Object.create(null), r)));
  const paid = points.filter((p) => p.blobs[2] === 'paid');
  assert.equal(paid.length, 1);
  assert.equal(paid[0].blobs[1], 'watch/llms');
  assert.equal(paid[0].doubles[0], 1000000);
});

test('a tampered receipt does not verify', async () => {
  const { env } = await onSale();
  const { json } = await buy(env);
  const [header, payload, signature] = json.receipt.split('.');
  const claims = JSON.parse(Buffer.from(payload, 'base64url'));
  const forged = Buffer.from(JSON.stringify({ ...claims, regulator: 'FCA' })).toString('base64url');
  await assert.rejects(readReceipt(env, `${header}.${forged}.${signature}`), /the signature verifies/);
});

test('an order that cannot be filled is refused before any price or payment', async () => {
  const { db, env } = await onSale();
  const bad = [
    ['not json', 400],
    ['[]', 400],
    ['{}', 400],
    [{ regulator: 'FINRA' }, 400],
    [{ regulator: 'TPR' }, 400],
    [{ regulator: ['SEC'] }, 400],
    [{ regulator: 'SEC', days: 60 }, 400],
    [{ regulator: 'SEC', webhook: 'http://agent.example.com/' }, 400],
    [{ regulator: 'SEC', webhook: 7 }, 400],
    [{ regulator: 'SEC', webhook: `https://agent.example.com/${'a'.repeat(600)}` }, 400],
    [`{"regulator":"SEC","webhook":"${'a'.repeat(5000)}"}`, 413],
  ];
  const priced = await call(env, '/api/watch', { body: { regulator: 'SEC' } });
  for (const [body, expected] of bad) {
    for (const headers of [{}, pay(priced)]) {
      const service = facilitator();
      const { status } = await call(env, '/api/watch', { body, headers, service });
      assert.equal(status, expected, JSON.stringify(body).slice(0, 80));
      assert.equal(service.seen.verify, 0);
    }
  }
  assert.equal((await call(env, '/api/watch', { headers: pay(priced) })).status, 400, 'a payment with no order');
  assert.deepEqual(await rows(db, 'SELECT id FROM watches'), []);
});

test('a regulator is sold only while its last check is complete and recent', async () => {
  const sec = { body: { regulator: 'SEC' } };
  const never = settings(new TestD1());
  assert.equal((await call(never, '/api/watch', sec)).status, 503, 'never checked');

  const { db, env } = await onSale();
  assert.equal((await call(env, '/api/watch', sec)).status, 402);
  assert.equal((await call(env, '/api/watch', { ...sec, now: T0 + 3 * HOUR })).status, 503, 'the last check is too old');

  const priced = await call(env, '/api/watch', sec);
  await collect(db, T0 + HOUR, { failed: ['us-sec-final-rules'] });
  await runWatches(env, { now: () => T0 + HOUR + 60000 });
  const now = T0 + HOUR + 2 * 60000;
  const late = await call(env, '/api/watch', { ...sec, headers: pay(priced, { now }), now });
  assert.equal(late.status, 503, 'one of its three feeds failed');
  assert.equal(late.json.error, 'not_on_sale');
  assert.equal(late.service.seen.verify, 0, 'and no payment was touched');
  assert.equal((await call(env, '/api/watch', { body: { regulator: 'FCA' }, now })).status, 402, 'another regulator still sells');
});

test('a licence key does not buy a watch, a paid GET is refused, and neither is charged', async () => {
  const { env } = await onSale();
  const order = { body: { regulator: 'SEC' } };
  const priced = await call(env, '/api/watch', order);
  const key = await call(env, '/api/watch', { ...order, headers: { ...pay(priced), Authorization: `Bearer dapk_${'a'.repeat(43)}` } });
  assert.equal(key.status, 400);
  assert.equal(key.service.seen.verify, 0);
  const got = await call(env, '/api/watch', { method: 'GET', headers: pay(priced) });
  assert.equal(got.status, 405);
  assert.equal(got.service.seen.verify, 0);
  assert.equal((await call(env, '/api/watch', { method: 'PUT', ...order })).status, 405);
  assert.equal((await call(env, '/api/watch/newspaper', { method: 'GET' })).status, 404, 'an address that is not a listing');
});

test('a payment for the wrong amount, or valid for too long, buys nothing', async () => {
  const { db, env } = await onSale();
  const order = { body: { regulator: 'SEC' } };
  const priced = await call(env, '/api/watch', order);
  const cent = decodeHeader(pay(priced)['PAYMENT-SIGNATURE']);
  cent.accepted = { ...cent.accepted, amount: '10000' };
  cent.payload.authorization.value = '10000';
  assert.equal((await call(env, '/api/watch', { ...order, headers: { 'PAYMENT-SIGNATURE': encodeHeader(cent) } })).status, 402);
  assert.equal((await call(env, '/api/watch', { ...order, headers: pay(priced, { validFor: 2 * 3600 }) })).status, 402);
  assert.equal((await call(env, '/api/watch', { ...order, headers: pay(priced), service: facilitator({ valid: false }) })).status, 402);
  assert.deepEqual(await rows(db, 'SELECT id FROM watches'), []);
});

// ---------------------------------------------------------------- when the payment goes wrong

test('one payment sent twice, or to two addresses, opens one watch', async () => {
  const { db, env } = await onSale();
  const order = { body: { regulator: 'SEC' } };
  const priced = await call(env, '/api/watch', order);
  const headers = pay(priced);
  assert.equal((await call(env, '/api/watch', { ...order, headers })).status, 200);
  assert.equal((await call(env, '/api/watch', { ...order, headers })).status, 402);
  assert.equal((await call(env, '/api/watch/bazaar', { ...order, headers })).status, 402);
  const both = await Promise.all([1, 2].map(() => call(env, '/api/watch', { ...order, headers: pay(priced, { nonce: '33' }) })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 402]);
  assert.equal((await rows(db, 'SELECT id FROM watches')).length, 2);
});

test('a payment that is refused at settlement leaves no watch', async () => {
  const { db, env } = await onSale();
  const service = facilitator({ settle: async (p, r) => ({ success: false, errorReason: 'insufficient_funds', transaction: '', network: r.network }) });
  const { status, json } = await buy(env, { regulator: 'SEC' }, { service });
  assert.equal(status, 402);
  assert.equal(json.watch, undefined);
  assert.deepEqual(await rows(db, 'SELECT id FROM watches'), []);
});

test('when the payment service never answers, the buyer keeps the watch and it is not counted as a sale', async () => {
  const { db, env } = await onSale();
  for (const settle of [
    async () => { const { FacilitatorError } = await import('../src/x402/facilitator.ts'); throw new FacilitatorError('timed out'); },
    async () => { throw new Error('something else'); },
  ]) {
    db.db.exec('DELETE FROM watches; DELETE FROM payment_claims; DELETE FROM watch_events;');
    const order = { body: { regulator: 'SEC' } };
    const headers = pay(await call(env, '/api/watch', order));
    const first = await call(env, '/api/watch', { ...order, headers, service: facilitator({ settle }) });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(first.json.watch.settlement, 'unconfirmed');
    assert.match(first.json.message, /do not pay again/);
    assert.equal(first.response.headers.get('PAYMENT-RESPONSE'), null);
    assert.equal((await readReceipt(env, first.json.receipt)).payment.settlement, 'unconfirmed');

    const again = await call(env, '/api/watch', { ...order, headers });
    assert.equal(again.status, 200);
    assert.equal(again.json.watch.id, first.json.watch.id, 'the same payment finds the same watch');
    assert.deepEqual((await rows(db, 'SELECT settlement FROM watches')).map((r) => r.settlement), ['settled']);
  }
});

test('a payment that opened one watch cannot be moved to another order', async () => {
  const { db, env } = await onSale();
  const headers = pay(await call(env, '/api/watch', { body: { regulator: 'SEC' } }));
  const lost = facilitator({ settle: async () => { throw new Error('no answer'); } });
  await call(env, '/api/watch', { body: { regulator: 'SEC' }, headers, service: lost });
  const moved = await call(env, '/api/watch', { body: { regulator: 'FCA' }, headers });
  assert.equal(moved.status, 409);
  assert.equal(moved.service.seen.settle, 0);
  assert.deepEqual((await rows(db, 'SELECT regulator FROM watches')).map((r) => r.regulator), ['SEC']);
});

test('a buyer who has paid is answered even when our own record of it fails', async () => {
  const { db, env } = await onSale();
  const batch = db.batch.bind(db);
  const failing = Object.create(db, { batch: { value: async () => { throw new Error('D1 is down'); } } });
  const { status, json } = await buy({ ...env, DB: failing });
  assert.equal(status, 200);
  assert.equal((await readReceipt(env, json.receipt)).payment.settlement, 'settled');
  db.batch = batch;
  assert.deepEqual((await rows(db, 'SELECT status, settlement FROM watches')).map((r) => ({ ...r })), [{ status: 'active', settlement: 'unconfirmed' }]);
});

test('nothing is sold on a key that cannot sign, or before the tables exist', async () => {
  const { env, db } = await onSale();
  const other = jwkOf();
  for (const key of ['{', '{}', JSON.stringify({ ...KEY, d: undefined }), JSON.stringify({ ...KEY, x: other.x })]) {
    const broken = { ...env, WATCH_SIGNING_KEY: key };
    const { status, service } = await call(broken, '/api/watch', { body: { regulator: 'SEC' } });
    assert.equal(status, 503, key.slice(0, 20));
    assert.equal(service.seen.verify, 0);
    const health = await (await worker.fetch(new Request(`${ORIGIN}/health`), broken, context())).json();
    assert.equal(health.watch.status, 'misconfigured');
    assert.ok(!JSON.stringify(health).includes(KEY.d));
  }
  db.db.exec('DROP TABLE watches');
  const health = await (await worker.fetch(new Request(`${ORIGIN}/health`), env, context())).json();
  assert.equal(health.watch.status, 'degraded');
  assert.equal((await call(env, '/api/watch', { body: { regulator: 'SEC' }, headers: pay(await call(env, '/api/watch', { method: 'GET' })) })).status, 503);
});

// ---------------------------------------------------------------- webhooks

test('a webhook must be a public https address, and not one of ours', () => {
  for (const good of ['https://agent.example.com/a?b=c', 'https://hooks.example.co.uk/', 'https://xn--bcher-kva.example.com/x']) {
    assert.equal(checkWebhook(good).url, good);
  }
  assert.equal(checkWebhook('https://agent.example.com/a#part').url, 'https://agent.example.com/a');
  for (const bad of [
    '', 'agent.example.com', 'http://agent.example.com/', 'https://agent.example.com:8443/', 'https://user:pass@agent.example.com/',
    'https://127.0.0.1/', 'https://2130706433/', 'https://0x7f.1/', 'https://[::1]/', 'https://169.254.169.254/latest', 'https://localhost/', 'https://intranet/',
    'https://..example.com/', 'https://-.com/', 'https://db.internal/', 'https://printer.local/', 'https://printer.local./', 'https://bellwether.dap.solutions/api/watch', 'https://dap.solutions/', 'https://DAP.Solutions./x',
    'https://dap-bellwether.dap-solutions.workers.dev/', 'ftp://agent.example.com/', 'javascript:alert(1)', null, 5, {},
  ]) {
    assert.ok(checkWebhook(bad).error, String(bad));
  }
});

test('random orders never throw, and none gets a private address through', () => {
  const parts = ['https://', 'http://', '//', '@', ':', '127.0.0.1', '[::1]', 'localhost', '.local', 'a.example.com', '%00', '\u0000', '..', '#', '?', '\\', 'x'.repeat(30), '0x7f000001', '\u3002', 'dap.solutions'];
  let seed = 7;
  const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
  let accepted = 0;
  for (let i = 0; i < 20000; i += 1) {
    const webhook = Array.from({ length: 1 + next(6) }, () => parts[next(parts.length)]).join('');
    const { order, error } = parseOrder(JSON.stringify({ regulator: 'SEC', webhook }));
    assert.ok(Boolean(order) !== Boolean(error));
    if (!order) continue;
    accepted += 1;
    const { protocol, hostname, port, username } = new URL(order.webhook);
    assert.equal(protocol + port + username, 'https:');
    assert.doesNotMatch(hostname, /^[\d.]+$|^\[|^\.|\.\.|(^|\.)(localhost|local|dap\.solutions)\.?$/, order.webhook);
  }
  assert.ok(accepted > 30, `the generator reached valid addresses (${accepted})`);
});

test('a webhook is proven before anything is charged', async () => {
  const { db, env } = await onSale();
  const order = { regulator: 'SEC', webhook: HOOK };
  for (const send of [
    buyer({ proves: false }).send,
    async () => { throw new Error('connection refused'); },
    async (url, init) => new Response(init.body, { status: 302, headers: { Location: 'https://elsewhere.example.com/' } }),
    async (url, init) => new Response(JSON.stringify({ challenge: JSON.parse(init.body).challenge, pad: 'x'.repeat(5000) })),
  ]) {
    const { status, json, service } = await buy(env, order, { send });
    assert.equal(status, 422, JSON.stringify(json));
    assert.deepEqual(service.seen, { verify: 1, settle: 0 });
  }
  assert.deepEqual(await rows(db, 'SELECT id FROM watches'), []);

  const hook = buyer();
  const { status, json } = await buy(env, order, { send: hook.send });
  assert.equal(status, 200, 'and the same payment can be sent again once it is fixed');
  assert.equal(hook.challenges.length, 1);
  assert.equal(json.watch.push, true);
  assert.ok(!JSON.stringify(json).includes('secret-token'), 'the answer does not repeat the webhook');
});

// ---------------------------------------------------------------- alerts

test('a watch hears of each new and amended publication once, and only its own regulator and period', async () => {
  const { db, env } = await onSale();
  const { json } = await buy(env);
  const first = T0 + 5 * HOUR + 45 * 60000;
  await collect(db, first, {
    items: {
      'us-sec-press': [{ guid: 'old', title: 'Published before the sale' }, { guid: 'new', title: 'New rule' }],
      'uk-fca-news': [{ guid: 'fca', title: 'Another regulator' }],
    },
  });
  await runWatches(env, { now: () => first + 60000 });
  await runWatches(env, { now: () => first + 11 * 60000 });
  let watch = await readWatch(env, json.watch.id);
  assert.deepEqual(kinds(watch), ['started', 'change']);
  assert.equal(watch.events[1].change.kind, 'new');
  assert.equal(watch.events[1].change.record.title, 'New rule');

  await collect(db, first + 6 * HOUR, { items: { 'us-sec-press': [{ guid: 'new', title: 'New rule, corrected' }] } });
  await runWatches(env, { now: () => first + 6 * HOUR + 60000 });
  watch = await readWatch(env, json.watch.id);
  assert.deepEqual(kinds(watch), ['started', 'change', 'change']);
  assert.equal(watch.events[2].change.kind, 'amended');
  assert.equal(watch.events[2].change.revision, 2);

  const later = await readWatch(env, json.watch.id, `&since=${watch.events[1].created_at}`);
  assert.deepEqual(kinds(later), ['change'], 'since returns only what came after');
  const check = await readReceipt(env, watch.checks[0].receipt);
  assert.equal(check.type, 'watch.check');
  assert.equal(check.regulator, 'SEC');
  assert.equal(check.status, 'ok');
  assert.equal(check.new_publications, 1);
  assert.equal(check.previous_check_at, iso(T0 - 15 * 60000));
});

test('a publication collected but not yet recorded when the watch is bought is still an alert', async () => {
  const { db, env } = await onSale();
  await collect(db, T0 - 60000, { items: { 'us-sec-press': [{ guid: 'between', title: 'In between' }] } });
  const { json } = await buy(env);
  await runWatches(env, { now: () => T0 + 60000 });
  assert.deepEqual(kinds(await readWatch(env, json.watch.id)), ['change', 'started'].sort().reverse());
});

test('a source we may only link to is alerted with its title and link, never its text', async () => {
  const { db, env } = await onSale();
  assert.equal(sourceById('uk-fca-news').linkOnly, true);
  const hook = buyer();
  const { json } = await buy(env, { regulator: 'FCA', webhook: HOOK }, { send: hook.send });
  await collect(db, T0 + 6 * HOUR, { items: { 'uk-fca-news': [{ guid: 'n', title: 'FCA notice', summary: 'Words we may not repeat' }] } });
  await runWatches(env, { now: () => T0 + 6 * HOUR + 60000, fetch: hook.send });
  const everything = JSON.stringify([await readWatch(env, json.watch.id), hook.alerts]) + Buffer.from(hook.alerts.at(-1).body.receipt.split('.')[1], 'base64url');
  assert.match(everything, /FCA notice/);
  assert.doesNotMatch(everything, /may not repeat/);
});

test('the real ingest writes what the watch reads', async () => {
  const db = new TestD1();
  const env = settings(db);
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => (String(url) === sourceById('us-cftc-press').feedUrl ? new Response('gone', { status: 404 }) : new Response(FEED, { status: 200 }));
  try {
    await runIngest(db);
  } finally {
    globalThis.fetch = original;
  }
  await runWatches(env);
  const checks = Object.fromEntries((await rows(db, 'SELECT regulator, status, receipt FROM watch_checks')).map((r) => [r.regulator, r]));
  assert.deepEqual(Object.keys(checks).sort(), watchableRegulators().sort());
  assert.equal(checks.CFTC.status, 'missed');
  assert.equal(checks.SEC.status, 'ok');
  assert.equal((await readReceipt(env, checks.SEC.receipt)).new_publications, 3);
});

// ---------------------------------------------------------------- missed checks, added days, the end

test('a failed feed is signed as a miss, the watch is warned once, and told when it is back', async () => {
  const { db, env } = await onSale();
  const hook = buyer();
  const { json } = await buy(env, { regulator: 'SEC', webhook: HOOK }, { send: hook.send });
  const other = await buy(env, { regulator: 'FCA' }, { payment: { nonce: '44' } });
  await collect(db, T0 + 6 * HOUR, { failed: ['us-sec-proposed-rules'] });
  await runWatches(env, { now: () => T0 + 6 * HOUR + 3 * 60000, fetch: hook.send });
  const warning = hook.alerts.find((a) => a.body.event.type === 'watch.check_missed');
  assert.ok(warning, 'pushed at once');
  const receipt = await readReceipt(env, warning.body.event.receipt);
  assert.equal(receipt.status, 'missed');
  assert.deepEqual(receipt.feeds_missed, [sourceById('us-sec-proposed-rules').name]);
  assert.deepEqual(kinds(await readWatch(env, json.watch.id)), ['started', 'check_missed']);
  assert.deepEqual(kinds(await readWatch(env, other.json.watch.id)), ['started'], 'another regulator is not warned');

  // Still down for two more hours, on another feed: the same outage, so nothing more is said.
  for (const [hour, failed] of [[7, ['us-sec-proposed-rules']], [8, ['us-sec-press']]]) {
    await collect(db, T0 + hour * HOUR, { failed });
    await runWatches(env, { now: () => T0 + hour * HOUR + 60000, fetch: hook.send });
  }
  assert.equal((await readWatch(env, json.watch.id)).watch.checks_missed_since, iso(T0 + 6 * HOUR));
  for (const hour of [9, 10]) {
    await collect(db, T0 + hour * HOUR);
    await runWatches(env, { now: () => T0 + hour * HOUR + 60000, fetch: hook.send });
  }
  const after = await readWatch(env, json.watch.id);
  assert.deepEqual(kinds(after), ['started', 'check_missed', 'check_restored']);
  assert.equal(after.events[2].missed_since, iso(T0 + 6 * HOUR));
  assert.equal((await readReceipt(env, after.events[2].receipt)).status, 'ok');
  assert.equal(after.watch.checks_missed_since, null);
  assert.deepEqual(after.checks.map((c) => c.status), ['missed', 'missed', 'missed', 'ok', 'ok'], 'every check in the outage is on record');

  await collect(db, T0 + 11 * HOUR, { failed: ['us-sec-press'] });
  await runWatches(env, { now: () => T0 + 11 * HOUR + 60000, fetch: hook.send });
  assert.equal(hook.alerts.filter((a) => a.body.event.type === 'watch.check_missed').length, 2, 'a new outage is a new warning');
});

test('when collection stops altogether every watch is told once, and told when it is back', async () => {
  const { db, env } = await onSale();
  const { json } = await buy(env);
  const last = T0 - 15 * 60000;
  await runWatches(env, { now: () => last + 2 * HOUR });
  assert.deepEqual(kinds(await readWatch(env, json.watch.id)), ['started'], 'within a cycle and an hour is not yet a silence');
  for (const later of [2 * HOUR + 60000, 9 * HOUR, 40 * HOUR]) await runWatches(env, { now: () => last + later });
  const watch = await readWatch(env, json.watch.id);
  assert.deepEqual(kinds(watch), ['started', 'check_missed']);
  assert.equal((await readReceipt(env, watch.events[1].receipt)).previous_check_at, iso(last));
  await collect(db, last + 42 * HOUR);
  await runWatches(env, { now: () => last + 42 * HOUR + 60000 });
  const back = await readWatch(env, json.watch.id);
  assert.equal(back.watch.missed_days, 1, 'the day with no check at all is then judged missed');
  assert.deepEqual(kinds(back).sort(), ['check_missed', 'check_restored', 'day_added', 'started']);
});

test('a day with no complete check adds a day, and a day with one does not', async () => {
  const { db, env } = await onSale();
  const { json } = await buy(env);
  const failed = ['us-sec-press'];
  const base = T0 + 5 * HOUR + 45 * 60000;
  // Day 0: three of four fail. Day 1: all four fail. Day 2: all four pass.
  const plan = [failed, failed, [], failed, failed, failed, failed, failed, [], [], [], []];
  for (const [i, f] of plan.entries()) {
    const at = base + i * 6 * HOUR;
    await collect(db, at, { failed: f });
    await runWatches(env, { now: () => at + 60000 });
  }
  await collect(db, base + 12 * 6 * HOUR);
  await runWatches(env, { now: () => base + 12 * 6 * HOUR + 60000 });
  const { watch, events } = await readWatch(env, json.watch.id);
  assert.equal(watch.missed_days, 1);
  assert.equal(watch.added_days, 1);
  assert.equal(Date.parse(watch.ends_at) - Date.parse(watch.starts_at), (WATCH_DAYS + 1) * DAY);
  const added = events.filter((e) => e.type === 'watch.day_added');
  assert.equal(added.length, 1);
  assert.equal(added[0].day_missed, iso(T0 + DAY));
});

test('a watch ends on its day with a signed summary, sends its last alert, and forgets the webhook', async () => {
  const { db, env } = await onSale();
  const hook = buyer();
  const { json } = await buy(env, { regulator: 'SEC', webhook: HOOK }, { send: hook.send });
  const first = T0 + 5 * HOUR + 45 * 60000;
  const end = T0 + WATCH_DAYS * DAY;
  await pass(db, env, first, end - 60000, { send: hook.send });
  assert.equal((await readWatch(env, json.watch.id)).watch.status, 'active', 'still running on the last check before the end');
  await pass(db, env, first + WATCH_DAYS * DAY, first + WATCH_DAYS * DAY + 6 * HOUR, {
    send: hook.send,
    run: (at) => (at === first + WATCH_DAYS * DAY ? { items: { 'us-sec-press': [{ guid: 'last', title: 'On the last check' }] } } : {}),
  });
  const { watch, summary } = await readWatch(env, json.watch.id);
  assert.equal(watch.status, 'ended');
  const claims = await readReceipt(env, summary);
  assert.equal(claims.type, 'watch.summary');
  assert.equal(claims.ended_at, iso(end));
  assert.equal(claims.days_missed, 0);
  assert.equal(claims.checks_missed, 0);
  assert.equal(claims.checks_complete, WATCH_DAYS * 4 + 1);
  assert.equal(claims.changes_alerted, 1);
  assert.deepEqual(hook.alerts.map((a) => a.body.event.type), ['watch.started', 'watch.change', 'watch.ended']);
  assert.deepEqual((await rows(db, 'SELECT webhook FROM watches')).map((r) => r.webhook), [null]);

  await collect(db, end + 7 * DAY, { items: { 'us-sec-press': [{ guid: 'after', title: 'After the end' }] } });
  await runWatches(env, { now: () => end + 7 * DAY + 60000, fetch: hook.send });
  assert.equal(hook.alerts.length, 3, 'nothing after the end');
  await collect(db, end + 92 * DAY);
  await runWatches(env, { now: () => end + 92 * DAY + 60000 });
  const old = await readWatch(env, json.watch.id);
  assert.deepEqual(old.events, [], 'alerts are deleted 90 days later');
  assert.ok(old.receipt && old.summary, 'the receipts are kept');
});

test('a feed that never comes back adds at most thirty days, then the watch ends', async () => {
  const { db, env } = await onSale();
  const { json } = await buy(env, { regulator: 'CFTC' });
  await pass(db, env, T0 + 5 * HOUR + 45 * 60000, T0 + (WATCH_DAYS + MAX_ADDED_DAYS + 1) * DAY, { run: () => ({ failed: ['us-cftc-press'] }) });
  const { watch } = await readWatch(env, json.watch.id);
  assert.equal(watch.status, 'ended');
  assert.equal(watch.added_days, MAX_ADDED_DAYS);
  assert.equal(Date.parse(watch.ends_at) - Date.parse(watch.starts_at), (WATCH_DAYS + MAX_ADDED_DAYS) * DAY);
});

// ---------------------------------------------------------------- sending

test('every alert is signed, carries its id, and is sent once however many runs overlap', async () => {
  const { db, env } = await onSale();
  const hook = buyer();
  await buy(env, { regulator: 'SEC', webhook: HOOK }, { send: hook.send });
  await collect(db, T0 + 6 * HOUR, { items: { 'us-sec-press': [{ guid: 'n', title: 'New rule' }] } });
  const now = () => T0 + 6 * HOUR + 60000;
  await Promise.all([1, 2, 3].map(() => runWatches(env, { now, fetch: hook.send })));
  await runWatches(env, { now: () => now() + 10 * 60000, fetch: hook.send });
  assert.deepEqual(hook.alerts.map((a) => a.body.event.type).sort(), ['watch.change', 'watch.started']);
  for (const { url, body, headers } of hook.alerts) {
    assert.equal(url, HOOK);
    assert.equal(headers['Bellwether-Event-Id'], body.event.id);
    const claims = await readReceipt(env, body.receipt);
    assert.equal(claims.type, 'watch.alert');
    assert.deepEqual(claims.event, body.event, 'the signature covers the whole alert');
  }
});

test('two runs that pick up the same alert at the same moment send it once', async () => {
  const { db, env } = await onSale();
  const hook = buyer();
  await buy(env, { regulator: 'SEC', webhook: HOOK }, { send: hook.send });
  // Both runs read the list of due alerts before either takes one.
  const waiting = [];
  const together = () => new Promise((resolve) => { waiting.push(resolve); if (waiting.length === 2) waiting.forEach((go) => go()); });
  const prepare = (sql) => {
    const statement = db.prepare(sql);
    if (!sql.startsWith('SELECT id, watch_id, attempts')) return statement;
    return { bind: (...args) => ({ all: async () => { const found = await statement.bind(...args).all(); await together(); return found; } }) };
  };
  const slow = { ...env, DB: { prepare, batch: (statements) => db.batch(statements) } };
  const runs = await Promise.all([1, 2].map(() => runWatches(slow, { now: () => T0 + 60000, fetch: hook.send })));
  assert.deepEqual(runs.map((r) => r.due), [1, 1], 'both saw it');
  assert.equal(hook.alerts.length, 1);
});

test('one watch hears its alerts in order, the end last, however slowly they are signed or answered', async () => {
  const { db, env } = await onSale();
  const heard = [];
  let busy = 0;
  const send = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.type === 'watch.challenge') return Response.json({ challenge: body.challenge });
    busy += 1;
    assert.equal(busy, 1, 'one at a time');
    await new Promise((resolve) => setTimeout(resolve, 10 - heard.length));
    busy -= 1;
    heard.push(body.event.type);
    return new Response(null, { status: 204 });
  };
  await buy(env, { regulator: 'SEC', webhook: HOOK }, { send });
  const end = T0 + (WATCH_DAYS + MAX_ADDED_DAYS) * DAY + HOUR;
  await collect(db, end, { items: { 'us-sec-press': Array.from({ length: 6 }, (_, i) => ({ guid: `g${i}`, title: `Rule ${i}` })) } });
  await runWatches(env, { now: () => end + 60000, fetch: send });
  assert.equal(heard[0], 'watch.started');
  assert.equal(heard.filter((t) => t === 'watch.change').length, 6);
  assert.equal(heard.at(-1), 'watch.ended');
});

test('an alert that fails is tried five times over about a day, then left for pick up', async () => {
  const { db, env } = await onSale();
  const hook = buyer({ statuses: [500, 'throws', 302, 404, 503, 200] });
  const { json } = await buy(env, { regulator: 'SEC', webhook: HOOK }, { send: hook.send });
  const tries = [];
  for (let at = T0; at < T0 + 4 * DAY; at += 10 * 60000) {
    const before = hook.alerts.length;
    await db.prepare('UPDATE watch_checks SET checked_at = ?').bind(iso(at)).run().catch(() => {});
    await runWatches(env, { now: () => at, fetch: hook.send });
    if (hook.alerts.length > before) tries.push((at - T0) / 60000);
  }
  assert.deepEqual(tries, [0, 10, 70, 430, 1870]);
  assert.deepEqual((await rows(db, "SELECT delivery, attempts FROM watch_events WHERE kind = 'started'")).map((r) => ({ ...r })), [{ delivery: 'failed', attempts: 5 }]);
  assert.ok(kinds(await readWatch(env, json.watch.id)).includes('started'), 'and it is still there to pick up');
});

test('an address that is down is tried once a run, however many alerts wait for it', async () => {
  const { db, env } = await onSale();
  const hook = buyer({ statuses: [500, 500] });
  await buy(env, { regulator: 'SEC', webhook: HOOK }, { send: hook.send });
  await collect(db, T0 + 6 * HOUR, { items: { 'us-sec-press': Array.from({ length: 5 }, (_, i) => ({ guid: `g${i}`, title: `Rule ${i}` })) } });
  await runWatches(env, { now: () => T0 + 6 * HOUR + 60000, fetch: hook.send });
  assert.equal(hook.alerts.length, 1);
  await runWatches(env, { now: () => T0 + 6 * HOUR + 11 * 60000, fetch: hook.send });
  assert.equal(hook.alerts.length, 2);
  await runWatches(env, { now: () => T0 + 6 * HOUR + 110 * 60000, fetch: hook.send });
  assert.equal(new Set(hook.alerts.map((a) => a.body.event.id)).size, 6, 'and all of them once it is back');
});

test('an address that answers 410 is never called again, and the watch runs on', async () => {
  const { db, env } = await onSale();
  const hook = buyer({ statuses: [410] });
  const { json } = await buy(env, { regulator: 'SEC', webhook: HOOK }, { send: hook.send });
  await runWatches(env, { now: () => T0 + 60000, fetch: hook.send });
  await collect(db, T0 + 6 * HOUR, { items: { 'us-sec-press': [{ guid: 'n', title: 'New rule' }] } });
  await runWatches(env, { now: () => T0 + 6 * HOUR + 60000, fetch: hook.send });
  assert.equal(hook.alerts.length, 1);
  assert.deepEqual(kinds(await readWatch(env, json.watch.id)), ['started', 'change']);
});

// ---------------------------------------------------------------- picking up

test('only the id opens a watch, and it never shows the webhook, the wallet or the payment', async () => {
  const { env } = await onSale();
  const { json } = await buy(env, { regulator: 'SEC', webhook: HOOK });
  for (const bad of ['', '?id=', '?id=wch_1', `?id=${json.watch.id}&x=1`, `?id=${json.watch.id}&since=yesterday`]) {
    assert.equal((await call(env, `/api/watch/status${bad}`, { method: 'GET' })).status, 400, bad);
  }
  assert.equal((await call(env, `/api/watch/status?id=wch_${'0'.repeat(32)}`, { method: 'GET' })).status, 404);
  assert.equal((await call(env, `/api/watch/status?id=${json.watch.id}`, { method: 'POST', body: {} })).status, 405);
  const response = await worker.fetch(new Request(`${ORIGIN}/api/watch/status?id=${json.watch.id}`), env, context());
  assert.equal(response.status, 200, 'the whole Worker answers it, unpriced');
  assert.match(response.headers.get('Link'), /terms\/api/);
  const text = await response.text();
  for (const secret of ['agent.example.com', 'secret-token', '11'.repeat(20), 'payment_ref', 'payer_hash']) assert.ok(!text.includes(secret), secret);
});

// ---------------------------------------------------------------- the crons, the scripts and the documents

test('the two crons in wrangler.toml are the ones the Worker tells apart, and each does only its own job', async () => {
  const crons = JSON.parse(/^crons = (\[.*\])$/m.exec(read('wrangler.toml'))[1]);
  assert.equal(CHECK_HOURS, 1);
  assert.deepEqual(crons, ['0 * * * *', WATCH_CRON]);
  assert.ok(!WATCH_CRON.split(' ')[0].split(',').includes('0'), 'never at the minute the ingest starts');

  const { db, env } = await onSale();
  const original = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = async () => { fetched += 1; return new Response(FEED, { status: 200 }); };
  const runs = async () => (await rows(db, 'SELECT COUNT(*) AS n FROM ingest_runs'))[0].n;
  try {
    const ctx = context();
    await worker.scheduled({ cron: WATCH_CRON }, env, ctx);
    await Promise.all(ctx.jobs);
    assert.equal(fetched, 0, 'the watch cron collects nothing');
    assert.equal(await runs(), 1);
    const later = context();
    await worker.scheduled({ cron: crons[0] }, env, later);
    await Promise.all(later.jobs);
    assert.equal(fetched, enabledSources().length);
    assert.equal(await runs(), 2);
  } finally {
    globalThis.fetch = original;
  }
});

test('collection is hourly only while the watch is on, and every sixth hour while it is off', async () => {
  const { env } = await onSale();
  const at = (hour) => ({ cron: '0 * * * *', scheduledTime: Date.UTC(2026, 11, 28, hour, 0, 4) });
  const hours = (settingsNow) => Array.from({ length: 24 }, (_, hour) => hour).filter((hour) => collectsNow(at(hour), settingsNow));
  assert.deepEqual(hours({ ...env, WATCH_SIGNING_KEY: undefined }), [0, 6, 12, 18]);
  assert.equal(hours(env).length, 24);
  assert.equal(collectsNow({}, {}), true, 'an event with no time collects');

  const original = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = async () => { fetched += 1; return new Response(FEED, { status: 200 }); };
  try {
    for (const [hour, expected] of [[1, 0], [6, enabledSources().length]]) {
      const ctx = context();
      await worker.scheduled(at(hour), { DB: new TestD1() }, ctx);
      await Promise.all(ctx.jobs);
      assert.equal(fetched, expected, `hour ${hour}`);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test('a buyer can read every check, a page at a time, and misses none', async () => {
  const { db, env } = await onSale();
  const { json } = await buy(env);
  const all = 1100;
  await db.batch(
    Array.from({ length: all }, (_, i) =>
      db.prepare("INSERT INTO watch_checks (regulator, checked_at, status, ok_feeds, failed_feeds, receipt) VALUES ('SEC', ?, 'ok', '[]', '[]', 'r')").bind(iso(T0 + (i + 1) * HOUR))
    )
  );
  const seen = [];
  let since = '';
  let pages = 0;
  do {
    const answer = await readWatch(env, json.watch.id, since);
    seen.push(...answer.checks.map((c) => c.checked_at));
    since = answer.next_since ? `&since=${answer.next_since}` : null;
    pages += 1;
  } while (since && pages < 10);
  assert.equal(pages, 3);
  assert.equal(new Set(seen).size, all);
  assert.equal(seen.length, all);
});

test('a page never ends between two alerts of the same moment', () => {
  const rows = (...groups) => groups.flatMap(([time, n]) => Array.from({ length: n }, () => ({ time })));
  const cut = (list) => { const { rows: kept, more } = page(list, (r) => r.time); return [kept.length, more]; };
  assert.deepEqual(cut(rows(['a', 500])), [500, false]);
  assert.deepEqual(cut(rows(['a', 499], ['b', 2])), [499, true]);
  assert.deepEqual(cut(rows(['a', 500], ['b', 1])), [500, true]);
  assert.deepEqual(cut(rows(['a', 501])), [501, false], 'one moment longer than a page is sent whole');
});

test('a watch run that fails is logged and breaks nothing', async () => {
  const { env, db } = await onSale();
  db.db.exec('DROP TABLE watch_events');
  await collect(db, T0);
  const ctx = context();
  const logged = [];
  const original = console.error;
  console.error = (line) => logged.push(line);
  try {
    await worker.scheduled({ cron: WATCH_CRON }, env, ctx);
    await Promise.all(ctx.jobs);
  } finally {
    console.error = original;
  }
  assert.match(logged.join('\n'), /watch run failed/);
  assert.equal((await rows(db, 'SELECT MAX(checked_at) AS at FROM watch_checks'))[0].at, iso(T0 - 15 * 60000), 'the check waits for its alerts');
});

test('the live check accepts the watch switched off, or on at one dollar, and nothing else', async () => {
  const { env } = await onSale({ X402_PAY_TO: '0xa590d98bbee97533bd7dfed19c0a89ffeeeb1384' });
  const run = async (settingsNow, rewrite = (r) => r) =>
    (await checkOnce(ORIGIN, { fetch: async (url, init) => rewrite(await worker.fetch(new Request(url, init), settingsNow, context()), new URL(url).pathname) })).find((r) => r.name.includes('watch'));
  assert.equal((await run({ ...env, WATCH_SIGNING_KEY: undefined })).ok, true);
  const on = await run(env);
  assert.equal(on.ok, true, on.detail);
  assert.match(on.detail, /^1000000 on eip155:8453/);
  const cheaper = await run(env, (response, path) => {
    if (path !== '/api/watch') return response;
    const challenge = decodeHeader(response.headers.get('PAYMENT-REQUIRED'));
    challenge.accepts[0].amount = '10000';
    return new Response('{}', { status: 402, headers: { 'PAYMENT-REQUIRED': encodeHeader(challenge) } });
  });
  assert.equal(cheaper.ok, false);
  assert.equal((await run(env, (response, path) => (path === '/api/watch' ? new Response('{}') : response))).ok, false);
});

test('the key script makes one private key, keeps it, and never shows it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bellwether-key-'));
  try {
    const file = join(dir, 'new', 'key.json');
    const make = () => execFileSync(process.execPath, [join(root, 'scripts', 'watch-key.mjs'), file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(make().trim(), file);
    const key = readFileSync(file, 'utf8');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    make();
    assert.equal(readFileSync(file, 'utf8'), key, 'a second run keeps the first key');
    const { env } = await onSale({ WATCH_SIGNING_KEY: key });
    assert.equal((await call(env, '/api/watch', { method: 'GET' })).status, 402, 'the Worker takes it as it is');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the sales report runs, and keeps an unconfirmed payment apart from a sale', async () => {
  const { db, env } = await onSale();
  await buy(env, { regulator: 'SEC' }, { path: '/api/watch/bazaar' });
  await buy(env, { regulator: 'SEC' }, { path: '/api/watch/bazaar', payment: { nonce: '55' }, service: facilitator({ settle: async () => { throw new Error('no answer'); } }) });
  const report = await rows(db, read('scripts/watch-sales.sql'));
  assert.deepEqual(report.map((r) => [r.listing, r.settlement, r.watches]).sort(), [['bazaar', 'settled', 1], ['bazaar', 'unconfirmed', 1]]);
});

test('no file this change adds carries a dash where a dash is barred, or the barred word', () => {
  const barred = new RegExp(`\\b${'G'}${'0'}\\b`);
  for (const file of [
    'src/watch.js', 'src/watch-config.js', 'src/watch-run.js', 'src/webhooks.js', 'src/receipts.js',
    'scripts/watch-key.mjs', 'scripts/watch-on.sh', 'scripts/watch-sales.sql', 'test/watch.test.mjs',
  ]) {
    assert.doesNotMatch(read(file), /[\u2013\u2014]/, file);
    assert.doesNotMatch(read(file), barred, file);
  }
});
