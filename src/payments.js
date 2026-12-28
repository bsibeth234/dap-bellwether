/**
 * The priced MCP endpoint: every data call is paid with x402 or under a licence.
 *
 *   initialize, tools/list, list_coverage    not priced
 *   a data tool, with no payment            a payment required result, with the price
 *   a data tool, with a payment attached    verified, answered, settled, then released
 *   a call that fails                        never charged
 *   any call with a DAP licence key          answered under the licence (licences.js):
 *                                            no x402, counted per licence
 *   a data tool while payments cannot be     503, nothing charged and nothing answered
 *   taken (a wrong setting, pricing.js)
 *
 * Nothing is counted per caller, so no network address is read here. A daily total per tool, with no
 * caller attached, is kept so we know what the service is actually used for, and
 * each answered tools/call adds one Workers Analytics Engine data point
 * (agent-events.js): the tool, the outcome, a hash of the paying wallet and the
 * amount, never the arguments. With the paid tier off (no wallet set, as in a
 * copy run by someone else) no call asks for payment.
 *
 * The server receives the message inspected here, re-serialized, never the
 * raw bytes. A body that does not parse is answered here as a parse error, so
 * no difference between two readers can carry a call past the gate.
 */

import { handleMcpRequest, isAllowedOrigin } from './mcp.js';
import { METERED_TOOLS, pricingFor } from './pricing.js';
import { TOOLS } from './tools.js';
import { countLicensedCall, countLicensedCalls, licenceRefused, licenceUnavailable, readLicence } from './licences.js';
import { recordMcpCall } from './agent-events.js';

/** Largest request body read. MCP messages here are a few hundred bytes. */
export const MAX_BODY_BYTES = 64 * 1024;

const PAYMENT_META = 'x402/payment';
const PAYMENT_RESPONSE_META = 'x402/payment-response';
const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));
const METERED = new Set(METERED_TOOLS.map(fold));

/** Unicode compatibility form, lower case, as the gate folds names. */
function fold(value) {
  return value.normalize('NFKC').trim().toLowerCase();
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The UTC day a timestamp falls on, as YYYY-MM-DD. */
export function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * What a message is, for metering.
 *   other      not a tool call
 *   free       a tool call to a tool that is not priced
 *   metered    a tool call to a metered tool
 *   malformed  something a lenient reader might still run as a tool call
 *
 * @returns {{ kind: 'other'|'free'|'metered'|'malformed', tool: string|null }}
 */
export function classify(message) {
  if (!isObject(message)) return { kind: 'other', tool: null };
  const method = message.method;
  if (typeof method !== 'string' || fold(method) !== 'tools/call') return { kind: 'other', tool: null };
  const params = message.params;
  const name = isObject(params) ? params.name : undefined;
  if (method !== 'tools/call' || typeof name !== 'string') return { kind: 'malformed', tool: null };
  const tool = TOOL_NAMES.has(name) ? name : null;
  return { kind: METERED.has(fold(name)) ? 'metered' : 'free', tool };
}

function hasPayment(message) {
  const meta = isObject(message.params) ? message.params._meta : undefined;
  return isObject(meta) && meta[PAYMENT_META] !== undefined;
}

/**
 * Whether the tables the paid tier writes exist. /health asks, so a tier
 * switched on before the migration shows as degraded: a paid call would be
 * refused, because its claim could not be kept.
 */
export async function paymentStoreReady(db) {
  try {
    await db.prepare('SELECT 1 FROM payment_claims WHERE 0').all();
    return true;
  } catch {
    return false;
  }
}

/** Adds one to a tool's daily total for an outcome. No caller is recorded. */
export async function recordUsage(db, day, tool, outcome) {
  await db
    .prepare(
      'INSERT INTO tool_usage_daily (day, tool, outcome, calls) VALUES (?, ?, ?, 1) ' +
        'ON CONFLICT (day, tool, outcome) DO UPDATE SET calls = calls + 1'
    )
    .bind(day, tool, outcome)
    .run();
}

/**
 * Deletes the per caller counts the old daily allowance kept. Nothing
 * writes one any more, so every row goes at the first scheduled run.
 */
export async function purgeAllowanceCounts(db) {
  const result = await db.prepare('DELETE FROM allowance_counts').run();
  return (result && result.meta && result.meta.changes) || 0;
}

/**
 * One analytics data point for an answered tools/call (agent-events.js). A side record, like usage: it
 * never delays or breaks an answer. An unpriced call the tool refused is recorded as refused, read from a copy
 * of the reply off the answer's path.
 */
function track(env, ctx, tool, meter, response) {
  if (!tool || !env || !env.AGENT_CALLS) return;
  const job = (
    meter === 'unmetered'
      ? failed(response).then((no) => recordMcpCall(env, { tool, meter: no ? 'not_charged' : meter, response }))
      : recordMcpCall(env, { tool, meter, response })
  ).catch(() => undefined);
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job);
}

