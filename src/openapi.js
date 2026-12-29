/**
 * The OpenAPI 3.1 description of the JSON API, served at /openapi.json.
 *
 * Built from the same lists the API and the gate read (API_ENDPOINTS, the tool
 * schemas, the price), so the description cannot promise a parameter or a
 * price the service does not have. A test checks every path here against the
 * router.
 */

import { CATEGORIES, JURISDICTION_CODES } from './tools.js';
import { API_ENDPOINTS, PRICE, discoveryFor } from './pricing.js';
import { describeApi } from './descriptions.js';
import { usdToAtomic } from './x402/price.ts';
import { JWKS_PATH, WATCH_PRICE, WATCH_STATUS_PATH, watchDescription, watchPath, watchableRegulators } from './watch-config.js';

const ORIGIN = 'https://bellwether.dap.solutions';

const PAYMENT =
  `Priced from the first call at ${PRICE} in USDC on Base, paid per call with x402 v2 (exact scheme) through DAP Agent Payments: ` +
  'call without payment, read the price from the PAYMENT-REQUIRED header of the 402, and call again with a signed payment in PAYMENT-SIGNATURE. ' +
  'The answer is released after the payment settles, with the settlement record in PAYMENT-RESPONSE. A request refused before or after payment is never charged. ' +
  'A licensed institution sends its DAP licence key instead and is invoiced for what it used.';

const jurisdiction = {
  name: 'jurisdiction',
  in: 'query',
  required: false,
  description: 'Restrict to one jurisdiction.',
  schema: { type: 'string', enum: JURISDICTION_CODES },
};
const limit = (fallback) => ({
  name: 'limit',
  in: 'query',
  required: false,
  description: 'Maximum records to return.',
  schema: { type: 'integer', minimum: 1, maximum: 100, default: fallback },
});

const recordSchema = {
  type: 'object',
  required: ['id', 'regulator', 'jurisdiction', 'category', 'title', 'published_at', 'first_collected_at', 'revision'],
  properties: {
    id: { type: 'string', pattern: '^[0-9a-f]{32}$' },
    regulator: { type: 'string' },
    jurisdiction: { type: 'string', enum: JURISDICTION_CODES },
    category: { type: 'string', enum: CATEGORIES },
    title: { type: 'string' },
    summary: { type: ['string', 'null'] },
    url: { type: ['string', 'null'], format: 'uri' },
    published_at: {
      type: ['string', 'null'],
      description: 'The publication date the regulator gave. Null when the source publishes none: collection time is never put in its place.',
    },
    first_collected_at: { type: 'string', format: 'date-time' },
    last_confirmed_at: { type: 'string', format: 'date-time' },
    revision: { type: 'integer', minimum: 1, description: 'Above 1 when the record was amended after first collection.' },
  },
};

const listSchema = {
  type: 'object',
  required: ['count', 'records'],
  properties: {
    count: { type: 'integer' },
    records: { type: 'array', items: { $ref: '#/components/schemas/Record' } },
    coverage_note: { type: 'string' },
    notice: { type: 'string' },
  },
};

const errorSchema = {
  type: 'object',
  required: ['error'],
  properties: { error: { type: 'string' }, message: { type: 'string' } },
};

