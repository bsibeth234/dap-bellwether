#!/usr/bin/env node
/**
 * Sells watches by card through Stripe's own sandbox, with the code the Worker runs. No real card and no
 * money. This is what proves the stand in the tests use (test/fixtures/stripe.mjs) against Stripe itself.
 *
 *   bash scripts/cards-try.sh          asks for a sandbox key, then runs this
 *
 * Tokens come from Stripe's test helper, which grants one without an agent:
 * https://docs.stripe.com/agentic-commerce/concepts/shared-payment-tokens. The database is a throwaway on
 * this computer. Nothing here reaches the live service. Exit 0 only when every line passes.
 */
import { generateKeyPairSync } from 'node:crypto';

import { TestD1 } from '../test/d1-shim.mjs';
import { recordIngestRun, recordSourceHealth } from '../src/db.js';
import { enabledSources } from '../src/sources.js';
import { STRIPE_VERSION, cardState } from '../src/stripe.js';
import { handleWatch } from '../src/watch.js';
import { runWatches } from '../src/watch-run.js';

const { kty, crv, x, d } = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
const env = {
  DB: new TestD1(),
  X402_PAY_TO: `0x${'7a'.repeat(20)}`,
  X402_NETWORKS: 'eip155:84532',
  ALLOWANCE_KEY: 'sandbox'.repeat(8),
  CDP_API_KEY_ID: 'unused',
  CDP_API_KEY_SECRET: 's'.repeat(88),
  WATCH_SIGNING_KEY: JSON.stringify({ kty, crv, x, d }),
  STRIPE_SECRET_KEY: (process.env.STRIPE_SECRET_KEY || '').trim(),
  STRIPE_PROFILE_ID: (process.env.STRIPE_PROFILE_ID || '').trim(),
  STRIPE_TEST_MODE: 'true',
};
const card = cardState(env);
if (card.status !== 'on' || card.livemode) {
  console.error(`A sandbox key and its test profile are needed. ${card.reason || 'These are live.'}`);
  process.exit(2);
}

const at = Date.now();
const stamp = new Date(at - 60000).toISOString();
for (const source of enabledSources()) await recordSourceHealth(env.DB, source, { ok: true, itemCount: 1, now: stamp });
await recordIngestRun(env.DB, { startedAt: new Date(at - 120000).toISOString(), finishedAt: stamp, attempted: 9, ok: 9, failed: 0, inserted: 0, revised: 0, unchanged: 0 });
await runWatches(env);

async function order(headers = {}) {
  const request = new Request('https://bellwether.dap.solutions/api/watch/stripe', { method: 'POST', headers, body: '{"regulator":"SEC"}' });
  const response = await handleWatch(request, env, { waitUntil() {} });
  return { status: response.status, headers: response.headers, body: await response.json() };
}

/** A token for a test card, or null where Stripe's helper will not grant one for it. */
async function grant(paymentMethod, maxAmount = 100) {
  const response = await fetch('https://api.stripe.com/v1/test_helpers/shared_payment/granted_tokens', {
    method: 'POST',
    headers: { Authorization: `Bearer ${card.key}`, 'Stripe-Version': STRIPE_VERSION, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ payment_method: paymentMethod, 'usage_limits[currency]': 'usd', 'usage_limits[max_amount]': String(maxAmount), 'usage_limits[expires_at]': String(Math.floor(Date.now() / 1000) + 3600) }).toString(),
  });
  const body = await response.json();
  if (response.status === 200) return body.id;
  console.log(`      Stripe would not grant a token for ${paymentMethod}: ${(body.error && body.error.message) || response.status}`);
  return null;
}

/** Asks the price and pays it with a token. */
async function pay(token) {
  const priced = await order();
  const challenge = Object.fromEntries([...priced.headers.get('WWW-Authenticate').matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  const headers = { Authorization: `Payment ${Buffer.from(JSON.stringify({ challenge, payload: { spt: token } })).toString('base64url')}` };
  return { headers, answer: await order(headers) };
}

const count = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM watches').first()).n;
let failed = 0;
const line = (ok, name, detail) => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

const good = await grant('pm_card_visa');
if (!good) {
  line(false, 'a test card is charged one dollar');
} else {
  const { headers, answer } = await pay(good);
  const receipt = answer.headers.get('Payment-Receipt');
  const payment = receipt ? JSON.parse(Buffer.from(receipt, 'base64url')).reference : '';
  line(answer.status === 200 && answer.body.watch.settlement === 'settled', 'a test card is charged one dollar and a watch opens', payment || JSON.stringify(answer.body));
  const again = await order(headers);
  line(again.status === 200 && again.body.watch.id === (answer.body.watch || {}).id && (await count()) === 1, 'the same payment sent again is the same watch');
  const { answer: reused } = await pay(good);
  line(reused.status === 402 && (await count()) === 1, 'the token cannot pay twice', reused.body.detail);
  const { payer_hash: buyer } = (await env.DB.prepare('SELECT payer_hash FROM watches').first()) || {};
  console.log(`      Buyers can be told apart by card: ${buyer ? 'yes' : 'no, Stripe gave no fingerprint. Count them in the Stripe dashboard.'}`);
}
const refusals = [
  ['pm_card_visa', 50, 'a token for too little is refused'],
  ['pm_card_chargeDeclined', 100, 'a declined card leaves no watch'],
  ['pm_card_authenticationRequired', 100, 'a card that wants a person there leaves no watch'],
];
for (const [method, max, name] of refusals) {
  const before = await count();
  const token = await grant(method, max);
  if (!token) continue;
  const { answer } = await pay(token);
  line(answer.status === 402 && (await count()) === before && answer.headers.has('WWW-Authenticate'), name, answer.body.detail || `${answer.status}`);
}
console.log(failed === 0 ? '\nEvery line passed. The payments are in the sandbox dashboard, under Payments.' : `\n${failed} failed.`);
process.exit(failed === 0 ? 0 : 1);
