/**
 * The regulator watch, bought and read over HTTPS.
 *
 *   POST /api/watch             buys one: {"regulator":"SEC","webhook":"https://..."}, $1.00 with x402, or
 *                               by card once Stripe's settings are there
 *   POST /api/watch/<listing>   the same, at the address of one listing (watch-config.js), so a sale
 *                               shows which listing sent it
 *   GET  either of those        the price only, as a 402
 *   GET  /api/watch/status?id=  everything the watch has recorded, for whoever holds its id. Already paid.
 *
 * The order of a purchase, and what each step protects:
 *   1. the order is checked, then the regulator's last check    nothing is sold that cannot be delivered
 *   2. the gate verifies the payment                            the vendored gate, as on every priced path
 *   3. the webhook answers a challenge                          nobody can point alerts at someone else
 *   4. the watch is written, as unconfirmed                     so a charge can never leave nothing behind
 *   5. the gate settles the payment
 *   6. settled: the receipt is signed and the watch confirmed
 *      refused: the watch is removed and nothing was charged
 *      no answer from the payment service: the watch stays, unconfirmed. The transfer may have landed, and
 *      a buyer who may have paid keeps what they bought. It is not counted as a sale.
 *
 * One payment opens one watch: payment_ref is unique, and the gate's own claim refuses a replay before that.
 *
 * By card the order is the same, with Stripe in place of the payment service (sellByCard). The price is the
 * same 402, with a second offer in WWW-Authenticate (mpp.js). A buyer who sends the same card payment again
 * gets the same watch, never a second charge.
 */

import { canonicalPath } from './x402/path.ts';
import { decodeHeader } from './x402/codec.ts';
import { usdToAtomic } from './x402/price.ts';
import { json, note, outlivesClaim, priceWithError, pricedByGate, record, unanswerable, NOTICE, VALID_BEFORE_ERROR } from './api.js';
import { d1ReplayGuard, keyedHash } from './claims.js';
import { payerHash, recordCardSale, recordHttpCall, settled, settlementOf } from './agent-events.js';
import { presentedKey } from './licences.js';
import { challengeSecret, issueChallenge, paymentReceipt, problem, readCredential, verifyChallenge } from './mpp.js';
import { readCapped, utcDay } from './payments.js';
import { pricingFor } from './pricing.js';
import { canSign, signReceipt, ISSUER } from './receipts.js';
import { enabledSources, servable, sourceById } from './sources.js';
import { cardState, chargeToken, checkToken, isToken } from './stripe.js';
import { checkWebhook, proveWebhook } from './webhooks.js';
import {
  CHECK_HOURS,
  JWKS_PATH,
  MAX_ADDED_DAYS,
  WATCH_DAYS,
  WATCH_PRICE,
  WATCH_STATUS_PATH,
  listingOf,
  watchState,
  watchableRegulators,
} from './watch-config.js';

const DAY_MS = 86400000;
const MAX_ORDER_BYTES = 4096;
/** A regulator is sold only while its last check is complete and no older than two cycles and an hour. */
const FRESH_MS = (2 * CHECK_HOURS + 1) * 3600000;
const MAX_EVENTS = 500;
const WATCH_ID = /^wch_[0-9a-f]{32}$/;
/** What a card is asked: the same price, in cents. */
const CARD_AMOUNT = usdToAtomic(WATCH_PRICE, 2);
const CARD_CURRENCY = 'usd';
/** How long a card price can be paid. A person may have to approve the spend first. */
const CARD_OFFER_MS = 10 * 60000;

function refuse(status, error, message, extra) {
  return json({ error, message }, status, extra);
}

/** Whether the tables the watch writes exist. /health asks. */
export async function watchStoreReady(db) {
  try {
    await Promise.all(['watches', 'watch_checks', 'watch_events'].map((table) => db.prepare(`SELECT 1 FROM ${table} WHERE 0`).all()));
    return true;
  } catch {
    return false;
  }
}

/**
 * An order, checked before any payment is asked for. Strict, like the query endpoints: a misspelt field
 * must not buy something other than what was meant.
 *
 * @returns {{ order: { regulator: string, webhook: string|null } } | { error: string }}
 */
