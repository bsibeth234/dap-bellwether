/**
 * Stripe, for card payments by agents: the settings, and the two calls a card sale makes.
 *
 * An agent's wallet (Stripe's Link, for one) grants a shared payment token: leave to charge one customer's
 * card once, up to an amount, for this business alone. The token is all that reaches us. The card stays with
 * Stripe, and no card number passes through this Worker.
 *
 *   GET  /v1/shared_payment/granted_tokens/{spt}   is it live, and is it enough? Checked before anything is written
 *   POST /v1/payment_intents                       the charge, with an idempotency key, so asking again
 *                                                  never charges again
 *
 * https://docs.stripe.com/payments/machine/mpp
 * https://docs.stripe.com/agentic-commerce/concepts/shared-payment-tokens
 *
 * Settings, all three unset in a fresh copy, which leaves cards off:
 *   STRIPE_SECRET_KEY    a secret. A restricted key is enough and better
 *   STRIPE_PROFILE_ID    the business's Stripe profile, which every price names
 *   STRIPE_TEST_MODE     "true" lets a test key run. Never set it in production: a test card pays nothing,
 *                        so anyone could take a watch for nothing
 */

const API = 'https://api.stripe.com/v1';
/** The version Stripe documents shared payment tokens under. */
export const STRIPE_VERSION = '2026-09-30.preview';
const KEY = /^(?:sk|rk)_(live|test)_[A-Za-z0-9_]{10,250}$/;
const PROFILE = /^profile_(test_)?[A-Za-z0-9]{6,100}$/;
const TOKEN = /^spt_[A-Za-z0-9_]{4,180}$/;
const TIMEOUT_MS = 15000;
/** Waits before the second and third try of a charge that got no clear answer. */
const RETRY_WAITS = [500, 1500];

/**
 * Whether cards are on, from the settings alone.
 *
 * @returns {{ status: 'off' } | { status: 'misconfigured', reason: string } |
 *           { status: 'on', key: string, profileId: string, livemode: boolean }}
 */
export function cardState(env) {
  const read = (name) => (env && typeof env[name] === 'string' ? env[name].trim() : '');
  const key = read('STRIPE_SECRET_KEY');
  const profileId = read('STRIPE_PROFILE_ID');
  if (!key && !profileId) return { status: 'off' };
  const wrong = (reason) => ({ status: 'misconfigured', reason });
  if (!key) return wrong('STRIPE_SECRET_KEY is not set.');
  if (!profileId) return wrong('STRIPE_PROFILE_ID is not set.');
  const mode = KEY.exec(key);
  if (!mode) return wrong('STRIPE_SECRET_KEY must be a Stripe secret or restricted key.');
  const profile = PROFILE.exec(profileId);
  if (!profile) return wrong('STRIPE_PROFILE_ID must be a Stripe profile id.');
  const livemode = mode[1] === 'live';
  if (livemode === Boolean(profile[1])) return wrong('STRIPE_SECRET_KEY and STRIPE_PROFILE_ID are not from the same mode.');
  if (!livemode && read('STRIPE_TEST_MODE').toLowerCase() !== 'true') return wrong('STRIPE_SECRET_KEY is a test key, which charges nothing.');
  return { status: 'on', key, profileId, livemode };
}

/** Whether a value can be a shared payment token. It becomes part of an address, so nothing else is let in. */
export const isToken = (value) => typeof value === 'string' && TOKEN.test(value);

