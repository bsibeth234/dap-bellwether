/**
 * Paying for a regulator watch by card: the price, the payment, and every way it can go wrong.
 *
 * Stripe is a stand in that keeps the rules Stripe documents (fixtures/stripe.mjs). The buyer's side is
 * written here from the published specification, not with the code under test: challenges are read, and their
 * ids recomputed, independently.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync } from 'node:crypto';

import { TestD1 } from './d1-shim.mjs';
import { grant, stripeStandIn } from './fixtures/stripe.mjs';
import worker from '../src/index.js';
import { recordIngestRun, recordSourceHealth } from '../src/db.js';
import { openApiDocument } from '../src/openapi.js';
import { enabledSources } from '../src/sources.js';
import { cardState } from '../src/stripe.js';
import { handleWatch } from '../src/watch.js';
import { runWatches } from '../src/watch-run.js';
import { watchEndpoints, watchState } from '../src/watch-config.js';
import { decodeHeader, encodeHeader } from '../src/x402/codec.ts';
import { cardMatches, checkOnce } from '../scripts/live-check.mjs';

const ORIGIN = 'https://bellwether.dap.solutions';
const T0 = Date.UTC(2026, 11, 29, 12, 15, 0);
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const HOOK = 'https://agent.example.com/alerts?token=secret-token';
const KEY = `rk_live_${'A1b2'.repeat(10)}`;
const PROFILE = 'profile_61TestBellwether';
const SPT = 'spt_1N4Zv32eZvKYlo2CPhVPkJlW';
const { kty, crv, x, d } = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });

const context = () => ({ jobs: [], waitUntil(p) { this.jobs.push(p); }, passThroughOnException() {} });
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const unb64 = (text) => JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
const all = async (db, sql) => (await db.prepare(sql).all()).results.map((r) => ({ ...r }));

/** Every regulator collected and recorded a few minutes before a time, so all are on sale then. */
async function checked(env, at, failed = []) {
  const stamp = new Date(at - 10 * MINUTE).toISOString();
  for (const source of enabledSources()) await recordSourceHealth(env.DB, source, failed.includes(source.id) ? { ok: false, error: 'HTTP 500', now: stamp } : { ok: true, itemCount: 1, now: stamp });
  await recordIngestRun(env.DB, { startedAt: new Date(at - 11 * MINUTE).toISOString(), finishedAt: stamp, attempted: 9, ok: 9 - failed.length, failed: failed.length, inserted: 0, revised: 0, unchanged: 0 });
  await runWatches(env, { now: () => at - 5 * MINUTE });
}

async function shop(extra = {}, stripeOptions = {}) {
  const db = new TestD1();
  const points = [];
  const env = {
    DB: db,
    X402_PAY_TO: `0x${'7a'.repeat(20)}`,
    X402_NETWORKS: 'eip155:8453',
    ALLOWANCE_KEY: 'k'.repeat(64),
    CDP_API_KEY_ID: 'test-key-id',
    CDP_API_KEY_SECRET: 's'.repeat(88),
    WATCH_SIGNING_KEY: JSON.stringify({ kty, crv, x, d }),
    WATCH_LISTED: 'false',
    STRIPE_SECRET_KEY: KEY,
    STRIPE_PROFILE_ID: PROFILE,
    AGENT_CALLS: { writeDataPoint: (p) => points.push(p) },
    ...extra,
  };
  await checked(env, T0);
  const stripe = stripeStandIn({ key: env.STRIPE_SECRET_KEY, tokens: { [SPT]: grant(T0) }, ...stripeOptions });
  const waits = [];
  const hooks = [];
  const world = { db, env, stripe, points, waits, hooks, proves: true };
  world.call = async (path = '/api/watch', { method = 'POST', body = { regulator: 'SEC' }, headers = {}, now = T0, send, stripeSend } = {}) => {
    const ctx = context();
    const text = method === 'GET' || method === 'HEAD' || body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const response = await handleWatch(new Request(`${ORIGIN}${path}`, { method, headers, body: text }), env, ctx, {
      facilitator: world.facilitator || { verify: async () => assert.fail('no wallet pays here'), settle: async () => assert.fail('no wallet pays here'), supported: async () => ({ kinds: [] }) },
      now: () => now,
      fetch: send || (async (url, init) => {
        const sent = JSON.parse(init.body);
        hooks.push(sent);
        return world.proves ? Response.json({ challenge: sent.challenge }) : new Response('ok');
      }),
      stripe: stripeSend || stripe.send,
      wait: async (ms) => void waits.push(ms),
    });
    await Promise.all(ctx.jobs);
    const raw = await response.text();
    return { response, status: response.status, json: raw ? JSON.parse(raw) : null };
  };
  world.watches = () => all(db, 'SELECT * FROM watches');
  return world;
}