export function parseOrder(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const example = 'Send JSON such as {"regulator":"SEC"} or {"regulator":"SEC","webhook":"https://example.com/alerts"}.';
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { error: example };
  for (const key of Object.keys(body)) {
    if (key !== 'regulator' && key !== 'webhook') return { error: `Unknown field "${key}". ${example}` };
  }
  const regulators = watchableRegulators();
  const regulator = typeof body.regulator === 'string' ? body.regulator.trim().toUpperCase() : '';
  const found = regulators.find((r) => r.toUpperCase() === regulator);
  if (!found) return { error: `regulator must be one of ${regulators.join(', ')}.` };
  if (body.webhook === undefined || body.webhook === null) return { order: { regulator: found, webhook: null } };
  const webhook = checkWebhook(body.webhook);
  if (webhook.error) return { error: webhook.error };
  return { order: { regulator: found, webhook: webhook.url } };
}

/** The regulator's last check, if it is complete and recent enough to sell on, or null. */
async function healthyCheck(db, regulator, nowMs) {
  const check = await db
    .prepare('SELECT checked_at, status FROM watch_checks WHERE regulator = ? ORDER BY checked_at DESC LIMIT 1')
    .bind(regulator)
    .first();
  if (!check || check.status !== 'ok' || nowMs - Date.parse(check.checked_at) > FRESH_MS) return null;
  return check;
}

const feedNames = (ids) => ids.map((id) => (sourceById(id) || { name: id }).name);

/** A watch as its buyer sees it. Never the webhook itself, the payer or the payment. */
export function watchView(row) {
  return {
    id: row.id,
    regulator: row.regulator,
    feeds: feedNames(JSON.parse(row.feeds)),
    status: row.status,
    settlement: row.settlement,
    starts_at: row.created_at,
    ends_at: row.ends_at,
    alerts_cover_changes_after: row.baseline_at,
    checked_every_hours: CHECK_HOURS,
    missed_days: row.missed_days,
    added_days: row.added_days,
    checks_missed_since: row.down_since,
    push: row.webhook !== null,
    pick_up: `${ISSUER}${WATCH_STATUS_PATH}?id=${row.id}`,
  };
}