/** One call to Stripe: its status and body, or status 0 when no answer came. */
async function call(card, send, path, { form, idempotencyKey } = {}) {
  try {
    const response = await send(`${API}${path}`, {
      method: form ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${card.key}`,
        'Stripe-Version': STRIPE_VERSION,
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      ...(form ? { body: new URLSearchParams(form).toString() } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return { status: response.status, body: await response.json() };
  } catch {
    return { status: 0, body: null };
  }
}

/** Our own key was refused: nothing to do with the buyer, and somebody here has to know. */
function keyRefused(status, body) {
  if (status !== 401 && status !== 403) return false;
  const error = (body && body.error) || {};
  console.error(`Stripe refused Bellwether's key (${status} ${error.code || error.type || 'no code'}), so no card can be charged`);
  return true;
}

/**
 * Whether a token can pay an amount, before anything is written or sent for it. Refused only on what Stripe
 * says outright: the charge is what decides.
 *
 * @returns {Promise<{ outcome: 'good', fingerprint: string|null } | { outcome: 'refused', reason: string } |
 *                   { outcome: 'unavailable' }>}
 */
export async function checkToken(card, { token, amount, currency, nowMs }, send) {
  const { status, body } = await call(card, send, `/shared_payment/granted_tokens/${token}`);
  if (keyRefused(status, body) || status === 0 || status === 429 || status >= 500) return { outcome: 'unavailable' };
  if (status !== 200 || !body) return { outcome: 'refused', reason: 'Stripe does not know this payment token.' };
  const limits = body.usage_limits || {};
  if (body.deactivated_at) return { outcome: 'refused', reason: 'This payment token has been used, has expired or was withdrawn.' };
  if (typeof body.livemode === 'boolean' && body.livemode !== card.livemode) return { outcome: 'refused', reason: 'This payment token is from the wrong mode, test or live.' };
  if (typeof limits.expires_at === 'number' && limits.expires_at * 1000 <= nowMs) return { outcome: 'refused', reason: 'This payment token has expired.' };
  if (typeof limits.currency === 'string' && limits.currency.toLowerCase() !== currency) return { outcome: 'refused', reason: `This payment token is not for ${currency.toUpperCase()}.` };
  if (typeof limits.max_amount === 'number' && limits.max_amount < Number(amount)) return { outcome: 'refused', reason: 'This payment token does not cover the price.' };
  const details = body.payment_method_details || {};
  const fingerprint = details.card && typeof details.card.fingerprint === 'string' ? details.card.fingerprint : null;
  return { outcome: 'good', fingerprint };
}

/**
 * Charges a token once. Tried again only with the same idempotency key, so however many times it is asked,
 * the card is charged at most once.
 *
 *   succeeded     the money moved. id is the payment
 *   processing    accepted, and not final yet
 *   declined      the card was refused. Nothing was charged
 *   refused       Stripe would not take the request. Nothing was charged by it
 *   unavailable   nothing was tried
 *   unknown       no clear answer: it may have been charged
 */
export async function chargeToken(card, { token, amount, currency, description, metadata, idempotencyKey }, send, wait) {
  const form = {
    amount: String(amount),
    currency,
    confirm: 'true',
    'payment_method_data[shared_payment_granted_token]': token,
    // Nobody is there to follow a redirect.
    'automatic_payment_methods[enabled]': 'true',
    'automatic_payment_methods[allow_redirects]': 'never',
    description,
    ...Object.fromEntries(Object.entries(metadata).map(([k, v]) => [`metadata[${k}]`, v])),
  };
  let mayHaveRun = false;
  for (let tries = 0; ; tries += 1) {
    const { status, body } = await call(card, send, '/payment_intents', { form, idempotencyKey });
    if (status === 200 && body && typeof body.id === 'string') return finished(card, body, send);
    const error = (body && body.error) || {};
    if (status === 402) return { outcome: 'declined' };
    // Something else was sent under this key before, so an earlier try decided this payment, not this one.
    if (error.type === 'idempotency_error' && status !== 409) return { outcome: 'unknown' };
    if (status === 401 || status === 403) {
      keyRefused(status, body);
      return { outcome: mayHaveRun ? 'unknown' : 'unavailable' };
    }
    const again = status === 0 || status === 200 || status === 409 || status === 429 || status >= 500;
    if (!again) {
      console.error(`Stripe refused a card charge (${status} ${error.code || error.type || 'no code'})`);
      return { outcome: 'refused' };
    }
    // A rate limit stops a request before it runs. Every other silence may hide a charge.
    if (status !== 429) mayHaveRun = true;
    if (tries >= RETRY_WAITS.length) return { outcome: mayHaveRun ? 'unknown' : 'unavailable' };
    await wait(RETRY_WAITS[tries]);
  }
}

async function finished(card, intent, send) {
  if (intent.status === 'succeeded') return { outcome: 'succeeded', id: intent.id };
  if (intent.status === 'processing') return { outcome: 'processing', id: intent.id };
  // It wants something from a person who is not there. Cancelled, so it can never go through later.
  if (/^pi_[A-Za-z0-9_]+$/.test(intent.id)) {
    await call(card, send, `/payment_intents/${intent.id}/cancel`, { form: { cancellation_reason: 'abandoned' }, idempotencyKey: `cancel_${intent.id}` });
  }
  return { outcome: 'declined' };
}