/** Usage is a side record. It never delays or breaks an answer. */
function noteUsage(env, ctx, day, tool, outcome) {
  if (!tool || !env || !env.DB) return;
  const job = recordUsage(env.DB, day, tool, outcome).catch((err) => {
    console.error(`Bellwether usage count failed: ${err && err.message ? err.message : String(err)}`);
  });
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job);
}

/**
 * Reads a request body without holding more than `max` bytes, then decodes it
 * as UTF-8. `max` is Infinity while the paid tier is off, so nothing that was
 * answered before is refused now.
 */
export async function readCapped(request, max) {
  const declared = request.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > max) return null;
  if (request.body === null) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(bytes);
}

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  Vary: 'Accept',
};

function rpcError(id, code, message, status) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }), {
    status,
    headers: JSON_HEADERS,
  });
}

/** A copy of the request carrying exactly this text. */
function withBody(request, text) {
  const headers = new Headers(request.headers);
  headers.delete('content-length');
  return new Request(request.url, { method: 'POST', headers, body: text });
}

/**
 * The gate's payment required result, plus one line a person can read. The
 * x402 body stays first and untouched, so a paying client parses what it
 * expects; the explanation is for the model, and through it the user.
 */
async function explainPrice(response, pricing) {
  let body;
  try {
    body = await response.clone().json();
  } catch {
    return response;
  }
  const result = body && body.result;
  if (!isObject(result) || !Array.isArray(result.content)) return response;
  result.content.push({
    type: 'text',
    text:
      `Each call to Bellwether's data tools costs ${pricing.price} in USDC on ${pricing.network.label}, from the first call, paid with x402 (DAP Agent Payments). ` +
      'An institution can send a DAP licence key as Authorization: Bearer instead and is billed by invoice. ' +
      'list_coverage is not priced. Use is under the DAP API terms: https://dap.solutions/terms/api/.',
  });
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.set('Vary', 'Accept');
  return new Response(JSON.stringify(body), { status: response.status, headers });
}

/** How a paid attempt ended, read from the reply the gate released. */
async function paidOutcome(response) {
  try {
    const body = await response.clone().json();
    const result = body && body.result;
    if (isObject(result) && isObject(result._meta) && isObject(result._meta[PAYMENT_RESPONSE_META])) {
      const receipt = result._meta[PAYMENT_RESPONSE_META];
      if (receipt.success === true || receipt.errorReason === 'settlement_pending') return 'paid';
    }
    if (isObject(result) && result.isError === true && isObject(result.structuredContent)) {
      if (result.structuredContent.x402Version !== undefined) return 'challenged';
    }
  } catch {
    // Not JSON: an error the gate wrote. Nothing was charged.
  }
  return 'not_charged';
}

/**
 * Handle a request to /mcp.
 *
 * @param {Request} request
 * @param {object} env      Worker bindings and settings
 * @param {object} [ctx]    execution context, for waitUntil
 * @param {{ facilitator?: object, now?: () => number }} [overrides]  tests only
 * @returns {Promise<Response>}
 */
