/**
 * The Machine Payments Protocol, as far as one card payment needs it: the "Payment" HTTP authentication
 * scheme (draft-httpauth-payment-01) with Stripe's charge method (draft-stripe-charge-00).
 *
 *   402  WWW-Authenticate: Payment id=..., method="stripe", intent="charge", request=..., expires=...
 *        Authorization: Payment <base64url of {"challenge":{...},"payload":{"spt":"spt_..."}}>
 *   200  Payment-Receipt: <base64url of {"method":"stripe","reference":"pi_...","status":"success",...}>
 *
 * Nothing is stored when a price is given. The id of a challenge is an HMAC over everything the challenge
 * says, so what comes back can be proven to be ours, unaltered, without looking anything up. Written against
 * the published specification and Stripe's documentation. No payment library is bundled.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

export const METHOD = 'stripe';
export const INTENT = 'charge';
const PROBLEMS = 'https://paymentauth.org/problems/';
/** A credential is a few hundred bytes. Longer than this and it is not read. */
const MAX_CREDENTIAL = 8192;

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** JSON with its keys in order (RFC 8785, for the strings, booleans, lists and objects used here). */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}

const encode = (value) => Buffer.from(canonicalJson(value), 'utf8').toString('base64url');

/** The object a base64url value holds, or null. */
function decode(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const value = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/** The key challenges are bound with, derived from the Stripe key the way Stripe's own guide derives it. */
export const challengeSecret = (stripeKey) => createHmac('sha256', stripeKey).update('mpp-challenge-signing').digest('base64');

/** The id that binds a challenge to its terms: the specification's slots, in its order. */
function challengeId(secret, { realm, method, intent, request, expires, digest = '', opaque = '' }) {
  return createHmac('sha256', secret).update([realm, method, intent, request, expires, digest, opaque].join('|')).digest('base64url');
}

/**
 * A price, as a WWW-Authenticate value.
 *
 * @param {string} secret                                          binds the id
 * @param {{ realm: string, request: object, expiresAt: number }} terms
 */
export function issueChallenge(secret, { realm, request, expiresAt }) {
  const challenge = { realm, method: METHOD, intent: INTENT, request: encode(request), expires: new Date(expiresAt).toISOString() };
  const id = challengeId(secret, challenge);
  return `Payment id="${id}", realm="${realm}", method="${METHOD}", intent="${INTENT}", request="${challenge.request}", expires="${challenge.expires}"`;
}

/**
 * The payment a request carries in Authorization, if it uses this scheme. Any other Authorization is not ours.
 *
 * @returns {{ status: 'none' } | { status: 'malformed' } |
 *           { status: 'credential', challenge: object, payload: object }}
 */
export function readCredential(request) {
  const header = request.headers.get('Authorization');
  if (header === null || !/^\s*Payment(\s|$)/i.test(header)) return { status: 'none' };
  const sent = /^\s*Payment +([A-Za-z0-9_-]+)={0,2}\s*$/i.exec(header);
  const value = sent && sent[1].length <= MAX_CREDENTIAL ? decode(sent[1]) : null;
  if (!value || !isObject(value.challenge) || !isObject(value.payload)) return { status: 'malformed' };
  return { status: 'credential', challenge: value.challenge, payload: value.payload };
}

/**
 * Whether a challenge that came back is one we issued, exactly as we issued it. A field we never send
 * (digest, opaque, header) makes it not ours.
 *
 * @returns {{ id: string, request: object, expiresAt: number } | null}
 */
export function verifyChallenge(secret, challenge) {
  for (const key of ['id', 'realm', 'method', 'intent', 'request', 'expires']) {
    if (typeof challenge[key] !== 'string' || challenge[key] === '') return null;
  }
  for (const key of ['digest', 'opaque', 'header']) {
    if (challenge[key] !== undefined && challenge[key] !== null && challenge[key] !== '') return null;
  }
  const expected = Buffer.from(challengeId(secret, challenge));
  const given = Buffer.from(challenge.id);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const request = decode(challenge.request);
  const expiresAt = Date.parse(challenge.expires);
  return request && Number.isFinite(expiresAt) ? { id: challenge.id, request, expiresAt } : null;
}

/** The Payment-Receipt value of a payment that went through. Never sent with an error. */
export function paymentReceipt({ reference, timestamp, externalId }) {
  return encode({ method: METHOD, reference, status: 'success', timestamp, ...(externalId ? { externalId } : {}) });
}

const TITLES = {
  'malformed-credential': 'Malformed Credential',
  'invalid-challenge': 'Invalid Challenge',
  'payment-expired': 'Payment Expired',
  'verification-failed': 'Verification Failed',
};

/** The body of a 402 that says why a payment was refused (RFC 9457), and in the words our other errors use. */
export function problem(code, detail) {
  return { type: `${PROBLEMS}${code}`, title: TITLES[code], status: 402, detail, error: code.replace(/-/g, '_'), message: detail };
}
