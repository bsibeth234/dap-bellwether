/**
 * A stand in for Stripe, as far as a card sale reaches it. It keeps the rules Stripe documents that decide
 * whether a buyer is charged once, twice or not at all:
 *
 *   a shared payment token pays once, up to its limits, for the business it was granted to
 *   an idempotency key returns the first answer again, errors included, and refuses other parameters
 *   a request that fails its checks or meets a rate limit is not remembered under its key
 *
 * faults: what the next charges meet, first to last.
 *   lost        it ran, and the answer never arrived
 *   unsent      it never arrived
 *   broken      a 500, remembered under the key
 *   busy        a 429
 *   conflict    a 409
 *   forbidden   our key may not do this
 */
export function stripeStandIn({ key, tokens = {}, faults = [], Reply = Response }) {
  const granted = new Map(Object.entries(tokens));
  const remembered = new Map();
  const seen = { charged: [], cancelled: [], requests: [] };
  const say = (status, body) => new Reply(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const wrong = (status, type, code) => say(status, { error: { type, code } });

  const charge = (form) => {
    const token = granted.get(form.get('payment_method_data[shared_payment_granted_token]'));
    const amount = Number(form.get('amount'));
    if (!token || token.used || !(amount >= 50) || amount > token.max || form.get('currency') !== token.currency || form.get('confirm') !== 'true') {
      return { keep: false, status: 400, body: { error: { type: 'invalid_request_error', code: 'shared_payment_token_invalid' } } };
    }
    const id = `pi_${remembered.size + 1}ABCdef`;
    if (token.card === 'declined') return { keep: true, status: 402, body: { error: { type: 'card_error', code: 'card_declined', decline_code: 'stolen_card' } } };
    if (token.card === 'asks') return { keep: true, status: 200, body: { id, object: 'payment_intent', status: 'requires_action' } };
    token.used = true;
    if (token.card === 'slow') return { keep: true, status: 200, body: { id, object: 'payment_intent', status: 'processing' } };
    seen.charged.push({ id, amount, currency: form.get('currency'), form: Object.fromEntries(form) });
    return { keep: true, status: 200, body: { id, object: 'payment_intent', status: 'succeeded' } };
  };

  const send = async (url, init = {}) => {
    const { pathname, origin } = new URL(url);
    const headers = new Headers(init.headers);
    seen.requests.push({ method: init.method || 'GET', path: pathname, idempotencyKey: headers.get('Idempotency-Key') });
    if (origin !== 'https://api.stripe.com') throw new Error(`not Stripe: ${origin}`);
    if (headers.get('Authorization') !== `Bearer ${key}`) return wrong(401, 'invalid_request_error');
    if (!/preview$/.test(headers.get('Stripe-Version') || '')) return wrong(400, 'invalid_request_error', 'preview_only');

    const read = /^\/v1\/shared_payment\/granted_tokens\/([A-Za-z0-9_]+)$/.exec(pathname);
    if (read) {
      if (seen.locked) return wrong(403, 'invalid_request_error', 'more_permissions_required');
      const token = granted.get(read[1]);
      if (!token) return wrong(404, 'invalid_request_error', 'resource_missing');
      return say(200, {
        id: read[1],
        object: 'shared_payment.granted_token',
        livemode: token.livemode ?? true,
        deactivated_at: token.used ? 1 : null,
        usage_limits: { currency: token.currency, max_amount: token.max, expires_at: token.expires },
        payment_method_details: { type: 'card', card: { brand: 'visa', last4: '4242', fingerprint: token.fingerprint } },
      });
    }
    const cancel = /^\/v1\/payment_intents\/(pi_\w+)\/cancel$/.exec(pathname);
    if (cancel) {
      seen.cancelled.push(cancel[1]);
      return say(200, { id: cancel[1], status: 'canceled' });
    }
    if (pathname !== '/v1/payment_intents' || init.method !== 'POST') return wrong(404, 'invalid_request_error');

    const fault = faults.shift();
    if (fault === 'unsent') throw new Error('timed out');
    if (fault === 'busy') return wrong(429, 'rate_limit_error');
    if (fault === 'conflict') return wrong(409, 'idempotency_error', 'idempotency_key_in_use');
    if (fault === 'forbidden') return wrong(403, 'invalid_request_error', 'more_permissions_required');
    const idempotencyKey = headers.get('Idempotency-Key');
    if (!idempotencyKey || idempotencyKey.length > 255) return wrong(400, 'invalid_request_error', 'no_idempotency_key');
    const before = remembered.get(idempotencyKey);
    if (before && before.sent !== init.body) return wrong(400, 'idempotency_error');
    const result = before || (fault === 'broken' ? { keep: true, status: 500, body: { error: { type: 'api_error' } } } : charge(new URLSearchParams(init.body)));
    if (result.keep) remembered.set(idempotencyKey, { ...result, sent: init.body });
    if (fault === 'lost') throw new Error('timed out');
    return say(result.status, result.body);
  };
  return { send, seen, granted };
}

/** A token as a wallet grants it for one dollar, good for an hour from a given time. */
export function grant(nowMs, extra = {}) {
  return { currency: 'usd', max: 100, expires: Math.floor(nowMs / 1000) + 3600, fingerprint: 'FiNgErPrInT0001', ...extra };
}