export async function handleMcp(request, env, ctx, overrides) {
  // The browser notice, GET, OPTIONS, other methods and a refused Origin are
  // all answered by the server exactly as before. Only a POST from an allowed
  // origin carries a tool call, so only that is read here.
  if (request.method !== 'POST' || !isAllowedOrigin(request.headers.get('Origin'))) {
    return handleMcpRequest(request, env);
  }

  // A DAP licence key decides the rail before anything else is read. Requests
  // without one cost no lookup at all.
  const licence = await readLicence(request, env);
  if (licence.status === 'invalid') return licenceRefused({ jsonRpc: true });
  if (licence.status === 'unavailable') return licenceUnavailable({ jsonRpc: true });

  const pricing = pricingFor(env, overrides);
  // Off means no wallet is set. A wrong setting is not off: it is priced, and refused below.
  const on = pricing.status !== 'off';
  const now = (overrides && overrides.now) || Date.now;
  const licensed = licence.status === 'valid';
  const text = await readCapped(request, on || licensed ? MAX_BODY_BYTES : Infinity);
  if (text === null) return rpcError(null, -32600, 'Request too large', 413);

  let message;
  try {
    message = JSON.parse(text);
  } catch {
    // Answered here, as the server would answer it. Never passed on: a body
    // this reader refuses might still be one another reader accepts.
    return rpcError(null, -32700, 'Parse error', 400);
  }
  const forward = () => handleMcpRequest(withBody(request, JSON.stringify(message)), env);
  const day = utcDay(now());

  if (licensed) return licensedCall(request, message, env, ctx, day, licence.licence, on);

  if (Array.isArray(message)) {
    const calls = message.map(classify);
    if (on && calls.some((c) => c.kind === 'metered' || c.kind === 'malformed')) {
      return rpcError(
        null,
        -32600,
        `Send each call to ${METERED_TOOLS.join(', ')} as its own request, not in a batch.`,
        400
      );
    }
    for (const c of calls) if (c.kind === 'free' || c.kind === 'metered') noteUsage(env, ctx, day, c.tool, 'unmetered');
    const response = await forward();
    for (const [i, c] of calls.entries()) if ((c.kind === 'free' || c.kind === 'metered') && expectsAnswer(message[i])) track(env, ctx, c.tool, 'unmetered', response);
    return response;
  }

  const call = classify(message);
  if (call.kind === 'other') return forward();
  if (!on || call.kind === 'free') {
    noteUsage(env, ctx, day, call.tool, 'unmetered');
    const response = await forward();
    if (expectsAnswer(message)) track(env, ctx, call.tool, 'unmetered', response);
    return response;
  }

  const canCharge = pricing.status === 'on';
  const gated = () =>
    pricing.gate.handle(withBody(request, JSON.stringify(message)), (rebuilt) => handleMcpRequest(rebuilt, env));

  // A call no strict reader would run is refused by the gate, never answered.
  if (call.kind === 'malformed') {
    return canCharge ? gated() : rpcError(isRpcId(message.id) ? message.id : null, -32600, 'Invalid tools/call request', 400);
  }

  // A tools/call notification gets no answer from the server, so there is nothing to price.
  if (message.id === undefined || message.id === null) return forward();

  // Payments cannot be taken, so a priced call is refused rather than answered unpaid. /health says why.
  if (!canCharge) {
    noteUsage(env, ctx, day, call.tool, 'not_charged');
    const refused = rpcError(message.id, -32603, 'Payments cannot be taken right now, so this tool is not answering. Nothing was charged. Retry later.', 503);
    track(env, ctx, call.tool, 'not_charged', refused);
    return refused;
  }

  if (hasPayment(message)) {
    // A payment that stays valid longer than the claim on it can be held is
    // refused before anything runs, so no claim lapses while its payment could
    // still be presented again.
    if (outlivesClaim(message, now())) {
      noteUsage(env, ctx, day, call.tool, 'challenged');
      const refused = await withError(await gatedWithoutPayment(request, message, pricing, env), VALID_BEFORE_ERROR);
      track(env, ctx, call.tool, 'challenged', refused);
      return refused;
    }
    let response;
    try {
      response = await gated();
    } catch (err) {
      // Only the claim can throw here (claims.js swallows a failed release),
      // and it is taken before verification: nothing ran and nothing was charged.
      console.error(`Bellwether payment claim failed: ${err && err.message ? err.message : String(err)}`);
      const unavailable = rpcError(message.id, -32603, 'Payment service unavailable. Retry shortly.', 503);
      track(env, ctx, call.tool, 'not_charged', unavailable);
      return unavailable;
    }
    const outcome = await paidOutcome(response);
    noteUsage(env, ctx, day, call.tool, outcome);
    track(env, ctx, call.tool, outcome, response);
    return response;
  }

  // No payment attached: the price, on the first call as on every other.
  noteUsage(env, ctx, day, call.tool, 'challenged');
  const challenge = await explainPrice(await gated(), pricing);
  track(env, ctx, call.tool, 'challenged', challenge);
  return challenge;
}

