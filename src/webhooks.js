/**
 * Push delivery for the regulator watch: which addresses are accepted, how one is proven, and the send.
 *
 * An address is proven before it is paid for: Bellwether posts it a random challenge and the address must
 * send it back. So nobody can buy a watch that posts to someone else's server, and a buyer whose address
 * does not work finds out before being charged.
 */

const TIMEOUT_MS = 8000;
const MAX_ECHO_BYTES = 1024;
const USER_AGENT = 'DAP-Bellwether/1.0 (+https://bellwether.dap.solutions; regulator watch)';
/** A public name: whole labels, the last of them letters first, so never digits alone or an IPv6 address. */
const PUBLIC_NAME = /^([a-z0-9_]([a-z0-9_-]*[a-z0-9_])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
/** Names that are never a public server. */
const PRIVATE_SUFFIX = /(^|\.)(localhost|local|internal|lan|home|corp|intranet|home\.arpa|onion)$/;
/** Our own hosts: a Worker cannot call its own zone, and a watch that posts to Bellwether is a loop. */
const OWN_HOST = /(^|\.)dap\.solutions$|(^|\.)dap-solutions\.workers\.dev$/;

/**
 * A webhook address as it will be called, or why it is refused.
 *
 * @returns {{ url: string } | { error: string }}
 */
export function checkWebhook(raw) {
  if (typeof raw !== 'string' || raw.length > 500) return { error: 'webhook must be an https address of at most 500 characters.' };
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { error: 'webhook must be a full https address.' };
  }
  if (url.protocol !== 'https:' || url.port !== '') return { error: 'webhook must be https on the standard port.' };
  if (url.username || url.password) return { error: 'webhook must not carry a user name or password.' };
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  // The URL parser has already turned every spelling of an IPv4 address into dotted digits.
  if (!PUBLIC_NAME.test(host) || PRIVATE_SUFFIX.test(host)) {
    return { error: 'webhook must name a public host, not a network address or a private name.' };
  }
  if (OWN_HOST.test(host)) return { error: 'webhook must be your own address, not a dap.solutions one.' };
  url.hash = '';
  return { url: url.toString() };
}

/** Posts JSON. A redirect is not followed: the address that was proven is the only one ever called. */
async function post(url, body, headers, send) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await send(url, {
      method: 'POST',
      redirect: 'manual',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'User-Agent': USER_AGENT, ...headers },
      body: JSON.stringify(body),
    });
  } finally {
    clearTimeout(timer);
  }
}

async function readStart(response, max) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return '';
    }
    text += decoder.decode(value, { stream: true });
  }
  return text;
}

/**
 * Whether the address answers for itself: it must return the challenge, as {"challenge":"..."} or as plain
 * text, with a 2xx status.
 */
export async function proveWebhook(url, send = fetch) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const challenge = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  try {
    const response = await post(url, { type: 'watch.challenge', challenge }, { 'Bellwether-Event': 'watch.challenge' }, send);
    if (response.status < 200 || response.status > 299) return false;
    const text = (await readStart(response, MAX_ECHO_BYTES)).trim();
    if (text === challenge) return true;
    const parsed = JSON.parse(text);
    return Boolean(parsed) && parsed.challenge === challenge;
  } catch {
    return false;
  }
}

/**
 * Sends one alert.
 *
 * @returns {Promise<'sent' | 'retry' | 'gone'>}  gone: the address answered 410 and wants no more
 */
export async function deliver(url, body, eventId, send = fetch) {
  try {
    const response = await post(url, body, { 'Bellwether-Event': body.event.type, 'Bellwether-Event-Id': eventId }, send);
    if (response.body) await response.body.cancel();
    if (response.status === 410) return 'gone';
    return response.status >= 200 && response.status <= 299 ? 'sent' : 'retry';
  } catch {
    return 'retry';
  }
}
