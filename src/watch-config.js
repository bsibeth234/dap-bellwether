/**
 * The regulator watch: what is sold, at which addresses, and whether it is on.
 *
 * A watch is one payment of $1.00 for 30 days on one regulator. Everything that states a price, a
 * period or an address for it reads this file, so no two documents can disagree.
 *
 * Paid with x402, and by card as well once Stripe's settings are there (stripe.js).
 *
 * Two switches, both off in a fresh copy:
 *   WATCH_SIGNING_KEY   a secret, the Ed25519 private key (a JWK) every receipt is signed with. Without
 *                       it the watch does not exist: its addresses answer 404 like any unknown path.
 *   WATCH_LISTED        a plain setting. Until it is "true" the watch can be bought by anyone who has the
 *                       address, and no document, manifest or directory listing names it. That is what
 *                       lets each payment rail be proven with real money before the launch.
 */

import { enabledSources } from './sources.js';
import { cardState } from './stripe.js';

/** One payment, in US dollars: settled in USDC, or charged to a card. The same either way. */
export const WATCH_PRICE = '$1.00';
/** Days one payment buys. */
export const WATCH_DAYS = 30;
/**
 * A day with no complete check adds a day. The most days one watch can gain this way, so a feed that
 * never comes back cannot keep a watch open for ever.
 */
export const MAX_ADDED_DAYS = 30;
/**
 * How often each regulator is collected while the watch is on, which is how late an alert can be. A test
 * holds it to the ingest cron in wrangler.toml.
 */
export const CHECK_HOURS = 1;
/** With the watch off nobody is waiting for an alert, so the ingest runs only in every sixth hour, as before. */
export const IDLE_CHECK_HOURS = 6;
/** The cron that runs the watches. Never at minute 0, when the ingest starts. */
export const WATCH_CRON = '3,13,23,33,43,53 * * * *';

/**
 * Where a watch can be found, each with an address of its own, so a sale shows which listing sent it.
 * The same product and price at every address. "direct" is the plain address.
 */
export const LISTINGS = Object.freeze(['bazaar', 'registry', 'stripe', 'llms', 'catalogue', 'search']);

export const WATCH_PATH = '/api/watch';
export const WATCH_STATUS_PATH = '/api/watch/status';
export const JWKS_PATH = '/.well-known/jwks.json';

/** The address of a listing. */
export function watchPath(listing) {
  return listing === 'direct' ? WATCH_PATH : `${WATCH_PATH}/${listing}`;
}

/** Every address a watch is sold at, with its listing. */
export function watchEndpoints() {
  return ['direct', ...LISTINGS].map((listing) => ({ listing, path: watchPath(listing) }));
}

/** Which listing a canonical path belongs to, or null. */
export function listingOf(canonical) {
  const found = watchEndpoints().find((e) => e.path === canonical);
  return found ? found.listing : null;
}

/** The regulators a watch can be bought on: every one collected now. */
export function watchableRegulators() {
  return [...new Set(enabledSources().map((s) => s.regulator))];
}

const KEY_PART = /^[A-Za-z0-9_-]{43}$/;

/**
 * Whether the watch is on, from the settings alone.
 *
 * @returns {{ status: 'off', listed: false } |
 *           { status: 'misconfigured', listed: false, reason: string } |
 *           { status: 'on', listed: boolean, cards: boolean, jwk: { kty: string, crv: string, x: string, d: string } }}
 */
export function watchState(env) {
  const raw = env && typeof env.WATCH_SIGNING_KEY === 'string' ? env.WATCH_SIGNING_KEY.trim() : '';
  if (!raw) return { status: 'off', listed: false };
  let jwk;
  try {
    jwk = JSON.parse(raw);
  } catch {
    jwk = null;
  }
  if (!jwk || jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || !KEY_PART.test(jwk.x || '') || !KEY_PART.test(jwk.d || '')) {
    return { status: 'misconfigured', listed: false, reason: 'WATCH_SIGNING_KEY must be an Ed25519 private key as a JWK (scripts/watch-key.mjs makes one).' };
  }
  return {
    status: 'on',
    listed: String(env.WATCH_LISTED || '').trim().toLowerCase() === 'true',
    cards: cardState(env).status === 'on',
    jwk: { kty: 'OKP', crv: 'Ed25519', x: jwk.x, d: jwk.d },
  };
}

/** One line an agent reads before it buys, under 300 characters. It names a card only while one is taken. */
export function watchDescription(cards) {
  return (
    'Use when your agent must know when a financial regulator publishes or amends something, without polling. ' +
    `Watches one regulator for ${WATCH_DAYS} days, checked hourly, with alerts and signed receipts. ` +
    `${WATCH_PRICE} once, ${cards ? 'in USDC on Base via x402 or by card via Stripe' : 'in USDC on Base via x402'}, no refunds. A refused request is never charged.`
  );
}