/**
 * A call under a DAP licence. No x402: an answered call to a
 * data tool adds one to the licence's count for the day, which the invoice
 * reads, before the answer is released. A payment attached by mistake is
 * removed unread, so nothing is charged twice and the tool never sees it.
 * While the paid tier is on, batches follow its rule, one data call per
 * request, so every count matches one answer; with it off, a batch is
 * answered like anyone else's.
 */
async function licensedCall(request, message, env, ctx, day, licence, on) {
  const send = (msg) => handleMcpRequest(withBody(request, JSON.stringify(msg)), env);

  if (Array.isArray(message)) {
    const calls = message.map(classify);
    if (on && calls.some((c) => c.kind === 'metered' || c.kind === 'malformed')) {
      return rpcError(null, -32600, `Send each call to ${METERED_TOOLS.join(', ')} as its own request, not in a batch.`, 400);
    }
    // With the tier off a licensee may batch, and each answered data call in
    // the batch is counted before the batch is released. Every answer must
    // match exactly one call, so when a batch holds a data call, each message
    // that expects an answer carries a string or number id no other message
    // in the batch uses.
    if (calls.some((c) => c.kind === 'metered') && !batchIdsDistinct(message)) {
      return rpcError(null, -32600, 'In a batch with a data call, give each call a string or number id of its own.', 400);
    }
    for (const c of calls) if (c.kind === 'free') noteUsage(env, ctx, day, c.tool, 'unmetered');
    const metered = message
      .map((m, i) => ({ id: m && m.id, tool: calls[i].tool, kind: calls[i].kind }))
      .filter((c) => c.kind === 'metered' && c.id !== undefined && c.id !== null);
    const response = await send(message.map(withoutPayment));
    for (const [i, c] of calls.entries()) if (c.kind === 'free' && expectsAnswer(message[i])) track(env, ctx, c.tool, 'unmetered', response);
    if (metered.length === 0) return response;
    let replies = [];
    try {
      const body = await response.clone().json();
      replies = Array.isArray(body) ? body : [];
    } catch {
      replies = [];
    }
    const answered = metered.filter((call) => {
      const reply = replies.find((r) => isObject(r) && r.id === call.id);
      return reply && !reply.error && !(isObject(reply.result) && reply.result.isError === true);
    });
    // One transaction for the whole batch: every answer counted, or none released.
    if (!(await countLicensedCalls(env.LICENCES, day, licence.id, answered.map((c) => c.tool)))) {
      return licenceUnavailable({ jsonRpc: true });
    }
    for (const call of answered) {
      noteUsage(env, ctx, day, call.tool, 'licensed');
      track(env, ctx, call.tool, 'licensed', response);
    }
    for (const call of metered) if (!answered.includes(call)) track(env, ctx, call.tool, 'not_charged', response);
    return response;
  }

  const call = classify(message);
  if (call.kind === 'other') return send(message);
  if (call.kind === 'malformed') return rpcError(isRpcId(message.id) ? message.id : null, -32600, 'Invalid tools/call request', 400);
  if (call.kind === 'free') {
    noteUsage(env, ctx, day, call.tool, 'unmetered');
    const response = await send(message);
    if (expectsAnswer(message)) track(env, ctx, call.tool, 'unmetered', response);
    return response;
  }

  const clean = withoutPayment(message);
  // A notification gets no answer, so it is not counted.
  if (clean.id === undefined || clean.id === null) return send(clean);
  const response = await send(clean);
  if (await failed(response)) {
    noteUsage(env, ctx, day, call.tool, 'not_charged');
    track(env, ctx, call.tool, 'not_charged', response);
    return response;
  }
  // Every licensed answer is counted before it is released, or not released.
  if (!(await countLicensedCall(env.LICENCES, day, licence.id, call.tool))) {
    const unavailable = licenceUnavailable({ jsonRpc: true });
    track(env, ctx, call.tool, 'not_charged', unavailable);
    return unavailable;
  }
  noteUsage(env, ctx, day, call.tool, 'licensed');
  track(env, ctx, call.tool, 'licensed', response);
  return response;
}