function newWatchId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `wch_${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** The network a verified payment is on, and a keyed hash of its authorization, the same however it was spelled. */
async function readPayment(secret, signature) {
  const payment = decodeHeader(signature);
  const network = payment.accepted.network;
  const auth = payment.payload.authorization;
  return { network, ref: await keyedHash(secret, `watch|${network}|${auth.from}|${auth.nonce}`.toLowerCase()) };
}

/**
 * Writes the watch for a verified payment, or finds the one this payment already opened.
 * Runs inside the gate, between verification and settlement.
 */
async function openWatch(env, { order, listing, signature, nowMs, send }) {
  const { network, ref } = await readPayment(env.ALLOWANCE_KEY, signature);
  const find = () => env.DB.prepare('SELECT * FROM watches WHERE payment_ref = ?').bind(ref).first();
  const before = await find();
  if (before) return sameOrder(before, order);

  if (order.webhook && !(await proveWebhook(order.webhook, send))) return { refusal: webhookNotProven() };
  const check = await healthyCheck(env.DB, order.regulator, nowMs);
  if (!check) return { refusal: notOnSale(order.regulator) };

  const row = await insertWatch(env, { ref, order, listing, rail: 'x402', amount: usdToAtomic(WATCH_PRICE, 6), network, payer: null, check, nowMs });
  if (row) return { watch: row, created: true };
  return sameOrder(await find(), order);
}

/** Writes a watch as unconfirmed, before its payment is taken. Null when this payment already opened one. */
function insertWatch(env, { ref, order, listing, rail, amount, network, payer, check, nowMs }) {
  const feeds = enabledSources().filter((s) => s.regulator === order.regulator).map((s) => s.id);
  return env.DB.prepare(
    `INSERT INTO watches
       (id, payment_ref, regulator, feeds, listing, rail, amount, network, payer_hash, settlement, webhook, status, created_at, baseline_at, ends_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unconfirmed', ?, 'active', ?, ?, ?)
     ON CONFLICT (payment_ref) DO NOTHING RETURNING *`
  )
    .bind(
      newWatchId(),
      ref,
      order.regulator,
      JSON.stringify(feeds),
      listing,
      rail,
      amount,
      network,
      payer,
      order.webhook,
      new Date(nowMs).toISOString(),
      check.checked_at,
      new Date(nowMs + WATCH_DAYS * DAY_MS).toISOString()
    )
    .first();
}

function webhookNotProven() {
  return refuse(
    422,
    'webhook_not_proven',
    'Nothing was charged. Bellwether posted {"type":"watch.challenge","challenge":"..."} to the webhook and did not get the challenge back with a 2xx status. Return {"challenge":"..."} and send the order again, or leave the webhook out and pick alerts up by id.'
  );
}

/** The watch a payment already opened, for the same order only. */
function sameOrder(row, order) {
  if (row.regulator !== order.regulator || row.webhook !== order.webhook) {
    return { refusal: refuse(409, 'payment_already_used', 'This payment already opened a different watch. Nothing more was charged. Sign a new payment for a new order.') };
  }
  return { watch: row, created: false };
}

function notOnSale(regulator) {
  return refuse(
    503,
    'not_on_sale',
    `The last check of ${regulator} was not complete, so a watch on it is not on sale until one is. Nothing was charged. Checks run every hour.`,
    { 'Retry-After': '3600' }
  );
}

/** How an x402 payment settled, in the words a watch keeps. */
function settledWith(settlement) {
  if (!settlement) return { how: 'unconfirmed', transaction: null, payer: null };
  return { how: settlement.success === true ? 'settled' : 'pending', transaction: settlement.transaction || null, payer: payerHash(settlement.payer) || null };
}

const pricePaid = (row) =>
  row.rail === 'stripe'
    ? { amount: row.amount, currency: CARD_CURRENCY, decimals: 2 }
    : { amount: row.amount, asset: 'USDC', decimals: 6, network: row.network };

/** Signs the purchase receipt and records how the payment settled. */
async function confirmWatch(env, jwk, row, { how, transaction, payer }, nowMs) {
  const watch = { ...row, settlement: how };
  // Signing was proven before the sale (canSign), so a failure here is not expected. The buyer has paid, so
  // it must not cost them the answer: the watch is theirs with or without its receipt.
  const receipt = await signReceipt(
    jwk,
    'watch.receipt',
    {
      watch_id: row.id,
      regulator: row.regulator,
      feeds: feedNames(JSON.parse(row.feeds)),
      starts_at: row.created_at,
      ends_at: row.ends_at,
      alerts_cover_changes_after: row.baseline_at,
      checked_every_hours: CHECK_HOURS,
      price: pricePaid(row),
      payment: { rail: row.rail, settlement: how, transaction },
    },
    nowMs
  ).catch((err) => {
    console.error(`Bellwether watch receipt was not signed: ${err && err.message ? err.message : String(err)}`);
    return null;
  });
  try {
    await env.DB.batch([
      // A sale once settled stays settled: a later, less certain answer about the same payment changes nothing.
      env.DB.prepare("UPDATE watches SET settlement = ?, tx_hash = ?, payer_hash = ?, receipt = ? WHERE id = ? AND settlement <> 'settled'").bind(
        how,
        transaction,
        payer || row.payer_hash,
        receipt,
        row.id
      ),
      env.DB.prepare(
        `INSERT OR IGNORE INTO watch_events (id, watch_id, kind, created_at, delivery, next_attempt_at)
         VALUES (?, ?, 'started', ?, ?, ?)`
      ).bind(`${row.id}:started`, row.id, new Date(nowMs).toISOString(), row.webhook ? 'due' : 'none', nowMs),
    ]);
  } catch (err) {
    // The buyer has paid and the watch is already running. They get their answer and receipt; only our
    // own record of the settlement is behind, and it says unconfirmed, which is never counted as a sale.
    console.error(`Bellwether watch settlement was not recorded: ${err && err.message ? err.message : String(err)}`);
  }
  return { watch, receipt };
}

function removeWatch(env, id) {
  return env.DB.prepare("DELETE FROM watches WHERE id = ? AND settlement = 'unconfirmed'")
    .bind(id)
    .run()
    .catch((err) => console.error(`Bellwether unpaid watch was not removed: ${err && err.message ? err.message : String(err)}`));
}

const RUNNING = 'The watch is running. Keep its id: it is the only way to pick up alerts and receipts.';
const NOT_CONFIRMED =
  'The payment was sent and the payment service did not confirm it. The watch is running all the same: do not pay again. Keep its id: it is the only way to pick up alerts and receipts.';

/** The answer to an order that was filled. */
function sold(watch, receipt, message, headers) {
  return json(
    {
      watch: watchView(watch),
      receipt,
      public_key: `${ISSUER}${JWKS_PATH}`,
      message,
      terms: `Checked every hour. A day with no complete check adds a day, up to ${MAX_ADDED_DAYS}. No refunds.`,
      notice: NOTICE,
    },
    200,
    headers
  );
}

// ---------------------------------------------------------------- by card

/** What the buyer, and the person who approves the spend, is told the charge is for. */
const cardPurpose = (regulator) => `DAP Bellwether regulator watch${regulator ? `: ${regulator}` : ''}, ${WATCH_DAYS} days. No refunds.`;

/** The price as a card payment, for one WWW-Authenticate header. Every one is different, so each is paid once. */
function cardOffer(card, order, nowMs) {
  const reference = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return issueChallenge(challengeSecret(card.key), {
    realm: new URL(ISSUER).host,
    expiresAt: nowMs + CARD_OFFER_MS,
    request: {
      amount: CARD_AMOUNT,
      currency: CARD_CURRENCY,
      description: cardPurpose(order && order.regulator),
      externalId: `watch_${reference}`,
      methodDetails: { networkId: card.profileId, paymentMethodTypes: ['card', 'link'], livemode: card.livemode },
    },
  });
}

/** Whether a price we gave earlier is still the price of this order. */
function offerStands({ amount, currency, description, methodDetails }, card, order) {
  return (
    amount === CARD_AMOUNT &&
    currency === CARD_CURRENCY &&
    (description === cardPurpose(null) || description === cardPurpose(order.regulator)) &&
    Boolean(methodDetails) &&
    methodDetails.networkId === card.profileId &&
    methodDetails.livemode === card.livemode
  );
}

function cardsUnavailable() {
  return refuse(503, 'cards_unavailable', 'Stripe cannot take a card right now. Nothing was charged. Send the same payment again shortly, or pay with x402.', { 'Retry-After': '60' });
}

/**
 * Sells a watch for a card payment. The same steps as with x402, and Stripe's idempotency key does what the
 * gate's claim does there: the same payment sent again, for any reason, is the same charge and the same watch.
 *
 * @returns {Promise<{ response: Response, how: 'paid'|'unconfirmed'|'repeated'|'refused', payer?: string }>}
 */
async function sellByCard(env, { jwk, card, order, listing, credential, prices, now, send, stripe, wait }) {
  // A refusal carries every way to pay again: the x402 price and a new card price.
  const refused = async (code, detail) => {
    const headers = new Headers((await prices()).headers);
    headers.delete('content-length');
    headers.set('Content-Type', 'application/problem+json');
    headers.set('WWW-Authenticate', cardOffer(card, order, now()));
    return { how: 'refused', response: new Response(JSON.stringify(problem(code, detail)), { status: 402, headers }) };
  };
  const stopped = (response) => ({ how: 'refused', response });

  if (credential.status === 'malformed') return refused('malformed-credential', 'Authorization is not a Payment credential: base64url JSON with a challenge and a payload. Nothing was charged.');
  const challenge = verifyChallenge(challengeSecret(card.key), credential.challenge);
  if (!challenge) return refused('invalid-challenge', 'That challenge was not issued here, or was changed. Nothing was charged. Pay the one in this answer.');
  const token = credential.payload.spt;
  if (!isToken(token)) return refused('malformed-credential', 'payload.spt must be a Stripe shared payment token. Nothing was charged.');

  const ref = await keyedHash(env.ALLOWANCE_KEY, `watch|stripe|${challenge.id}|${token}`);
  const find = () => env.DB.prepare('SELECT * FROM watches WHERE payment_ref = ?').bind(ref).first();
  const guard = d1ReplayGuard(() => env.DB, env.ALLOWANCE_KEY, now);
  const claim = `mpp|${challenge.id}`;
  let created = false;

  /** Checks everything that can be checked without charging, then writes the watch. */
  const open = async () => {
    if (challenge.expiresAt <= now()) return refused('payment-expired', 'That challenge has expired. Nothing was charged. Pay the one in this answer.');
    if (!offerStands(challenge.request, card, order)) return refused('invalid-challenge', 'That challenge was for a different order or price. Nothing was charged. Pay the one in this answer.');
    if (!(await healthyCheck(env.DB, order.regulator, now()))) return stopped(notOnSale(order.regulator));
    if (!(await guard.claim(claim, challenge.expiresAt + 60000))) {
      return (await find()) || refused('invalid-challenge', 'That challenge is in use or has been used. Nothing more was charged. If you sent this payment twice, wait for the first answer before paying again. If not, pay the one in this answer.');
    }
    let row = null;
    try {
      const checked = await checkToken(card, { token, amount: CARD_AMOUNT, currency: CARD_CURRENCY, nowMs: now() }, stripe);
      if (checked.outcome === 'unavailable') return stopped(cardsUnavailable());
      if (checked.outcome === 'refused') return await refused('verification-failed', `${checked.reason} Nothing was charged.`);
      if (order.webhook && !(await proveWebhook(order.webhook, send))) return stopped(webhookNotProven());
      const check = await healthyCheck(env.DB, order.regulator, now());
      if (!check) return stopped(notOnSale(order.regulator));
      const payer = checked.fingerprint ? (await keyedHash(env.ALLOWANCE_KEY, `card|${checked.fingerprint}`)).slice(0, 32) : null;
      row = await insertWatch(env, { ref, order, listing, rail: 'stripe', amount: CARD_AMOUNT, network: card.livemode ? 'stripe' : 'stripe:test', payer, check, nowMs: now() });
      created = row !== null;
      return row || (await find());
    } finally {
      // Until a charge is tried the payment is unspent, so it can be sent again.
      if (row === null) await guard.release(claim);
    }
  };

  const found = (await find()) || (await open());
  if (found.response) return found;
  const row = found;
  const other = sameOrder(row, order).refusal;
  if (other) return stopped(other);
  const receiptHeaders = (reference, timestamp) => ({
    'Payment-Receipt': paymentReceipt({ reference, timestamp, externalId: typeof credential.payload.externalId === 'string' ? credential.payload.externalId.slice(0, 200) : undefined }),
    'Cache-Control': 'private, no-store',
  });
  if (row.settlement === 'settled') return { how: 'repeated', response: sold(row, row.receipt, RUNNING, receiptHeaders(row.tx_hash, row.created_at)) };

  const charge = await chargeToken(
    card,
    {
      token,
      amount: row.amount,
      currency: CARD_CURRENCY,
      description: cardPurpose(row.regulator),
      // Enough of the watch's id to find it, and not enough to read it.
      metadata: { product: 'bellwether_watch', regulator: row.regulator, listing: row.listing, watch: row.id.slice(0, 12), mpp_challenge_id: challenge.id },
      idempotencyKey: `${challenge.id}_${token}`,
    },
    stripe,
    wait
  );
  if (charge.outcome === 'declined' || (charge.outcome === 'refused' && created)) {
    await removeWatch(env, row.id);
    return refused('verification-failed', charge.outcome === 'declined' ? 'The card was declined. Nothing was charged.' : 'Stripe would not take this payment token. Nothing was charged.');
  }
  if (charge.outcome === 'unavailable') {
    if (created) {
      await removeWatch(env, row.id);
      await guard.release(claim);
    }
    return stopped(cardsUnavailable());
  }
  const paid = charge.outcome === 'succeeded';
  const how = paid ? 'settled' : charge.outcome === 'processing' ? 'pending' : 'unconfirmed';
  const { watch, receipt } = await confirmWatch(env, jwk, row, { how, transaction: charge.id || null, payer: null }, now());
  return paid
    ? { how: 'paid', payer: row.payer_hash || '', network: row.network, response: sold(watch, receipt, RUNNING, receiptHeaders(charge.id, new Date(now()).toISOString())) }
    : { how: 'unconfirmed', response: sold(watch, receipt, NOT_CONFIRMED, {}) };
}

/** Handles the addresses a watch is sold at. */
async function sell(request, env, ctx, state, listing, canonical, overrides) {
  const method = request.method.toUpperCase();
  const now = (overrides && overrides.now) || Date.now;
  const send = (overrides && overrides.fetch) || fetch;
  const tool = `watch/${listing}`;
  const day = utcDay(now());
  const signature = request.headers.get('PAYMENT-SIGNATURE');
  const card = cardState(env);
  const credential = card.status === 'on' ? readCredential(request) : { status: 'none' };
  const byCard = credential.status !== 'none';
  let order = null;
  const answered = (response, recorded = response) => {
    if (method === 'GET' || method === 'POST') recordHttpCall(env, ctx, { tool, rail: 'api', response: recorded });
    // Every price names every way to pay it.
    if (response.status !== 402 || card.status !== 'on' || response.headers.has('WWW-Authenticate')) return response;
    const priced = new Response(response.body, response);
    priced.headers.set('WWW-Authenticate', cardOffer(card, order, now()));
    return priced;
  };

  if (method === 'GET' || method === 'POST') {
    if (state.status !== 'on' || !(await canSign(state.jwk))) {
      return answered(refuse(503, 'watch_unavailable', 'A watch cannot be sold right now because its receipts cannot be signed. Nothing was charged.', { 'Retry-After': '300' }));
    }
    // A licence is an agreement about calls, invoiced by use. It says nothing about a watch.
    const others = new Headers(request.headers);
    if (byCard) others.delete('Authorization');
    if (presentedKey({ headers: others }).status !== 'none') {
      return answered(refuse(400, 'licence_not_accepted', 'A watch is bought with a payment, not a licence key. Send the order without the key. Nothing was charged.'));
    }
    if (byCard && signature !== null) {
      return answered(refuse(400, 'two_payments', 'Send one payment, by card or with x402. Nothing was charged.'));
    }
    if (method === 'GET' && (signature !== null || byCard)) {
      return answered(refuse(405, 'method_not_allowed', 'Send the order as POST with a JSON body. Nothing was charged.', { Allow: 'POST' }));
    }
  }
  if (method === 'POST') {
    const text = await readCapped(request, MAX_ORDER_BYTES);
    if (text === null) return answered(refuse(413, 'too_large', `An order is at most ${MAX_ORDER_BYTES} bytes.`));
    // An empty order with no payment only asks the price, as a directory does before it lists an address.
    if (text.trim() !== '' || signature !== null || byCard) {
      const parsed = parseOrder(text);
      if (parsed.error) return answered(refuse(400, 'invalid_request', parsed.error));
      order = parsed.order;
      // A card payment is looked up first: a buyer who already paid is answered whatever the last check says.
      if (!byCard && !(await healthyCheck(env.DB, order.regulator, now()))) return answered(notOnSale(order.regulator));
    }
  }

  const pricing = pricingFor(env, overrides);
  if (pricing.status !== 'on') {
    note(env, ctx, day, `api:${tool}`, 'not_charged');
    return answered(refuse(503, 'payments_unavailable', 'Payments cannot be taken right now. Nothing was charged. Retry later.', { 'Retry-After': '300' }));
  }
  if (!pricedByGate(pricing.gate.routes, canonical)) {
    console.error(`Bellwether watch address ${canonical} is not on the gate's price list`);
    return answered(json({ error: 'not_priced' }, 500));
  }
  if (method === 'POST' && signature !== null && outlivesClaim(signature, now())) {
    note(env, ctx, day, `api:${tool}`, 'challenged');
    return answered(await priceWithError(request, pricing.gate, VALID_BEFORE_ERROR));
  }

  if (byCard && method === 'POST') {
    const { response, how, payer, network } = await sellByCard(env, {
      jwk: state.jwk,
      card,
      order,
      listing,
      credential,
      prices: () => pricing.gate.handle(new Request(request.url, { method: 'POST' }), () => json({ error: 'unreachable' }, 500)),
      now,
      send,
      stripe: (overrides && overrides.stripe) || fetch,
      wait: (overrides && overrides.wait) || ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    });
    // The same payment sent again is the same sale, counted when it was made.
    if (how === 'repeated') return response;
    note(env, ctx, day, `api:${tool}`, how === 'refused' ? (response.status === 402 ? 'challenged' : 'not_charged') : how);
    if (how === 'paid') {
      recordCardSale(env, { tool, payer, network, amount: Number(usdToAtomic(WATCH_PRICE, 6)) });
      return response;
    }
    return answered(response, how === 'unconfirmed' ? new Response(null, { status: 503 }) : response);
  }

  // The gate reads the method, the address and the payment header. The order stays here.
  const headers = new Headers(request.headers);
  headers.delete('content-length');
  headers.delete('content-type');
  let opened = null;
  let gated = null;
  try {
    gated = await pricing.gate.handle(new Request(request.url, { method, headers }), async () => {
      if (order === null) return refuse(400, 'invalid_request', 'Send the order as a JSON body.');
      const result = await openWatch(env, { order, listing, signature, nowMs: now(), send });
      if (result.refusal) return result.refusal;
      opened = result;
      return json({ ok: true });
    });
  } catch (err) {
    // Before the watch was written nothing had been sent to settle, so nothing was charged.
    if (!opened) return answered(unanswerable(err));
    console.error(`Bellwether watch settlement failed: ${err && err.message ? err.message : String(err)}`);
  }

  if (!opened) {
    if (method === 'GET' || method === 'POST') note(env, ctx, day, `api:${tool}`, gated.status === 402 ? 'challenged' : 'not_charged');
    return answered(gated);
  }

  const settlement = gated ? settlementOf(gated) : undefined;
  const paid = Boolean(gated && gated.status < 400 && settled(settlement));
  const unanswered = gated === null || gated.status === 503;
  if (!paid && !unanswered) {
    if (opened.created) await removeWatch(env, opened.watch.id);
    note(env, ctx, day, `api:${tool}`, 'challenged');
    return answered(gated.status < 400 ? unanswerable(new Error('the gate released a watch with no settlement')) : gated);
  }

  const { watch, receipt } = await confirmWatch(env, state.jwk, opened.watch, settledWith(paid ? settlement : null), now());
  note(env, ctx, day, `api:${tool}`, paid ? 'paid' : 'unconfirmed');
  const response = sold(watch, receipt, paid ? RUNNING : NOT_CONFIRMED, paid ? { 'PAYMENT-RESPONSE': gated.headers.get('PAYMENT-RESPONSE') } : {});
  return answered(response, paid ? gated : new Response(null, { status: 503 }));
}

