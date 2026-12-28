/**
 * Signed receipts for the regulator watch.
 *
 * Every receipt is a JWT signed with Ed25519 (JWS compact form, alg EdDSA), so any standard library can
 * check it against the public key at /.well-known/jwks.json, with nothing from us. Receipts cover the
 * purchase, every check of a regulator, every alert sent, and the end of the watch.
 *
 * The private key is the secret WATCH_SIGNING_KEY. A receipt verifies only while its public key is
 * published, so the key is kept for as long as receipts matter.
 */

export const ISSUER = 'https://bellwether.dap.solutions';

const encoder = new TextEncoder();

function base64url(bytes) {
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The key's id: its RFC 7638 thumbprint. */
async function thumbprint({ crv, kty, x }) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify({ crv, kty, x })));
  return base64url(new Uint8Array(digest));
}

/** One imported key per isolate, keyed on the whole key. Held in memory only, never logged. */
let held = { id: null, signer: null };

async function open(jwk) {
  const publicJwk = { kty: jwk.kty, crv: jwk.crv, x: jwk.x };
  const [privateKey, publicKey, kid] = await Promise.all([
    crypto.subtle.importKey('jwk', { ...publicJwk, d: jwk.d }, { name: 'Ed25519' }, false, ['sign']),
    crypto.subtle.importKey('jwk', publicJwk, { name: 'Ed25519' }, false, ['verify']),
    thumbprint(jwk),
  ]);
  // A key whose two halves do not match would sign receipts nobody can verify. Proven once, before any sale.
  const probe = encoder.encode('bellwether receipt key check');
  const signature = await crypto.subtle.sign({ name: 'Ed25519' }, privateKey, probe);
  if (!(await crypto.subtle.verify({ name: 'Ed25519' }, publicKey, signature, probe))) {
    throw new Error('the two halves of WATCH_SIGNING_KEY do not match');
  }
  return { privateKey, kid, publicJwk };
}

function signerFor(jwk) {
  const id = `${jwk.x}.${jwk.d}`;
  if (held.id !== id) held = { id, signer: open(jwk) };
  return held.signer;
}

/** Whether receipts can be signed and will verify. Asked before anything is sold. */
export async function canSign(jwk) {
  try {
    await signerFor(jwk);
    return true;
  } catch (err) {
    console.error(`Bellwether cannot sign receipts: ${err && err.message ? err.message : String(err)}`);
    return false;
  }
}

/**
 * Signs claims as a receipt.
 *
 * @param {object} jwk     the private key, from watchState()
 * @param {string} type    what the receipt is, for example "watch.receipt"
 * @param {object} claims  what it says
 * @param {number} nowMs   when it was signed
 * @returns {Promise<string>} the compact JWS
 */
export async function signReceipt(jwk, type, claims, nowMs) {
  const { privateKey, kid } = await signerFor(jwk);
  const header = base64url(encoder.encode(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid })));
  const payload = base64url(encoder.encode(JSON.stringify({ iss: ISSUER, iat: Math.floor(nowMs / 1000), type, ...claims })));
  const signature = await crypto.subtle.sign({ name: 'Ed25519' }, privateKey, encoder.encode(`${header}.${payload}`));
  return `${header}.${payload}.${base64url(new Uint8Array(signature))}`;
}

/** The public key, as a JWK Set. */
export async function publicKeys(jwk) {
  const { publicJwk, kid } = await signerFor(jwk);
  return { keys: [{ ...publicJwk, kid, alg: 'EdDSA', use: 'sig' }] };
}