const priced = {
  '400': { description: 'The request was refused before any payment. Never charged.', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
  '401': { description: 'A DAP licence key was sent and is not recognized or has been revoked.', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
  '402': {
    description: 'Payment required. The x402 v2 price is in the PAYMENT-REQUIRED header (base64 JSON) and repeated in the body.',
    headers: { 'PAYMENT-REQUIRED': { schema: { type: 'string' } } },
    content: { 'application/json': { schema: { type: 'object' } } },
  },
  '503': { description: 'The payment service or licence check is unavailable. Nothing was charged. Retry shortly.' },
};

const paidHeaders = {
  'PAYMENT-RESPONSE': { description: 'The x402 settlement record, base64 JSON. Present on a paid answer.', schema: { type: 'string' } },
};

const security = [{}, { licenceKey: [] }, { licenceKeyHeader: [] }];

/** What an x402 directory reads to price an operation without calling it. */
const paymentInfo = { protocols: ['x402'], price: { mode: 'fixed', currency: 'USD', amount: PRICE.replace('$', '') } };

/**
 * The regulator watch, once it is listed. The address is the catalogue's own, so a sale made from this file
 * shows it (watch-config.js). Where a card is taken, the price is also stated as a Machine Payments Protocol
 * offer, which is what its clients and Stripe's directory read.
 */
function watchPaths(cards) {
  const byCard = {
    'x-payment-info': { protocols: ['x402', 'mpp'], offers: [{ method: 'stripe', intent: 'charge', amount: usdToAtomic(WATCH_PRICE, 2), currency: 'usd', description: 'By card, with a Stripe shared payment token.' }] },
    '402': {
      ...priced['402'],
      description: `${priced['402'].description} The same price by card is in WWW-Authenticate: Payment, method stripe, paid with Authorization: Payment.`,
      headers: { ...priced['402'].headers, 'WWW-Authenticate': { schema: { type: 'string' } } },
    },
    headers: { ...paidHeaders, 'Payment-Receipt': { description: 'The receipt of a card payment, base64url JSON. Present when a card paid.', schema: { type: 'string' } } },
  };
  return {
    [watchPath('catalogue')]: {
      post: {
        operationId: 'buyRegulatorWatch',
        'x-payment-info': { protocols: ['x402'], price: { mode: 'fixed', currency: 'USD', amount: WATCH_PRICE.replace('$', '') }, ...(cards ? byCard['x-payment-info'] : {}) },
        summary: 'Watch one regulator for 30 days, with alerts and signed receipts.',
        description: `${watchDescription(cards)} The answer carries the watch id, which is the only way to pick up its alerts, and a signed receipt that verifies against ${ORIGIN}${JWKS_PATH}.`,
        security: [{}],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['regulator'],
                additionalProperties: false,
                properties: {
                  regulator: { type: 'string', enum: watchableRegulators() },
                  webhook: {
                    type: 'string',
                    format: 'uri',
                    maxLength: 500,
                    description: 'Optional https address alerts are pushed to. Before anything is charged it must return the challenge Bellwether posts to it: {"type":"watch.challenge","challenge":"..."}.',
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'The watch, running, and its signed receipt.', headers: cards ? byCard.headers : paidHeaders, content: { 'application/json': { schema: { type: 'object', required: ['watch', 'receipt'] } } } },
          '400': priced['400'],
          '402': cards ? byCard['402'] : priced['402'],
          '409': { description: 'This payment already opened a different watch. Nothing more was charged.' },
          '422': { description: 'The webhook did not return its challenge. Never charged.' },
          '503': { description: 'The regulator is not on sale because its last check was not complete, or payments are unavailable. Never charged.' },
        },
      },
    },
    [WATCH_STATUS_PATH]: {
      get: {
        operationId: 'getRegulatorWatch',
        summary: 'Everything a watch has recorded: alerts, every signed check and its receipts. Not priced.',
        security: [{}],
        parameters: [
          { name: 'id', in: 'query', required: true, description: 'The watch id from the purchase answer.', schema: { type: 'string', pattern: '^wch_[0-9a-f]{32}$' } },
          { name: 'since', in: 'query', required: false, description: 'Only what was recorded after this UTC time, for example 2026-10-01T00:00:00Z. When an answer carries next_since there is more: ask again with it.', schema: { type: 'string', format: 'date-time' } },
        ],
        responses: {
          '200': { description: 'The watch.', content: { 'application/json': { schema: { type: 'object' } } } },
          '404': { description: 'No watch with that id.' },
        },
      },
    },
  };
}

/** @param {{ listed: boolean, cards?: boolean }} [watch]  watchState() of the live settings; not listed when absent */
export function openApiDocument(watch = { listed: false }) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'DAP Bellwether API',
      version: '1.0.0',
      summary: 'Publications from financial regulators in Canada, the US, the UK and the EU, as JSON.',
      description:
        'The records behind the DAP Bellwether connector, for agents and systems that call HTTP rather than MCP. ' +
        'The same records answer over MCP at https://bellwether.dap.solutions/mcp, at the same price. ' +
        `${PAYMENT} This is a public information service. It is not legal or compliance advice.`,
      termsOfService: 'https://dap.solutions/terms/api/',
      contact: { name: 'Dartmouth Advisory Partners', email: 'bsibeth@dap.solutions', url: ORIGIN },
    },
    servers: [{ url: ORIGIN }],
    externalDocs: { description: 'DAP Agent Payments', url: 'https://dap.solutions/solutions/systems/agent-payments/' },
    security,
    paths: {
      '/api/search': {
        get: {
          operationId: 'searchRegulatoryChanges',
          'x-payment-info': paymentInfo,
          summary: 'Search publications by keyword, jurisdiction, regulator, category or date.',
          description: `${describeApi('search_regulatory_changes')} Dated records rank above undated ones.`,
          parameters: [
            { name: 'query', in: 'query', required: false, description: 'Keywords matched against title and summary.', schema: { type: 'string', minLength: 1, maxLength: 200 } },
            jurisdiction,
            { name: 'regulator', in: 'query', required: false, description: 'Short name, for example OSFI, SEC, FCA, ESMA.', schema: { type: 'string', maxLength: 20 } },
            { name: 'category', in: 'query', required: false, description: 'Publication type.', schema: { type: 'string', enum: CATEGORIES } },
            { name: 'since', in: 'query', required: false, description: 'ISO 8601 date or timestamp, inclusive. A year, month or date alone starts at the beginning of that period in UTC. A time without a zone is UTC.', schema: { type: 'string' } },
            { name: 'until', in: 'query', required: false, description: 'ISO 8601 date or timestamp, inclusive. A year, month or date alone runs to the end of that period in UTC. A time without a zone is UTC.', schema: { type: 'string' } },
            limit(20),
          ],
          responses: {
            '200': { description: 'Matching records.', headers: paidHeaders, content: { 'application/json': { schema: listSchema } } },
            ...priced,
          },
        },
      },
      '/api/recent': {
        get: {
          operationId: 'recentRegulatoryChanges',
          'x-payment-info': paymentInfo,
          summary: 'The newest publications across every covered regulator.',
          description: describeApi('recent_regulatory_changes'),
          parameters: [
            jurisdiction,
            { name: 'days', in: 'query', required: false, description: 'Look back this many days.', schema: { type: 'integer', minimum: 1, maximum: 365, default: 14 } },
            limit(25),
          ],
          responses: {
            '200': { description: 'Recent records.', headers: paidHeaders, content: { 'application/json': { schema: listSchema } } },
            ...priced,
          },
        },
      },
      '/api/change': {
        get: {
          operationId: 'getRegulatoryChange',
          'x-payment-info': paymentInfo,
          summary: 'One record in full, with every revision observed since first collection.',
          description: `${describeApi('get_regulatory_change')} A record that does not exist answers 404 and is never charged.`,
          parameters: [{ name: 'id', in: 'query', required: true, description: 'Record id from a search or recent result.', schema: { type: 'string', pattern: '^[0-9a-f]{32}$' } }],
          responses: {
            '200': {
              description: 'The record and its revisions, oldest first.',
              headers: paidHeaders,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['record', 'revisions'],
                    properties: {
                      record: { $ref: '#/components/schemas/Record' },
                      revisions: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            revision: { type: 'integer' },
                            observed_at: { type: 'string', format: 'date-time' },
                            title: { type: ['string', 'null'] },
                            summary: { type: ['string', 'null'] },
                            url: { type: ['string', 'null'] },
                          },
                        },
                      },
                      notice: { type: 'string' },
                    },
                  },
                },
              },
            },
            '404': { description: 'No record with that id. Never charged.', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
            ...priced,
          },
        },
      },
      '/api/coverage': {
        get: {
          operationId: 'listCoverage',
          summary: 'Every regulator and feed monitored, and how fresh each one is. Not priced.',
          security: [{}],
          responses: { '200': { description: 'Coverage.', content: { 'application/json': { schema: { type: 'object' } } } } },
        },
      },
      ...(watch.listed ? watchPaths(Boolean(watch.cards)) : {}),
    },
    components: {
      schemas: { Record: recordSchema, Error: errorSchema },
      securitySchemes: {
        licenceKey: {
          type: 'http',
          scheme: 'bearer',
          description: 'A DAP licence key (dapk_...), issued to an institution under a licence and invoiced by usage. Contact bsibeth@dap.solutions.',
        },
        licenceKeyHeader: { type: 'apiKey', in: 'header', name: 'X-API-Key', description: 'The same DAP licence key, for platforms that set an API key header.' },
      },
    },
  };
}

/**
 * The x402 discovery file served at /.well-known/x402. It names the endpoints
 * that carry a Bazaar listing (pricing.js discoveryFor), because a directory
 * cannot index one without it. Every priced endpoint carries one. The regulator
 * watch joins them, at the catalogue's address, once it is listed.
 */
export function wellKnownX402(watch = { listed: false }) {
  return {
    version: 1,
    resources: [
      ...API_ENDPOINTS.filter((endpoint) => discoveryFor(endpoint)).map((endpoint) => `${ORIGIN}${endpoint.path}`),
      ...(watch.listed ? [`${ORIGIN}${watchPath('catalogue')}`] : []),
    ],
  };
}