const EVENT_COLUMNS = `e.id AS event_id, e.watch_id, e.kind, e.created_at, e.change_revision, e.detail,
  c.id, c.source_id, c.regulator, c.jurisdiction, c.category, c.title, c.url, c.summary,
  c.published_at, c.first_seen_at, c.last_seen_at, c.revision`;

/**
 * At most MAX_EVENTS rows of a list read one longer than that, never cutting between rows of the same time,
 * so asking again from the last time returned misses nothing.
 */
export function page(rows, timeOf) {
  if (rows.length <= MAX_EVENTS) return { rows, more: false };
  const next = timeOf(rows[MAX_EVENTS]);
  const whole = rows.slice(0, MAX_EVENTS).filter((row) => timeOf(row) !== next);
  return { rows: whole.length > 0 ? whole : rows, more: whole.length > 0 };
}

/** The events of a watch joined to the changes they report, for reading and for sending. */
export function eventsQuery(where) {
  return `SELECT ${EVENT_COLUMNS} FROM watch_events e LEFT JOIN changes c ON c.id = e.change_id ${where}`;
}

/** One event as a buyer reads it. A change is rendered from the store, under its source's limits. */
export function renderEvent(row, watch) {
  const event = { id: row.event_id, type: `watch.${row.kind}`, watch_id: row.watch_id, created_at: row.created_at };
  if (row.kind === 'change') {
    if (!row.id) return { ...event, change: null };
    return { ...event, change: { kind: row.change_revision > 1 ? 'amended' : 'new', revision: row.change_revision, record: record(servable(row)) } };
  }
  if (row.kind === 'started') return { ...event, regulator: watch.regulator, ends_at: watch.ends_at, receipt: watch.receipt };
  if (row.kind === 'ended') return { ...event, summary: watch.summary };
  return { ...event, ...JSON.parse(row.detail) };
}

