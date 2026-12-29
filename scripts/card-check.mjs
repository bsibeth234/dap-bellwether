#!/usr/bin/env node
/**
 * Asks Stripe whether a key can sell a watch by card, before the key goes anywhere near the live service.
 *
 *   STRIPE_SECRET_KEY=... node scripts/card-check.mjs [live|test]
 *
 * It takes no money and leaves nothing behind. Prints the Stripe profile id on standard output and nothing
 * else there; what a person should read goes to standard error. The key is never shown. Exit 1 when a card
 * could not be charged with this key, saying why. scripts/cards-on.sh and scripts/cards-try.sh run it.
 */
import { STRIPE_VERSION, cardState } from '../src/stripe.js';

const mode = process.argv[2] || 'live';
const key = (process.env.STRIPE_SECRET_KEY || '').trim();
const say = (line) => console.error(line);
const stop = (line) => {
  say(line);
  process.exit(1);
};

async function ask(path, { form, version = STRIPE_VERSION } = {}) {
  const response = await fetch(`https://api.stripe.com${path}`, {
    method: form ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': version, ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
    ...(form ? { body: new URLSearchParams(form).toString() } : {}),
    signal: AbortSignal.timeout(20000),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}
const why = ({ status, body }) => `${status}${body.error && body.error.message ? `: ${body.error.message.replace(/(?:sk|rk)_[A-Za-z0-9_*]+/g, 'the key')}` : ''}`;

if (!new RegExp(`^(sk|rk)_${mode}_`).test(key)) stop(`That is not a ${mode} key. It should start with rk_${mode}_ or sk_${mode}_.`);

// The business profile every price names. https://docs.stripe.com/payments/machine/mpp, "Before you begin".
const profile = await ask('/v2/network/business_profiles/me', { version: '2026-07-29.preview' });
if (profile.status === 401) stop('Stripe does not accept that key.');
if (profile.status !== 200 || typeof profile.body.id !== 'string') stop(`No Stripe profile could be read (${why(profile)}). Make one at https://dashboard.stripe.com/profiles, and let the key read it.`);
const state = cardState({ STRIPE_SECRET_KEY: key, STRIPE_PROFILE_ID: profile.body.id, STRIPE_TEST_MODE: mode === 'test' ? 'true' : '' });
if (state.status !== 'on') stop(`These settings would not work: ${state.reason}`);

const account = await ask('/v1/account');
if (account.status === 200) {
  const { business_profile: business, settings, country, charges_enabled: charges, payouts_enabled: payouts } = account.body;
  say(`Account:  ${(business && business.name) || (settings && settings.dashboard && settings.dashboard.display_name) || 'no name'} (${country || 'no country'})`);
  say(`Charges:  ${charges ? 'on' : 'OFF'}`);
  say(`Payouts:  ${payouts ? 'on' : 'OFF'}`);
  if (!charges) stop('Stripe is not letting this account take payments yet. Its dashboard says what it needs.');
} else {
  say('Account:  this key may not read it, which is fine. Check in the dashboard that it is the right one.');
}
say(`Profile:  ${profile.body.id}`);

// A token that cannot exist: not found is the right answer, and not allowed is the wrong one.
const token = await ask('/v1/shared_payment/granted_tokens/spt_bellwethercheck');
if (token.status === 401 || token.status === 403) stop(`This key may not read shared payment tokens (${why(token)}).`);
// One cent is below Stripe's minimum, so this is refused as too small, unless the key may not charge at all.
const charge = await ask('/v1/payment_intents', { form: { amount: '1', currency: 'usd' } });
if (charge.status === 401 || charge.status === 403) stop(`This key may not create payments (${why(charge)}).`);
if (charge.status === 200 && charge.body.id) await ask(`/v1/payment_intents/${charge.body.id}/cancel`, { form: { cancellation_reason: 'abandoned' } });

say('This key can sell a watch by card.');
console.log(profile.body.id);
