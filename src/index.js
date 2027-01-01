/**
 * DAP Bellwether, Worker entry point.
 *
 * Four jobs:
 *   fetch      serve the MCP endpoint, the JSON API for agents, the landing
 *              page and its static assets
 *   watch      sell and serve regulator watches, once switched on (watch.js)
 *   assets     icons, manifest and fonts, bundled because a Worker has no disk
 *   scheduled  run the ingest on one cron trigger, and the regulator watches
 *              on another (watch-run.js)
 *
 * Dartmouth Advisory Partners. No account required. While the paid tier is on,
 * each call to a data tool is paid per call or under a licence (payments.js).
 */

import { handleMcp, paymentStoreReady, purgeAllowanceCounts } from './payments.js';
import { handleApi } from './api.js';
import { licenceStoreReady } from './licences.js';
import { openApiDocument, wellKnownX402 } from './openapi.js';
import { llmsTxt } from './llms.js';
import { canonicalPath } from './x402/path.ts';
import { purgePaymentClaims } from './claims.js';
import { pricingFor, pricingSummary } from './pricing.js';
import { runIngest } from './ingest.js';
import { countChanges, lastIngestRun, getSourceHealth, publicationDays } from './db.js';
import { renderPicture, since } from './picture.js';
import { enabledSources } from './sources.js';
import { CANONICAL_URL, renderLanding } from './landing.js';
import { sitemapXml } from './seo.js';
import { serveAsset } from './assets.js';
import { handleWatch, watchStoreReady } from './watch.js';
import { runWatches } from './watch-run.js';
import { IDLE_CHECK_HOURS, JWKS_PATH, WATCH_CRON, WATCH_PATH, watchState } from './watch-config.js';
import { canSign, publicKeys } from './receipts.js';

const TERMS_LINK = '<https://dap.solutions/terms/api/>; rel="terms-of-service"';

/** Every answer on /mcp and /api names the API terms, including a 402. The body is not touched. */
function withTerms(response) {
  const out = new Response(response.body, response);
  out.headers.append('Link', TERMS_LINK);
  out.headers.append('Access-Control-Expose-Headers', 'Link');
  return out;
}

/**
 * Whether this request arrived on the workers.dev fallback rather than the
 * custom domain. Matched on the suffix rather than the exact hostname so a
 * preview or a renamed Worker is covered without anyone remembering to come
 * back and edit a literal.
 *
 * @param {string} hostname
 */
export function isFallbackHost(hostname) {
  return String(hostname).toLowerCase().endsWith('.workers.dev');
}

/**
 * robots.txt. Open by design on the custom domain, as on dap.solutions: search, AI answers and AI training
 * are all welcome, and the API stays crawlable so agent directories can find its prices. The workers.dev
 * fallback asks crawlers to stay out, for the same reason its landing page carries noindex: one indexed copy.
 *
 * @param {string} hostname
 */
export function robotsTxt(hostname) {
  if (isFallbackHost(hostname)) return 'User-agent: *\nDisallow: /\n';
  return [
    '# DAP Bellwether. Open by design: search, AI answers and AI training are all welcome.',
    'User-agent: *',
    'Content-Signal: search=yes, ai-input=yes, ai-train=yes',
    'Allow: /',
    `Sitemap: ${CANONICAL_URL}sitemap.xml`,
    '',
  ].join('\n');
}

/**
 * The pricing summary for /health. A tier switched on before its tables exist
 * refuses every paid call with 503, so it reports degraded and says why.
 */
async function paymentsHealth(env) {
  const summary = pricingSummary(pricingFor(env));
  if (summary.status !== 'on' || (await paymentStoreReady(env.DB))) return summary;
  return {
    ...summary,
    status: 'degraded',
    reason: 'The payment tables are missing, so a paid call is refused with 503. Run npm run db:migrate.',
  };
}

/**
 * Whether this firing of the hourly cron collects. Every hour while the watch is on, because that is what a
 * watch is sold on. Only each sixth hour while it is off, as before the watch existed. An event with no time
 * on it always collects.
 */
export function collectsNow(event, env) {
  if (watchState(env).status !== 'off' || !event || event.scheduledTime === undefined) return true;
  return new Date(event.scheduledTime).getUTCHours() % IDLE_CHECK_HOURS === 0;
}

