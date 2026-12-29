/**
 * Pricing: whether the paid tier is on, and the gate that charges for it.
 *
 * The three data tools cost one cent a call in USDC from the first call, paid
 * with x402 through DAP Agent Payments, the same as the JSON API (Brendan, 25
 * December 2026; until then the first 50 calls a day of each caller were not
 * charged). list_coverage is not priced, and neither are initialize, tools/list
 * and every other protocol message.
 *
 * The paid tier is off until X402_PAY_TO is set, which is how a copy of this
 * code run by someone else behaves.
 *
 * A setting that is present but wrong (a missing CDP key, a bad address, no
 * claim key) fails closed, as the Foundry edge does: the data tools and the
 * priced API answer 503 and /health says why. A service that cannot charge
 * never answers a priced call instead.
 *
 * The payment code in ./x402 is the DAP Agent Payments library, vendored from
 * dap-foundry (see ./x402/VENDORED.md), so Bellwether charges exactly the way
 * the Foundry edge already charges in production.
 */

import { gateFromEnv } from './x402/env.ts';
import { createGate } from './x402/gate.ts';
import { usdcFor } from './x402/networks.ts';
import { DATE_INPUT, RECORD_ID, TOOLS } from './tools.js';
import { d1ReplayGuard } from './claims.js';
import { describeApi } from './descriptions.js';
import { WATCH_PRICE, watchDescription, watchEndpoints, watchState, watchableRegulators } from './watch-config.js';
import EXAMPLES from './bazaar-examples.json' with { type: 'json' };

/** The priced tools. Every other tool and message is not priced. */
export const METERED_TOOLS = Object.freeze([
  'search_regulatory_changes',
  'recent_regulatory_changes',
  'get_regulatory_change',
]);

/** Price per call, from the first call, in US dollars, settled in USDC. */
export const PRICE = '$0.01';

/**
 * The key payment claims are hashed with (claims.js) needs a real secret.
 * Shorter than this and it is refused. The secret keeps the name it was stored
 * under, ALLOWANCE_KEY, so nothing has to be entered again.
 */
const MIN_CLAIM_KEY_LENGTH = 32;

/** Shown to paying agents and to x402 directories. */
const SERVICE = {
  serviceName: 'DAP Bellwether',
  tags: ['regulation', 'finance', 'compliance', 'mcp'],
  iconUrl: 'https://bellwether.dap.solutions/icons/favicon-192.png',
};

/**
 * What a tool answers, as far as an agent needs it to read the example: an MCP result whose first block
 * is the text a person or a model reads.
 */
const TOOL_ANSWER_SCHEMA = {
  type: 'object',
  properties: {
    content: {
      type: 'array',
      minItems: 1,
      items: { type: 'object', properties: { type: { const: 'text' }, text: { type: 'string' } }, required: ['type', 'text'] },
    },
  },
  required: ['content'],
};

/**
 * Each metered tool's price: its own description (descriptions.js, through tools.js), its input schema,
 * and for the Bazaar listing an example call and the tool's answer to it (bazaar-examples.json).
 */
function meteredTools() {
  return Object.fromEntries(
    METERED_TOOLS.map((name) => {
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) throw new Error(`Metered tool ${name} is not in the tool list`);
      const example = EXAMPLES.tools[name];
      return [
        name,
        {
          price: PRICE,
          description: tool.description,
          inputSchema: tool.inputSchema,
          ...(example ? { example: example.arguments, output: { example: example.answer, schema: TOOL_ANSWER_SCHEMA } } : {}),
        },
      ];
    })
  );
}

/**
 * The JSON API for agents. Priced from the first call, which is also what lets
 * agent directories list it: they index an endpoint by calling it and expecting
 * the price. /api/coverage is not priced.
 */
export const API_ENDPOINTS = Object.freeze([
  { name: 'search', path: '/api/search', tool: 'search_regulatory_changes' },
  { name: 'recent', path: '/api/recent', tool: 'recent_regulatory_changes' },
  // The id is a query parameter, not part of the path: the gate sends the
  // path to the payment facilitator and strips the query, so the record a
  // caller asked for never reaches Coinbase.
  { name: 'change', path: '/api/change', tool: 'get_regulatory_change' },
]);

/** A record in an API answer, as far as an agent needs it to read the example. */
const RECORD_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    regulator: { type: 'string' },
    title: { type: 'string' },
    url: { type: ['string', 'null'] },
    published_at: { type: ['string', 'null'] },
  },
  required: ['id', 'regulator', 'title', 'published_at'],
};