/** GET /api/watch/status?id=: the watch, its receipts, its alerts and every signed check. Never priced. */
async function status(request, env) {
  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', Allow: 'GET, OPTIONS' },
    });
  }
  if (method !== 'GET') return json({ error: 'method_not_allowed' }, 405, { Allow: 'GET, OPTIONS' });
  const query = new URL(request.url).searchParams;
  for (const key of query.keys()) {
    if (key !== 'id' && key !== 'since') return refuse(400, 'invalid_request', `Unknown parameter "${key}". This address takes: id, since.`);
  }
  const id = query.get('id') || '';
  if (!WATCH_ID.test(id)) return refuse(400, 'invalid_request', 'id is required: wch_ and 32 lower case hexadecimal characters, from the purchase answer.');
  const since = query.get('since');
  if (since !== null && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(since)) {
    return refuse(400, 'invalid_request', 'since must be a UTC time such as 2026-10-01T00:00:00Z.');
  }
  try {
    const watch = await env.DB.prepare('SELECT * FROM watches WHERE id = ?').bind(id).first();
    if (!watch) return refuse(404, 'not_found', 'No watch with that id.');
    const from = since === null ? '' : new Date(since).toISOString();
    const [events, checks] = await Promise.all([
      env.DB.prepare(eventsQuery("WHERE e.watch_id = ? AND e.created_at > ? ORDER BY e.created_at, e.kind = 'ended', e.id LIMIT ?"))
        .bind(id, from, MAX_EVENTS + 1)
        .all(),
      env.DB.prepare(
        'SELECT checked_at, status, receipt FROM watch_checks WHERE regulator = ? AND checked_at > ? AND checked_at <= ? ORDER BY checked_at LIMIT ?'
      )
        .bind(watch.regulator, from > watch.baseline_at ? from : watch.baseline_at, watch.ended_at || '9999', MAX_EVENTS + 1)
        .all(),
    ]);
    const told = page(events.results, (row) => row.created_at);
    const checked = page(checks.results, (row) => row.checked_at);
    const upTo = [told.more && told.rows.at(-1).created_at, checked.more && checked.rows.at(-1).checked_at].filter(Boolean).sort();
    return json({
      watch: watchView(watch),
      receipt: watch.receipt,
      summary: watch.summary,
      events: told.rows.map((row) => renderEvent(row, watch)),
      checks: checked.rows,
      // Set when there is more: ask again with since=<this>. Rows can repeat, each with the same id or time.
      next_since: upTo[0] || null,
      public_key: `${ISSUER}${JWKS_PATH}`,
      notice: NOTICE,
    });
  } catch (err) {
    return unanswerable(err);
  }
}

/**
 * Handles a request under /api/watch. Called only while the watch is on or misconfigured: with it off the
 * address does not exist (index.js).
 *
 * @param {{ facilitator?: object, now?: () => number, fetch?: typeof fetch, stripe?: typeof fetch,
 *           wait?: (ms: number) => Promise<void> }} [overrides]  tests only
 */
export async function handleWatch(request, env, ctx, overrides) {
  const canonical = canonicalPath(new URL(request.url).pathname);
  if (canonical === WATCH_STATUS_PATH) return status(request, env);
  const listing = canonical === null ? null : listingOf(canonical);
  if (listing === null) return refuse(404, 'not_found', 'See https://bellwether.dap.solutions/openapi.json for the endpoints.');
  try {
    return await sell(request, env, ctx, watchState(env), listing, canonical, overrides);
  } catch (err) {
    return unanswerable(err);
  }
}