/** The card offer in a 402, read as the specification says. */
function offer(response) {
  const header = response.headers.get('WWW-Authenticate');
  assert.match(header, /^Payment /);
  const challenge = Object.fromEntries([...header.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  return { header, challenge, request: unb64(challenge.request) };
}

const credential = (challenge, payload = { spt: SPT }) => ({ Authorization: `Payment ${b64({ challenge, payload })}` });

/** Asks the price, then pays it by card. */
async function buy(world, order = { regulator: 'SEC' }, { path = '/api/watch', spt = SPT, ...options } = {}) {
  const priced = await world.call(path, { body: order, now: options.now });
  assert.equal(priced.status, 402, JSON.stringify(priced.json));
  const headers = credential(offer(priced.response).challenge, { spt });
  return { headers, ...(await world.call(path, { body: order, headers, ...options })) };
}

/** A refusal that charged nobody, says why, and carries both ways to pay again. */
function assertRefused(answer, code) {
  assert.equal(answer.status, 402, JSON.stringify(answer.json));
  assert.equal(answer.response.headers.get('Content-Type'), 'application/problem+json');
  assert.equal(answer.json.type, `https://paymentauth.org/problems/${code}`);
  assert.equal(answer.json.status, 402);
  assert.match(answer.json.detail, /[Nn]othing (more )?was charged/);
  assert.equal(answer.response.headers.get('Payment-Receipt'), null);
  assert.match(answer.response.headers.get('Cache-Control'), /no-store/);
  assert.equal(decodeHeader(answer.response.headers.get('PAYMENT-REQUIRED')).accepts[0].amount, '1000000');
  return offer(answer.response);
}

// ---------------------------------------------------------------- off, wrong, on

test('with no Stripe settings no card is offered, taken or named', async () => {
  const world = await shop({ STRIPE_SECRET_KEY: undefined, STRIPE_PROFILE_ID: undefined, WATCH_LISTED: 'true' });
  for (const headers of [{}, { Authorization: `Payment ${b64({ challenge: {}, payload: { spt: SPT } })}` }]) {
    const { status, response } = await world.call('/api/watch', { headers });
    assert.equal(status, 402);
    assert.equal(response.headers.get('WWW-Authenticate'), null);
  }
  assert.deepEqual(world.stripe.seen.requests, []);
  for (const path of ['/llms.txt', '/openapi.json']) {
    const text = await (await worker.fetch(new Request(`${ORIGIN}${path}`), world.env, context())).text();
    assert.doesNotMatch(text, /by card|Payment-Receipt|WWW-Authenticate/, path);
  }
});

test('a wrong Stripe setting stops cards alone, and says so without showing the key', async () => {
  const test_ = `sk_test_${'A1b2'.repeat(10)}`;
  const wrong = [
    { STRIPE_SECRET_KEY: undefined },
    { STRIPE_PROFILE_ID: undefined },
    { STRIPE_SECRET_KEY: 'pk_live_abcdefghijklmnop' },
    { STRIPE_SECRET_KEY: 'whatever' },
    { STRIPE_PROFILE_ID: 'acct_123456789' },
    { STRIPE_PROFILE_ID: 'profile_test_61Bellwether' },
    { STRIPE_SECRET_KEY: test_ },
    { STRIPE_SECRET_KEY: test_, STRIPE_PROFILE_ID: 'profile_test_61Bellwether' },
    { STRIPE_SECRET_KEY: test_, STRIPE_TEST_MODE: 'true' },
  ];
  for (const settings of wrong) {
    const world = await shop(settings);
    assert.equal(cardState(world.env).status, 'misconfigured', JSON.stringify(settings));
    const { status, response } = await world.call();
    assert.equal(status, 402, 'the watch still sells with x402');
    assert.equal(response.headers.get('WWW-Authenticate'), null);
    const health = await (await worker.fetch(new Request(`${ORIGIN}/health`), world.env, context())).json();
    assert.equal(health.watch.status, 'on');
    assert.equal(health.watch.cards.status, 'misconfigured');
    assert.ok(health.watch.cards.reason);
    assert.doesNotMatch(JSON.stringify(health), /A1b2A1b2/);
  }
  const live = await shop();
  const health = await (await worker.fetch(new Request(`${ORIGIN}/health`), live.env, context())).json();
  assert.deepEqual(health.watch, { status: 'on', listed: false, cards: { status: 'on', livemode: true } });
  const tried = cardState({ STRIPE_SECRET_KEY: test_, STRIPE_PROFILE_ID: 'profile_test_61Bellwether', STRIPE_TEST_MODE: 'true' });
  assert.equal(tried.livemode, false, 'a test key runs only where it was asked for');
});

test('every address offers one dollar by card beside the x402 price, and every offer is its own', async () => {
  const world = await shop();
  const ids = new Set();
  for (const { path } of watchEndpoints()) {
    for (const probe of [{ method: 'GET' }, { method: 'HEAD' }, { body: '' }, { body: { regulator: 'sec' } }]) {
      const { status, response } = await world.call(path, probe);
      assert.equal(status, 402, path);
      assert.equal(decodeHeader(response.headers.get('PAYMENT-REQUIRED')).accepts[0].amount, '1000000');
      const { challenge, request } = offer(response);
      ids.add(challenge.id);
      assert.deepEqual([challenge.realm, challenge.method, challenge.intent], ['bellwether.dap.solutions', 'stripe', 'charge']);
      assert.equal(Date.parse(challenge.expires), T0 + 10 * MINUTE);
      assert.equal(request.amount, '100');
      assert.equal(request.currency, 'usd');
      assert.deepEqual(request.methodDetails, { livemode: true, networkId: PROFILE, paymentMethodTypes: ['card', 'link'] });
      assert.match(request.description, /30 days\. No refunds\.$/, 'the person who approves the spend is told');
      assert.equal(/: SEC,/.test(request.description), Boolean(probe.body), 'and which regulator, once it is known');
      // The specification's binding, computed here: HMAC-SHA256 over realm|method|intent|request|expires|digest|opaque.
      const secret = createHmac('sha256', KEY).update('mpp-challenge-signing').digest('base64');
      const bound = [challenge.realm, challenge.method, challenge.intent, challenge.request, challenge.expires, '', ''].join('|');
      assert.equal(challenge.id, createHmac('sha256', secret).update(bound).digest('base64url'));
      const text = Buffer.from(challenge.request, 'base64url').toString();
      assert.equal(text, JSON.stringify(Object.fromEntries(Object.entries(request).sort(([a], [b]) => (a < b ? -1 : 1)))), 'keys in order (RFC 8785)');
    }
  }
  assert.equal(ids.size, watchEndpoints().length * 4);
});

// ---------------------------------------------------------------- a sale

test('a card payment buys one watch, charged once, with receipts from both sides', async () => {
  const world = await shop();
  const { status, json, response } = await buy(world, { regulator: 'SEC', webhook: HOOK }, { path: '/api/watch/stripe' });
  assert.equal(status, 200, JSON.stringify(json));
  assert.equal(json.watch.settlement, 'settled');
  assert.match(json.message, /is running/);

  const [charged] = world.stripe.seen.charged;
  assert.equal(world.stripe.seen.charged.length, 1);
  assert.deepEqual([charged.amount, charged.currency], [100, 'usd']);
  assert.equal(charged.form['automatic_payment_methods[allow_redirects]'], 'never');
  assert.equal(charged.form['metadata[watch]'], json.watch.id.slice(0, 12));
  assert.ok(!JSON.stringify(charged).includes(json.watch.id), 'Stripe is never given the id that reads the watch');
  assert.ok(!JSON.stringify(charged).includes('agent.example.com'), 'nor the webhook');

  assert.deepEqual(unb64(response.headers.get('Payment-Receipt')), { method: 'stripe', reference: charged.id, status: 'success', timestamp: new Date(T0).toISOString() });
  assert.match(response.headers.get('Cache-Control'), /private/);
  assert.equal(response.headers.get('PAYMENT-RESPONSE'), null);
  const receipt = JSON.parse(Buffer.from(json.receipt.split('.')[1], 'base64url'));
  assert.deepEqual(receipt.price, { amount: '100', currency: 'usd', decimals: 2 });
  assert.deepEqual(receipt.payment, { rail: 'stripe', settlement: 'settled', transaction: charged.id });

  const [row] = await world.watches();
  assert.deepEqual([row.rail, row.amount, row.network, row.listing, row.settlement, row.tx_hash], ['stripe', '100', 'stripe', 'stripe', 'settled', charged.id]);
  assert.match(row.payer_hash, /^[0-9a-f]{32}$/);
  const stored = JSON.stringify([await world.watches(), await all(world.db, 'SELECT * FROM payment_claims'), await all(world.db, 'SELECT * FROM watch_events'), world.points, json]);
  for (const secret of [SPT, 'FiNgErPrInT0001', KEY, '4242']) assert.ok(!stored.includes(secret), 'the token, the card and the key are not kept');

  const paid = world.points.filter((p) => p.blobs[2] === 'paid');
  assert.equal(paid.length, 1);
  assert.deepEqual(paid[0].blobs, ['bellwether', 'watch/stripe', 'paid', row.payer_hash, 'stripe', 'api']);
  assert.equal(paid[0].doubles[0], 1000000, 'one dollar, in the unit every sale is counted in');
  assert.deepEqual(await all(world.db, "SELECT tool, calls FROM tool_usage_daily WHERE outcome = 'paid'"), [{ tool: 'api:watch/stripe', calls: 1 }]);
});

test('two cards are two buyers, and one card twice is one', async () => {
  const world = await shop({}, { tokens: { spt_first: grant(T0), spt_again: grant(T0), spt_other: grant(T0, { fingerprint: 'another' }), spt_silent: grant(T0, { fingerprint: undefined }) } });
  for (const spt of ['spt_first', 'spt_again', 'spt_other', 'spt_silent']) assert.equal((await buy(world, { regulator: 'SEC' }, { spt })).status, 200, spt);
  const hashes = (await world.watches()).map((w) => w.payer_hash);
  assert.equal(new Set(hashes).size, 3);
  assert.equal(hashes.filter((h) => h === null).length, 1, 'a card Stripe does not identify is unknown, not a new buyer');
});

test('the same card payment sent again is the same watch and never a second charge', async () => {
  const world = await shop();
  const first = await buy(world);
  assert.equal(first.status, 200);
  await checked(world.env, T0 + 2 * HOUR, ['us-sec-press']);
  for (const now of [T0, T0 + MINUTE, T0 + 2 * HOUR]) {
    const again = await world.call('/api/watch', { headers: first.headers, now });
    assert.equal(again.status, 200, 'after its price expired, and while the regulator is off sale');
    assert.equal(again.json.watch.id, first.json.watch.id);
    assert.equal(again.json.receipt, first.json.receipt);
    assert.equal(unb64(again.response.headers.get('Payment-Receipt')).reference, unb64(first.response.headers.get('Payment-Receipt')).reference);
  }
  const moved = await world.call('/api/watch', { headers: first.headers, body: { regulator: 'FCA' } });
  assert.equal(moved.status, 409, 'and it cannot be moved to another order');
  assert.equal(world.stripe.seen.charged.length, 1);
  assert.equal((await world.watches()).length, 1);
  assert.equal(world.points.filter((p) => p.blobs[2] === 'paid').length, 1, 'counted once');
});

test('one price is paid once: a second card cannot use it, and two at once charge one', async () => {
  const world = await shop({}, { tokens: { [SPT]: grant(T0), spt_second: grant(T0), spt_third: grant(T0) } });
  const first = await buy(world);
  const { challenge } = unb64(first.headers.Authorization.slice(8));
  assertRefused(await world.call('/api/watch', { headers: credential(challenge, { spt: 'spt_second' }) }), 'invalid-challenge');
  assert.equal(world.stripe.seen.charged.length, 1);

  const priced = await world.call();
  const headers = credential(offer(priced.response).challenge, { spt: 'spt_third' });
  const both = await Promise.all([1, 2, 3].map(() => world.call('/api/watch', { headers })));
  assert.ok(both.some((r) => r.status === 200));
  assert.ok(both.every((r) => r.status === 200 || r.status === 402));
  assert.equal(world.stripe.seen.charged.length, 2);
  assert.equal((await world.watches()).length, 2);
});

// ---------------------------------------------------------------- what is refused before Stripe is asked for money

test('a price that was changed, expired, or is not ours buys nothing', async () => {
  const world = await shop();
  const priced = await world.call();
  const { challenge, request } = offer(priced.response);
  const flip = (text) => (text[0] === 'A' ? 'B' : 'A') + text.slice(1);
  const altered = [
    { ...challenge, id: flip(challenge.id) },
    { ...challenge, id: '' },
    { ...challenge, id: undefined },
    { ...challenge, realm: 'dap.solutions' },
    { ...challenge, method: 'tempo' },
    { ...challenge, intent: 'session' },
    { ...challenge, request: b64({ ...request, amount: '50' }) },
    { ...challenge, expires: new Date(T0 + 9 * HOUR).toISOString() },
    { ...challenge, digest: 'sha-256=:AAAA:' },
    { ...challenge, opaque: 'e30' },
    { ...challenge, header: 'Payment-Authorization' },
    { ...challenge, request: 7 },
  ];
  for (const changed of altered) assertRefused(await world.call('/api/watch', { headers: credential(changed) }), 'invalid-challenge');

  const other = await shop({ STRIPE_SECRET_KEY: `rk_live_${'Z9y8'.repeat(10)}` });
  assertRefused(await world.call('/api/watch', { headers: credential(offer((await other.call()).response).challenge) }), 'invalid-challenge');
  const profile = await shop({ STRIPE_PROFILE_ID: 'profile_61SomeoneElse' });
  assertRefused(await world.call('/api/watch', { headers: credential(offer((await profile.call()).response).challenge) }), 'invalid-challenge');
  assertRefused(await world.call('/api/watch', { headers: credential(challenge), body: { regulator: 'FCA' } }), 'invalid-challenge');
  assertRefused(await world.call('/api/watch', { headers: credential(challenge), now: T0 + 10 * MINUTE }), 'payment-expired');
  assert.deepEqual(world.stripe.seen.requests, []);
  assert.deepEqual(await world.watches(), []);

  const bare = offer((await world.call('/api/watch', { method: 'GET' })).response).challenge;
  assert.equal((await world.call('/api/watch', { headers: credential(bare) })).status, 200, 'a price asked without an order pays for one');
});

test('an Authorization that is not a payment is refused or ignored, and nothing breaks', async () => {
  const world = await shop();
  const { challenge } = offer((await world.call()).response);
  for (const value of ['Payment', 'Payment ', 'Payment !!!', 'Payment e30', `Payment ${b64([])}`, `Payment ${b64({ challenge })}`, `Payment ${b64({ challenge, payload: [] })}`,
    `Payment ${b64({ challenge, payload: { spt: SPT } })}, Payment ${b64({ challenge, payload: { spt: SPT } })}`, `Payment ${'A'.repeat(9000)}`]) {
    assertRefused(await world.call('/api/watch', { headers: { Authorization: value } }), 'malformed-credential');
  }
  for (const spt of [undefined, null, 7, '', 'tok_visa', 'spt_', 'spt_../../v1/refunds', 'spt_abcd?expand=x', `spt_${'a'.repeat(300)}`]) {
    assertRefused(await world.call('/api/watch', { headers: credential(challenge, { spt }) }), 'malformed-credential');
  }
  const plain = await world.call('/api/watch', { headers: { Authorization: 'Bearer something-else' } });
  assert.equal(plain.status, 402);
  assert.equal(plain.json.x402Version, 2, 'another scheme is not ours: the ordinary price');

  let seed = 11;
  const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const values = [undefined, null, 0, '', 'x', [], {}, true, 'stripe', 'charge', SPT, challenge.id, challenge.request, challenge.expires, '\u0000', '|', '9'.repeat(400)];
  for (let i = 0; i < 3000; i += 1) {
    const fuzzed = { ...challenge };
    for (const key of ['id', 'realm', 'method', 'intent', 'request', 'expires', 'digest']) if (next(3) === 0) fuzzed[key] = values[next(values.length)];
    if (JSON.stringify(fuzzed) === JSON.stringify(challenge)) continue;
    const { status } = await world.call('/api/watch', { headers: credential(fuzzed, { spt: values[next(values.length)], externalId: values[next(values.length)] }) });
    assert.equal(status, 402, JSON.stringify(fuzzed));
  }
  assert.deepEqual(world.stripe.seen.requests, []);
});

test('two payments at once, a licence key, a GET and an empty order are refused uncharged', async () => {
  const world = await shop();
  const { challenge } = offer((await world.call()).response);
  const card = credential(challenge);
  const tries = [
    [{ headers: { ...card, 'PAYMENT-SIGNATURE': 'abc' } }, 400],
    [{ headers: { ...card, 'X-API-Key': `dapk_${'a'.repeat(43)}` } }, 400],
    [{ headers: card, method: 'GET' }, 405],
    [{ headers: card, body: '' }, 400],
    [{ headers: card, body: { regulator: 'FINRA' } }, 400],
    [{ headers: card, method: 'PUT' }, 405],
  ];
  for (const [options, expected] of tries) assert.equal((await world.call('/api/watch', options)).status, expected, JSON.stringify(options).slice(0, 60));
  assert.deepEqual(world.stripe.seen.requests, []);
  assert.equal((await world.call('/api/watch', { headers: card })).status, 200, 'and the payment is still good');
});

test('a token that cannot pay is refused before the webhook is called or anything is written', async () => {
  const bad = {
    spt_used: grant(T0, { used: true }),
    spt_small: grant(T0, { max: 99 }),
    spt_euro: grant(T0, { currency: 'eur' }),
    spt_late: grant(T0, { expires: T0 / 1000 - 1 }),
    spt_test: grant(T0, { livemode: false }),
  };
  const world = await shop({}, { tokens: { ...bad, [SPT]: grant(T0) } });
  let fresh;
  for (const spt of [...Object.keys(bad), 'spt_unknown']) fresh = assertRefused(await buy(world, { regulator: 'SEC', webhook: HOOK }, { spt }), 'verification-failed');
  assert.ok(world.stripe.seen.requests.every((r) => r.method === 'GET'), 'no charge was tried');
  assert.deepEqual(world.hooks, []);
  assert.deepEqual(await world.watches(), []);
  const paid = await world.call('/api/watch', { headers: credential(fresh.challenge), body: { regulator: 'SEC', webhook: HOOK } });
  assert.equal(paid.status, 200, 'the price in a refusal can be paid');
});

test('a webhook that does not answer, or a regulator off sale, charges nothing and keeps the payment good', async () => {
  const world = await shop();
  world.proves = false;
  const order = { regulator: 'SEC', webhook: HOOK };
  const first = await buy(world, order);
  assert.equal(first.status, 422);
  await checked(world.env, T0 + 4 * MINUTE, ['us-sec-press']);
  assert.equal((await world.call('/api/watch', { body: order, headers: first.headers, now: T0 + 4 * MINUTE })).status, 503);
  await checked(world.env, T0 + 8 * MINUTE);
  assert.deepEqual(world.stripe.seen.charged, []);
  assert.deepEqual(await world.watches(), []);
  world.proves = true;
  assert.equal((await world.call('/api/watch', { body: order, headers: first.headers, now: T0 + 8 * MINUTE })).status, 200);
  assert.equal(world.stripe.seen.charged.length, 1);
});

// ---------------------------------------------------------------- when the charge goes wrong

test('a declined card leaves no watch, is not told why, and can be followed by another card', async () => {
  const world = await shop({}, { tokens: { spt_declined: grant(T0, { card: 'declined' }), spt_asks: grant(T0, { card: 'asks' }), [SPT]: grant(T0) } });
  const declined = await buy(world, { regulator: 'SEC' }, { spt: 'spt_declined' });
  const { challenge } = assertRefused(declined, 'verification-failed');
  assert.doesNotMatch(JSON.stringify(declined.json), /stolen/, 'the bank\'s reason stays with us');
  assertRefused(await world.call('/api/watch', { headers: declined.headers }), 'invalid-challenge');
  assertRefused(await buy(world, { regulator: 'SEC' }, { spt: 'spt_asks' }), 'verification-failed');
  assert.equal(world.stripe.seen.cancelled.length, 1, 'a payment waiting on a person is cancelled, so it cannot go through later');
  assert.deepEqual(await world.watches(), []);
  assert.deepEqual(world.stripe.seen.charged, []);
  assert.equal((await world.call('/api/watch', { headers: credential(challenge) })).status, 200);
  assert.equal(world.points.filter((p) => p.blobs[2] === 'paid').length, 1);
});

test('an answer lost on the way back is asked for again, and the card is charged once', async () => {
  for (const faults of [['lost'], ['unsent'], ['lost', 'conflict'], ['busy', 'lost'], ['conflict', 'busy']]) {
    const world = await shop({}, { faults: [...faults] });
    const { status, json } = await buy(world);
    assert.equal(status, 200, faults.join());
    assert.equal(json.watch.settlement, 'settled');
    assert.equal(world.stripe.seen.charged.length, 1);
    const charges = world.stripe.seen.requests.filter((r) => r.path === '/v1/payment_intents');
    assert.equal(charges.length, faults.length + 1);
    assert.equal(new Set(charges.map((r) => r.idempotencyKey)).size, 1);
    assert.equal(world.waits.length, faults.length);
  }
});

test('when Stripe never gives a clear answer the buyer keeps the watch, and sending it again settles it', async () => {
  const world = await shop({}, { faults: ['lost', 'lost', 'lost'] });
  const first = await buy(world);
  assert.equal(first.status, 200);
  assert.equal(first.json.watch.settlement, 'unconfirmed');
  assert.match(first.json.message, /do not pay again/);
  assert.equal(first.response.headers.get('Payment-Receipt'), null);
  assert.equal(world.points.filter((p) => p.blobs[2] === 'paid').length, 0, 'not counted as a sale');

  const again = await world.call('/api/watch', { headers: first.headers, now: T0 + HOUR });
  assert.equal(again.status, 200);
  assert.equal(again.json.watch.id, first.json.watch.id);
  assert.equal(again.json.watch.settlement, 'settled');
  assert.equal(world.stripe.seen.charged.length, 1);
  assert.deepEqual((await world.watches()).map((w) => [w.settlement, w.tx_hash]), [['settled', world.stripe.seen.charged[0].id]]);
  assert.match((await world.watches())[0].payer_hash, /^[0-9a-f]{32}$/);
});

test('an unconfirmed watch is removed only when Stripe says the card was declined', async () => {
  const failing = await shop({}, { faults: ['broken'] });
  const first = await buy(failing);
  assert.equal(first.json.watch.settlement, 'unconfirmed', 'a server error may hide a charge');
  assert.equal((await failing.call('/api/watch', { headers: first.headers })).json.watch.settlement, 'unconfirmed');
  // A day later Stripe has forgotten the key, and refuses the token as used. That says nothing about the first try.
  const forgotten = async (url, init) => ((init.method || 'GET') === 'POST' ? new Response('{"error":{"type":"invalid_request_error"}}', { status: 400 }) : failing.stripe.send(url, init));
  assert.equal((await failing.call('/api/watch', { headers: first.headers, stripeSend: forgotten })).status, 200);
  assert.equal((await failing.watches()).length, 1);

  const declined = await shop({}, { faults: ['unsent', 'unsent', 'unsent'], tokens: { [SPT]: grant(T0, { card: 'declined' }) } });
  const sent = await buy(declined);
  assert.equal(sent.json.watch.settlement, 'unconfirmed');
  assertRefused(await declined.call('/api/watch', { headers: sent.headers }), 'verification-failed');
  assert.deepEqual(await declined.watches(), []);
});

test('a sale once settled is never marked down by a later, less certain answer', async () => {
  const world = await shop({}, { faults: ['lost', 'lost', 'lost'] });
  const { headers } = await buy(world);
  const racing = async (url, init) => {
    if (init.method === 'POST') world.db.db.exec("UPDATE watches SET settlement = 'settled', tx_hash = 'pi_other'");
    throw new Error('timed out');
  };
  assert.equal((await world.call('/api/watch', { headers, stripeSend: racing })).status, 200);
  assert.deepEqual((await world.watches()).map((w) => [w.settlement, w.tx_hash]), [['settled', 'pi_other']]);
});

test('when Stripe refuses our key or is too busy, nothing is sold and the same payment works later', async () => {
  for (const faults of [['forbidden'], ['busy', 'busy', 'busy']]) {
    const world = await shop({}, { faults: [...faults] });
    const first = await buy(world);
    assert.equal(first.status, 503, faults.join());
    assert.equal(first.json.error, 'cards_unavailable');
    assert.deepEqual(await world.watches(), []);
    assert.equal((await world.call('/api/watch', { headers: first.headers })).status, 200);
    assert.equal(world.stripe.seen.charged.length, 1);
  }
  const locked = await shop();
  locked.stripe.seen.locked = true;
  const first = await buy(locked, { regulator: 'SEC', webhook: HOOK });
  assert.equal(first.status, 503, 'a token that cannot be checked is not charged');
  assert.deepEqual([locked.hooks, await locked.watches()], [[], []]);

  // Refused after a try that may have gone through: the buyer keeps the watch.
  const unsure = await shop({}, { faults: ['lost', 'forbidden'] });
  assert.equal((await buy(unsure)).json.watch.settlement, 'unconfirmed');
});

test('a payment Stripe has not finished runs the watch and is not counted as a sale', async () => {
  const world = await shop({}, { tokens: { [SPT]: grant(T0, { card: 'slow' }) } });
  const { status, json, response } = await buy(world);
  assert.equal(status, 200);
  assert.equal(json.watch.settlement, 'pending');
  assert.equal(response.headers.get('Payment-Receipt'), null);
  assert.equal(world.points.filter((p) => p.blobs[2] === 'paid').length, 0);
});

// ---------------------------------------------------------------- beside x402, in the documents, and live

test('a wallet still buys a watch while cards are on', async () => {
  const world = await shop();
  world.facilitator = {
    verify: async (p) => ({ isValid: true, payer: p.payload.authorization.from }),
    settle: async (p, r) => ({ success: true, transaction: `0x${'cd'.repeat(32)}`, network: r.network, payer: p.payload.authorization.from, amount: r.amount }),
    supported: async () => ({ kinds: [] }),
  };
  const accepted = decodeHeader((await world.call()).response.headers.get('PAYMENT-REQUIRED')).accepts[0];
  const s = Math.floor(T0 / 1000);
  const authorization = { from: `0x${'11'.repeat(20)}`, to: accepted.payTo, value: accepted.amount, validAfter: String(s - 10), validBefore: String(s + 60), nonce: `0x${'22'.repeat(32)}` };
  const { status, json } = await world.call('/api/watch', { headers: { 'PAYMENT-SIGNATURE': encodeHeader({ x402Version: 2, accepted, payload: { signature: `0x${'ab'.repeat(65)}`, authorization } }) } });
  assert.equal(status, 200, JSON.stringify(json));
  assert.deepEqual(world.stripe.seen.requests, []);
  assert.equal((await world.watches())[0].rail, 'x402');
});

test('once listed, the documents state the card price in the form its clients read', async () => {
  const world = await shop({ WATCH_LISTED: 'true' });
  const text = async (path) => (await worker.fetch(new Request(`${ORIGIN}${path}`), world.env, context())).text();
  assert.match(await text('/llms.txt'), /by card: .*method stripe.*\$1\.00, charged once/);
  const post = openApiDocument(watchState(world.env)).paths['/api/watch/catalogue'].post;
  assert.deepEqual(post['x-payment-info'].protocols, ['x402', 'mpp']);
  const [stated] = post['x-payment-info'].offers;
  assert.deepEqual([stated.method, stated.intent, stated.amount, stated.currency], ['stripe', 'charge', '100', 'usd']);
  assert.ok(post.responses['402'].headers['WWW-Authenticate'] && post.responses['200'].headers['Payment-Receipt']);
  assert.match(post.description, /by card via Stripe/);
});

test('the live check fails a card price that is not one real dollar', async () => {
  const world = await shop();
  const priced = await world.call('/api/watch', { method: 'GET' });
  assert.equal(cardMatches(priced.response).ok, true);
  assert.equal(cardMatches(new Response(null, { status: 402 })).ok, true, 'no card offered');
  const { header, request } = offer(priced.response);
  for (const terms of [{ ...request, amount: '10' }, { ...request, currency: 'cad' }, { ...request, methodDetails: { ...request.methodDetails, livemode: false } }, {}]) {
    const changed = header.replace(/request="[^"]+"/, `request="${b64(terms)}"`);
    assert.equal(cardMatches(new Response(null, { status: 402, headers: { 'WWW-Authenticate': changed } })).ok, false, JSON.stringify(terms));
  }
  const results = await checkOnce(ORIGIN, {
    fetch: async (url, init) => {
      if (!String(url).endsWith('/api/watch')) return worker.fetch(new Request(url, init), world.env, context());
      const real = (await world.call('/api/watch', { method: 'GET' })).response;
      const headers = new Headers(real.headers);
      headers.set('WWW-Authenticate', headers.get('WWW-Authenticate').replace(/request="[^"]+"/, `request="${b64({ ...request, amount: '1' })}"`));
      return new Response('{}', { status: 402, headers });
    },
    expected: { amount: '10000', network: 'eip155:8453', payTo: world.env.X402_PAY_TO },
  });
  assert.equal(results.find((r) => /regulator watch/.test(r.name)).ok, false);
});