/** The answer each priced endpoint returns, small: what the example shows, not every field. */
const ANSWER_SCHEMAS = {
  search: { type: 'object', properties: { count: { type: 'integer' }, records: { type: 'array', items: RECORD_SCHEMA } }, required: ['count', 'records'] },
  change: {
    type: 'object',
    properties: { record: RECORD_SCHEMA, revisions: { type: 'array', items: { type: 'object', properties: { revision: { type: 'integer' } }, required: ['revision'] } } },
    required: ['record', 'revisions'],
  },
};
ANSWER_SCHEMAS.recent = ANSWER_SCHEMAS.search;

/**
 * A tool's input schema as query parameters: every value travels as a string, field by field, with what
 * is required, the values an enum allows, integers as digits and their range in words, and the shape of
 * an id or a date, so an agent can build a call the API takes before it pays.
 */
export function querySchemaOf(toolName) {
  const tool = TOOLS.find((t) => t.name === toolName);
  if (!tool) throw new Error(`No tool ${toolName}`);
  const properties = {};
  for (const [key, p] of Object.entries(tool.inputSchema.properties)) {
    const out = { type: 'string', description: p.description };
    if (p.enum) out.enum = [...p.enum];
    if (p.type === 'integer') {
      out.pattern = '^[0-9]{1,4}$';
      out.description = `${p.description} A whole number from ${p.minimum} to ${p.maximum}, default ${p.default}.`;
    }
    if (key === 'id') out.pattern = RECORD_ID.source;
    if (key === 'since' || key === 'until') out.pattern = DATE_INPUT.source;
    properties[key] = out;
  }
  return { properties, required: [...(tool.inputSchema.required || [])] };
}

/**
 * The Bazaar listing of a priced endpoint: an example call it answers with the price, its query parameters
 * field by field, and its own answer to that call (bazaar-examples.json).
 */
export function discoveryFor(endpoint) {
  const example = EXAMPLES.api[endpoint.name];
  if (!example) return undefined;
  return {
    input: { method: 'GET', queryParams: example.query },
    inputSchema: querySchemaOf(endpoint.tool),
    output: { type: 'json', example: example.answer, schema: ANSWER_SCHEMAS[endpoint.name] },
  };
}

function apiRoutes() {
  return API_ENDPOINTS.map((endpoint) => {
    const discovery = discoveryFor(endpoint);
    return {
      path: endpoint.path,
      methods: ['GET'],
      price: PRICE,
      description: describeApi(endpoint.tool),
      mimeType: 'application/json',
      ...(discovery ? { discovery } : {}),
    };
  });
}

/**
 * The regulator watch at each of its addresses, once it is on. GET is priced so a directory that probes an
 * address with one reads the price; an order is a POST. Only the Bazaar's own address carries a Bazaar
 * listing, and only once the watch is listed: the Bazaar indexes whichever address settles a payment, so a
 * listing on the others would send Bazaar buyers to an address that says they came from somewhere else.
 */
function watchRoutes(env) {
  const state = watchState(env);
  if (state.status === 'off') return [];
  return watchEndpoints().map(({ listing, path }) => ({
    path,
    methods: ['GET', 'POST'],
    price: WATCH_PRICE,
    description: watchDescription(state.cards),
    mimeType: 'application/json',
    ...(state.listed && listing === 'bazaar' ? { discovery: watchDiscovery() } : {}),
  }));
}

function watchDiscovery() {
  return {
    input: { method: 'POST', body: { regulator: watchableRegulators()[0] } },
    inputSchema: {
      properties: {
        regulator: { type: 'string', enum: watchableRegulators(), description: 'The regulator to watch.' },
        webhook: { type: 'string', description: 'Optional https address alerts are pushed to. It must return the challenge Bellwether posts to it. Without one, alerts are picked up by id.' },
      },
      required: ['regulator'],
    },
    output: { type: 'json' },
  };
}

function networkLabel(env) {
  const first = String(env.X402_NETWORKS || 'eip155:84532').split(',')[0].trim();
  try {
    return { id: first, label: usdcFor(first).label };
  } catch {
    return { id: first, label: first };
  }
}

const OFF = Object.freeze({ status: 'off' });

/** Settings that decide the pricing state. A change to any of them builds a new one. */
const SETTINGS = [
  'X402_PAY_TO',
  'X402_NETWORKS',
  'X402_FACILITATOR_URL',
  'CDP_API_KEY_ID',
  'CDP_API_KEY_SECRET',
  'ALLOWANCE_KEY',
  'WATCH_SIGNING_KEY',
  'WATCH_LISTED',
  'STRIPE_SECRET_KEY',
  'STRIPE_PROFILE_ID',
  'STRIPE_TEST_MODE',
];