/** The regulator watch for /health: whether it can be sold, and why not. Never the key. */
async function watchHealth(env) {
  const state = watchState(env);
  if (state.status === 'off') return { status: 'off' };
  if (state.status === 'misconfigured') return { status: 'misconfigured', reason: state.reason };
  if (!(await canSign(state.jwk))) return { status: 'misconfigured', reason: 'WATCH_SIGNING_KEY cannot sign a receipt that verifies.' };
  if (!(await watchStoreReady(env.DB))) return { status: 'degraded', reason: 'The watch tables are missing. Run npm run db:migrate.' };
  return { status: 'on', listed: state.listed };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/mcp') {
      return withTerms(await handleMcp(request, env, ctx));
    }

    // Routed on the canonical path, the same one the gate prices, so every
    // spelling of an API path reaches the API and its price.
    const canonical = canonicalPath(url.pathname);
    // The regulator watch. With it off there is no such address, and the API answers 404 as for any other.
    const watch = watchState(env);
    if (watch.status !== 'off' && canonical && (canonical === WATCH_PATH || canonical.startsWith(`${WATCH_PATH}/`))) {
      return withTerms(await handleWatch(request, env, ctx));
    }
    if (canonical === '/api' || (canonical && canonical.startsWith('/api/'))) {
      return withTerms(await handleApi(request, env, ctx));
    }

    if (url.pathname === '/openapi.json' || url.pathname === '/.well-known/x402') {
      const document = url.pathname === '/openapi.json' ? openApiDocument(watch) : wellKnownX402(watch);
      return new Response(JSON.stringify(document, null, 2), {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }

    // The public key every watch receipt verifies against.
    if (url.pathname === JWKS_PATH && watch.status === 'on' && (await canSign(watch.jwk))) {
      return new Response(JSON.stringify(await publicKeys(watch.jwk), null, 2), {
        headers: {
          'Content-Type': 'application/jwk-set+json; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }

    // The service in plain text, built per request from the OpenAPI document and the live price settings
    // (llms.js), so an agent or crawler can read the terms and prices before it pays.
    if (url.pathname === '/llms.txt') {
      return new Response(llmsTxt(env), {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Expose-Headers': 'Link',
          Link: TERMS_LINK,
        },
      });
    }

    if (url.pathname === '/robots.txt') {
      return new Response(robotsTxt(url.hostname), {
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
      });
    }

    // The sitemap names the one indexed copy of the page, so the fallback host has none (seo.js).
    if (url.pathname === '/sitemap.xml' && !isFallbackHost(url.hostname)) {
      return new Response(sitemapXml(CANONICAL_URL), {
        headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
      });
    }

    // Icons, manifest and fonts. Checked before the routes below so a static
    // path can never be shadowed by a page route added later.
    const asset = serveAsset(url.pathname);
    if (asset) return asset;

    if (url.pathname === '/health') {
      try {
        const [total, run, health] = await Promise.all([
          countChanges(env.DB),
          lastIngestRun(env.DB),
          getSourceHealth(env.DB),
        ]);
        const active = enabledSources();
        const failing = active.filter((s) => (health[s.id] || {}).consecutive_failures > 0);
        return Response.json({
          status: failing.length === active.length ? 'degraded' : 'ok',
          records: total,
          feedsMonitored: active.length,
          feedsFailing: failing.map((s) => ({
            id: s.id,
            regulator: s.regulator,
            error: (health[s.id] || {}).last_error || null,
          })),
          lastRun: run || null,
          payments: await paymentsHealth(env),
          licences: { status: (await licenceStoreReady(env.LICENCES)) ? 'ready' : 'missing' },
          watch: await watchHealth(env),
        });
      } catch (err) {
        return Response.json(
          { status: 'error', error: err && err.message ? err.message : String(err) },
          { status: 500 }
        );
      }
    }

    if (url.pathname === '/' || url.pathname === '') {
      const headers = {
        'Content-Type': 'text/html; charset=utf-8',
        // Short, because the coverage list comes from the registry and a
        // corrected or disabled source should reach visitors quickly.
        'Cache-Control': 'public, max-age=300',
      };

      // The fallback host serves the same document as the custom domain, so
      // without this a crawler can index the workers.dev copy and show it to
      // people instead. The canonical tag in the head states the preference;
      // this removes the choice. Scoped to the page rather than applied at the
      // top of fetch on purpose: /mcp and /health are not indexable content in
      // the first place, and assets carry a year long cache, so a header
      // attached to them would outlive any future move to a different host.
      if (isFallbackHost(url.hostname)) {
        headers['X-Robots-Tag'] = 'noindex';
      }

      // The origin is taken from the request so the page advertises whichever
      // hostname the visitor arrived on, custom domain or workers.dev.
      // The picture is drawn from the record. A page with no database to read, or one that fails, stands without it.
      let picture = null;
      try {
        if (env.DB) {
          const now = Date.now();
          picture = renderPicture(await publicationDays(env.DB, since(now)), now);
        }
      } catch (err) {
        console.error(`Bellwether picture failed: ${err && err.message ? err.message : String(err)}`);
      }
      return new Response(renderLanding(url.origin, pricingSummary(pricingFor(env)), picture), { headers });
    }

    return new Response('Not found', { status: 404 });
  },

  async scheduled(event, env, ctx) {
    // Two crons reach this. The watch one runs the watches and nothing else: were it to fall through, every
    // regulator would be collected every ten minutes.
    if (event && event.cron === WATCH_CRON) {
      ctx.waitUntil(
        runWatches(env).catch((err) => {
          console.error(`Bellwether watch run failed: ${err && err.message ? err.message : String(err)}`);
        })
      );
      return;
    }
    if (!collectsNow(event, env)) return;
    // Payment claims that have expired are deleted here, and any row left by the
    // old daily allowance, which nothing writes now. Its own job, so a failed
    // ingest never keeps one alive.
    ctx.waitUntil(
      Promise.all([purgeAllowanceCounts(env.DB), purgePaymentClaims(env.DB, Date.now())]).catch((err) => {
        console.error(`Bellwether payment store purge failed: ${err && err.message ? err.message : String(err)}`);
      })
    );
    ctx.waitUntil(
      runIngest(env.DB).then((summary) => {
        // Red flags first, then status. This lands in wrangler tail.
        if (summary.failed > 0) {
          const broken = summary.perSource.filter((s) => !s.ok);
          console.error(
            `Bellwether ingest: ${summary.failed} source(s) failed: ` +
              broken.map((s) => `${s.source} (${s.error})`).join('; ')
          );
        }
        console.log(
          `Bellwether ingest complete: ${summary.ok}/${summary.attempted} sources ok, ` +
            `${summary.inserted} new, ${summary.revised} amended, ${summary.unchanged} unchanged.`
        );
      })
    );
  },
};