function isRpcId(id) {
  return typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));
}

/** Whether a message gets an answer: a notification, with no id or a null one, does not. */
function expectsAnswer(message) {
  return isObject(message) && message.id !== undefined && message.id !== null;
}

/**
 * Whether every message in a batch that expects an answer has a string or
 * number id that no other message in the batch uses. A message with no id,
 * or a null id, is a notification and gets no answer.
 */
function batchIdsDistinct(batch) {
  const seen = new Set();
  for (const m of batch) {
    const id = isObject(m) ? m.id : undefined;
    if (id === undefined || id === null) continue;
    if (!isRpcId(id)) return false;
    const key = `${typeof id}:${id}`;
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

/** The message with any x402 payment removed from params._meta. */
function withoutPayment(message) {
  if (!isObject(message) || !hasPayment(message)) return message;
  const meta = { ...message.params._meta };
  delete meta[PAYMENT_META];
  const { _meta: _dropped, ...params } = message.params;
  return { ...message, params: Object.keys(meta).length ? { ...params, _meta: meta } : params };
}

/**
 * The longest a payment authorization may stay valid. The gate offers 60
 * seconds; an hour leaves room for clock skew and slow clients, and sits well
 * inside the day a claim can be held.
 */
export const MAX_PAYMENT_VALIDITY_SECONDS = 60 * 60;
const VALID_BEFORE_ERROR = 'invalid_exact_evm_payload_authorization_valid_before';

/** Whether a payment's validBefore reaches past what a claim can cover. */
function outlivesClaim(message, nowMs) {
  const payment = message.params._meta[PAYMENT_META];
  const validBefore =
    isObject(payment) && isObject(payment.payload) && isObject(payment.payload.authorization)
      ? payment.payload.authorization.validBefore
      : undefined;
  if (typeof validBefore !== 'string' || !/^\d{1,20}$/.test(validBefore)) return false; // the gate refuses it
  return Number(validBefore) > Math.floor(nowMs / 1000) + MAX_PAYMENT_VALIDITY_SECONDS;
}

/** The gate's price for this call, as if no payment had been sent. */
function gatedWithoutPayment(request, message, pricing, env) {
  const meta = { ...message.params._meta };
  delete meta[PAYMENT_META];
  const { _meta: _dropped, ...params } = message.params;
  const bare = { ...message, params: Object.keys(meta).length ? { ...params, _meta: meta } : params };
  return pricing.gate.handle(withBody(request, JSON.stringify(bare)), (rebuilt) => handleMcpRequest(rebuilt, env));
}

/** A payment required result with the reason a payment was refused. */
async function withError(response, code) {
  let body;
  try {
    body = await response.clone().json();
  } catch {
    return response;
  }
  const result = body && body.result;
  if (!isObject(result) || !isObject(result.structuredContent)) return response;
  result.structuredContent.error = code;
  if (Array.isArray(result.content) && result.content[0] && result.content[0].type === 'text') {
    result.content[0].text = JSON.stringify(result.structuredContent);
  }
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  return new Response(JSON.stringify(body), { status: response.status, headers });
}

/** Whether the server's answer is an error: a JSON-RPC error or a tool result marked isError. */
async function failed(response) {
  try {
    const body = await response.clone().json();
    return Boolean(body && (body.error || (isObject(body.result) && body.result.isError === true)));
  } catch {
    return true;
  }
}