/**
 * One state per isolate, keyed on the settings themselves rather than on the
 * env object, because the runtime does not promise the same env object on
 * every request. Held in memory only, never logged.
 */
let cached = { fingerprint: null, state: OFF };

/**
 * The pricing state for this Worker's settings. Built once per isolate.
 *
 * @param {object} env  Worker bindings and settings
 * @param {{ facilitator?: object, now?: () => number }} [overrides]
 *   Tests inject a facilitator and a clock. Production passes nothing, and the
 *   facilitator is built from the settings.
 * @returns {{ status: 'off' } |
 *           { status: 'misconfigured', reason: string, price: string, network: { id: string, label: string } } |
 *           { status: 'on', gate: object, price: string, network: { id: string, label: string } }}
 */
export function pricingFor(env, overrides) {
  if (!env || typeof env !== 'object') return OFF;
  if (overrides) return build(env, overrides);
  const fingerprint = JSON.stringify(SETTINGS.map((name) => (env[name] === undefined ? null : String(env[name]))));
  if (cached.fingerprint === fingerprint) return cached.state;
  const state = build(env);
  cached = { fingerprint, state };
  if (state.status === 'misconfigured') console.error(`Bellwether cannot take payments, so priced calls answer 503: ${state.reason}`);
  return state;
}

function build(env, overrides) {
  const payTo = typeof env.X402_PAY_TO === 'string' ? env.X402_PAY_TO.trim() : '';
  if (!payTo) return OFF;

  const claimKey = typeof env.ALLOWANCE_KEY === 'string' ? env.ALLOWANCE_KEY : '';
  // A wrong setting still states the price, because the calls it refuses are priced.
  const misconfigured = (reason) => ({ status: 'misconfigured', reason, price: PRICE, network: networkLabel(env) });
  if (claimKey.length < MIN_CLAIM_KEY_LENGTH) {
    return misconfigured(`ALLOWANCE_KEY must be set, at least ${MIN_CLAIM_KEY_LENGTH} characters.`);
  }

  // acceptPending: when the facilitator reports the transfer sent but not yet
  // confirmed, the answer is released rather than withheld, so a payer is never
  // charged with nothing to show for it. Safe only because the claim on each
  // payment is shared through D1 (claims.js), not held per instance.
  const now = (overrides && overrides.now) || Date.now;
  const options = {
    ...SERVICE,
    tags: [...SERVICE.tags],
    routes: [...apiRoutes(), ...watchRoutes(env)],
    mcp: { path: '/mcp', tools: meteredTools() },
    docsUrl: 'https://bellwether.dap.solutions/openapi.json',
    replayGuard: d1ReplayGuard(() => env.DB, claimKey, now),
    acceptPending: true,
  };
  let gate;
  try {
    // Always built from the settings first, so a test that injects a
    // facilitator still meets every check production does.
    gate = gateFromEnv({ ...env, X402_PAY_TO: payTo }, options);
    if (overrides && overrides.facilitator) {
      const networks = String(env.X402_NETWORKS || 'eip155:84532')
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean);
      gate = createGate({
        ...options,
        payTo,
        networks,
        facilitator: overrides.facilitator,
        ...(overrides.now ? { now: overrides.now } : {}),
      });
    }
  } catch (err) {
    return misconfigured(err && err.message ? err.message : String(err));
  }

  return {
    status: 'on',
    gate,
    price: PRICE,
    network: networkLabel(env),
  };
}

/**
 * What /health and the landing page may say about pricing. Never the gate,
 * never a key, never the wallet.
 */
export function pricingSummary(pricing) {
  if (pricing.status === 'off') return { status: 'off' };
  return {
    status: pricing.status,
    ...(pricing.status === 'misconfigured' ? { reason: pricing.reason } : {}),
    price: pricing.price,
    pricedFrom: 'the first call',
    currency: 'USDC',
    network: pricing.network.id,
    networkLabel: pricing.network.label,
    meteredTools: [...METERED_TOOLS],
  };
}

/** The sentences agents read in the MCP instructions unless the paid tier is off. */
export function pricingInstructions(pricing) {
  if (pricing.status === 'off') return '';
  return [
    `${METERED_TOOLS.join(', ').replace(/, ([^,]*)$/, ' and $1')} cost ${pricing.price} a call in USDC on ${pricing.network.label} from the first call, paid with x402.`,
    'A client that cannot pay gets a payment required result with the price, not an answer.',
    'An institution sends its DAP licence key as Authorization: Bearer instead and is billed by invoice.',
    'A call that fails is never charged. list_coverage is not priced.',
  ].join(' ');
}
