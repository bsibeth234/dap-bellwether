/**
 * The regulator watch, bought and read over HTTPS.
 *
 *   POST /api/watch             buys one: {"regulator":"SEC","webhook":"https://..."}, $1.00 with x402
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
 */

import { canonicalPath } from './x402/path.ts';
import { decodeHeader } from './x402/codec.ts';
import { usdToAtomic } from './x402/price.ts';
import { json, note, outlivesClaim, priceWithError, pricedByGate, record, unanswerable, NOTICE, VALID_BEFORE_ERROR } from './api.js';
import { keyedHash } from './claims.js';
import { payerHash, recordHttpCall, settled, settlementOf } from './agent-events.js';
import { presentedKey } from './licences.js';
import { readCapped, utcDay } from './payments.js';
import { pricingFor } from './pricing.js';
import { canSign, signReceipt, ISSUER } from './receipts.js';
import { enabledSources, servable, sourceById } from './sources.js';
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

  if (order.webhook && !(await proveWebhook(order.webhook, send))) {
    return {
      refusal: refuse(
        422,
        'webhook_not_proven',
        'Nothing was charged. Bellwether posted {"type":"watch.challenge","challenge":"..."} to the webhook and did not get the challenge back with a 2xx status. Return {"challenge":"..."} and send the order again, or leave the webhook out and pick alerts up by id.'
      ),
    };
  }
  const check = await healthyCheck(env.DB, order.regulator, nowMs);
  if (!check) return { refusal: notOnSale(order.regulator) };

  const createdAt = new Date(nowMs).toISOString();
  const feeds = enabledSources().filter((s) => s.regulator === order.regulator).map((s) => s.id);
  const row = await env.DB.prepare(
    `INSERT INTO watches
       (id, payment_ref, regulator, feeds, listing, rail, amount, network, settlement, webhook, status, created_at, baseline_at, ends_at)
     VALUES (?, ?, ?, ?, ?, 'x402', ?, ?, 'unconfirmed', ?, 'active', ?, ?, ?)
     ON CONFLICT (payment_ref) DO NOTHING RETURNING *`
  )
    .bind(
      newWatchId(),
      ref,
      order.regulator,
      JSON.stringify(feeds),
      listing,
      usdToAtomic(WATCH_PRICE, 6),
      network,
      order.webhook,
      createdAt,
      check.checked_at,
      new Date(nowMs + WATCH_DAYS * DAY_MS).toISOString()
    )
    .first();
  if (row) return { watch: row, created: true };
  return sameOrder(await find(), order);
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

/** Signs the purchase receipt and records how the payment settled. */
async function confirmWatch(env, jwk, row, settlement, nowMs) {
  const how = settlement ? (settlement.success === true ? 'settled' : 'pending') : 'unconfirmed';
  const transaction = settlement ? settlement.transaction || null : null;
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
      price: { amount: row.amount, asset: 'USDC', decimals: 6, network: row.network },
      payment: { rail: row.rail, settlement: how, transaction },
    },
    nowMs
  ).catch((err) => {
    console.error(`Bellwether watch receipt was not signed: ${err && err.message ? err.message : String(err)}`);
    return null;
  });
  try {
    await env.DB.batch([
      env.DB.prepare('UPDATE watches SET settlement = ?, tx_hash = ?, payer_hash = ?, receipt = ? WHERE id = ?').bind(
        how,
        transaction,
        settlement ? payerHash(settlement.payer) || null : null,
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

/** Handles the addresses a watch is sold at. */
async function sell(request, env, ctx, state, listing, canonical, overrides) {
  const method = request.method.toUpperCase();
  const now = (overrides && overrides.now) || Date.now;
  const send = (overrides && overrides.fetch) || fetch;
  const tool = `watch/${listing}`;
  const day = utcDay(now());
  const answered = (response, recorded = response) => {
    if (method === 'GET' || method === 'POST') recordHttpCall(env, ctx, { tool, rail: 'api', response: recorded });
    return response;
  };

  const signature = request.headers.get('PAYMENT-SIGNATURE');
  let order = null;
  if (method === 'GET' || method === 'POST') {
    if (state.status !== 'on' || !(await canSign(state.jwk))) {
      return answered(refuse(503, 'watch_unavailable', 'A watch cannot be sold right now because its receipts cannot be signed. Nothing was charged.', { 'Retry-After': '300' }));
    }
    // A licence is an agreement about calls, invoiced by use. It says nothing about a watch.
    if (presentedKey(request).status !== 'none') {
      return answered(refuse(400, 'licence_not_accepted', 'A watch is bought with a payment, not a licence key. Send the order without the key. Nothing was charged.'));
    }
    if (method === 'GET' && signature !== null) {
      return answered(refuse(405, 'method_not_allowed', 'Send the order as POST with a JSON body. Nothing was charged.', { Allow: 'POST' }));
    }
  }
  if (method === 'POST') {
    const text = await readCapped(request, MAX_ORDER_BYTES);
    if (text === null) return answered(refuse(413, 'too_large', `An order is at most ${MAX_ORDER_BYTES} bytes.`));
    // An empty order with no payment only asks the price, as a directory does before it lists an address.
    if (text.trim() !== '' || signature !== null) {
      const parsed = parseOrder(text);
      if (parsed.error) return answered(refuse(400, 'invalid_request', parsed.error));
      order = parsed.order;
      if (!(await healthyCheck(env.DB, order.regulator, now()))) return answered(notOnSale(order.regulator));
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

  const { watch, receipt } = await confirmWatch(env, state.jwk, opened.watch, paid ? settlement : null, now());
  note(env, ctx, day, `api:${tool}`, paid ? 'paid' : 'unconfirmed');
  const response = json(
    {
      watch: watchView(watch),
      receipt,
      public_key: `${ISSUER}${JWKS_PATH}`,
      message: paid
        ? 'The watch is running. Keep its id: it is the only way to pick up alerts and receipts.'
        : 'The payment was sent and the payment service did not confirm it. The watch is running all the same: do not pay again. Keep its id: it is the only way to pick up alerts and receipts.',
      terms: `Checked every hour. A day with no complete check adds a day, up to ${MAX_ADDED_DAYS}. No refunds.`,
      notice: NOTICE,
    },
    200,
    paid ? { 'PAYMENT-RESPONSE': gated.headers.get('PAYMENT-RESPONSE') } : {}
  );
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
 * @param {{ facilitator?: object, now?: () => number, fetch?: typeof fetch }} [overrides]  tests only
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
