/**
 * The public landing page.
 *
 * Rendered per request rather than kept as a static file, because the coverage
 * list has to come from the source registry. A hardcoded list would drift the
 * moment a regulator is corrected or disabled, and this page would then be
 * claiming coverage the connector does not have, which is the one thing the
 * whole service is built not to do.
 *
 * DAP's 2027 brand (brand/kit-2027 in dap-solutions-site; Brendan Sibeth, 31 December 2026: "a much nicer, descriptive
 * thing and like visualization"; 1 January 2027: "simpler. only main facts on what it does", "slightly cinematic"): white,
 * one typeface, a few words that fade in (story.js), and everything else in lines that open. The logo carries the page's
 * only red.
 */

import { STYLE } from './landing-style.js';
import { dataBlock, pageData } from './seo.js';
import { SCRIPT, film, row } from './story.js';
import { SOURCES, JURISDICTIONS, enabledSources } from './sources.js';

/** What the service is, in one line, for the title and both card previews.
 *  Every data call is paid (Brendan Sibeth, 25 December 2026). Said only while
 *  the paid tier is on, because the page says only what the connector does. */
const TAGLINE = 'Agents pay per call. Institutions take a licence.';

/** Whether data calls are priced: any state but off. A wrong setting refuses priced calls, it does not answer them. */
const isPriced = (pricing) => Boolean(pricing) && pricing.status !== 'off';

/** The meta description, shared by both card previews, so a link preview and
 *  a search result never describe the service differently. */
function describe(pricing) {
  return isPriced(pricing)
    ? `Regulatory publications from financial regulators in Canada, the United States, the United Kingdom and the European Union, delivered as an MCP connector. ${TAGLINE}`
    : 'A public MCP connector serving regulatory publications from financial regulators in Canada, the United States, the United Kingdom and the European Union. No account, no key.';
}

const TITLE = 'DAP Bellwether, a regulatory change feed';

const COUNT_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const OPENING = ['Regulators move.', 'Your software should adapt.'];
const HEADLINE = ['See what regulators publish,', 'and what they change.'];
const LINKS = [['#add', 'Connect it'], ['#change', 'See a change it caught']];
const SHORT = { CA: 'Canada', US: 'the US', UK: 'the UK', EU: 'the EU' };

/**
 * The film's thoughts, one fact each. The regulators come from the registry, so the page cannot claim one that is not
 * watched. The count of publications is the picture's to say (picture.js).
 */
function watched() {
  const active = enabledSources();
  const many = new Set(active.map((s) => s.regulator)).size;
  const places = Object.keys(SHORT).filter((j) => active.some((s) => s.jurisdiction === j)).map((j) => SHORT[j]);
  return { count: COUNT_WORDS[many] || String(many), where: places.length > 1 ? `${places.slice(0, -1).join(', ')} and ${places.at(-1)}` : places.join('') };
}

function lede() {
  const { count, where } = watched();
  return [`Bellwether reads ${count} financial regulators in ${where}.`, 'It records each publication, links it to its source, and keeps the earlier version when one changes.'];
}

function beats(pricing) {
  const { count, where } = watched();
  return [
    ['It senses.', `${count[0].toUpperCase()}${count.slice(1)} regulators in ${where}, checked several times a day.`],
    ['It reads.', 'Every publication is linked to its source. When one changes, the earlier version is kept.'],
    ['It answers.', 'Ask in plain words, from your own software or your AI agents.'],
    ...(isPriced(pricing) ? [[`For ${pricing.price} a\u00A0call.`, 'No subscription. Pay for the answers you use.']] : []),
  ];
}

/**
 * One change, as Bellwether recorded it: the summary in the SEC's own feed for release 2026-90, at two collection runs.
 * Read from change_revisions on 31 December 2026. A US government work. Fixed, because it is a dated example.
 */
const EXAMPLE = {
  title: 'SEC Issues “Innovation Exemption” to Facilitate the Trading of Tokenized NMS Stock and Request for Comment',
  url: 'https://www.sec.gov/newsroom/press-releases/2026-90-sec-issues-innovation-exemption-facilitate-trading-tokenized-nms-stock-request-comment',
  versions: [
    ['17 September 2026', 'The Securities and Exchange Commission today issued an order granting temporary, conditional exemptive relief to Tokenized Securities Venues each a “TSV” from the definition of “exchange” in the Securities Exchange Act of 1934 (Exchange Act) to trade…'],
    ['18 September 2026', 'The SEC is taking a significant step forward, within its statutory authority, to bring America’s capital markets into the digital age by facilitating onchain trading of certain tokenized stocks.'],
  ],
};

/** The social card. The version makes a network drop the card it kept, since the file is cached for a year. */
const CARD = '/og.jpg?v=2027c';

/** Describes the social card image, which is a file and the same in every state. */
const CARD_ALT = 'Regulators move. Your software should adapt. DAP Bellwether, regulatory intelligence for $0.01 a call. One red line runs in from the left edge to the DAP logo.';

/**
 * The one address this service should be indexed under.
 *
 * Hardcoded on purpose, and the only URL on the page that is. The workers.dev
 * fallback serves the same document, so a crawler that reaches both sees two
 * copies of one page and picks a winner itself. Deriving this from the request
 * would tell it that each copy is its own canonical, which is the opposite of
 * what the tag is for.
 */
export const CANONICAL_URL = 'https://bellwether.dap.solutions/';

/** The connector setup steps, in one place because two pages show them. A
 *  second copy would drift the first time Claude renames a menu, and the copy
 *  that drifts is the one nobody remembers to open. */
export const SETUP_STEPS = [
  'In Claude, open Customize, then Connectors.',
  'Click the plus button next to Connectors and choose add custom connector.',
  'Give it a name, paste the URL above, and click Add.',
  'In a chat, click the plus button, hover Connectors, and toggle it on.',
];

/**
 * The privacy statement, as data, because two documents carry it: this page
 * and the README. A test holds them word for word in step. The statement is
 * the same whether or not the paid tier is on, and says which rows depend on
 * it, so it can never claim less than the service does.
 */
export const PRIVACY = {
  intro:
    'The connector keeps no accounts for people and no email addresses. This page counts visits without cookies or identifiers.',
  rows: [
    [
      'What is stored',
      'Regulatory publications retrieved from public regulator websites: title, link, summary, publication date and revision history. A daily total of calls per tool, with no caller attached, so we know what the service is used for. Each answered call also adds one record to Cloudflare Workers Analytics Engine: the tool, the outcome, the amount paid, the time and, for a paid call, a one way hash of the paying wallet. It never holds the query, the network address, the wallet address or the licence key. While the paid tier is on, the payment claims described below. Nothing is counted per caller. For a licensed institution, its licence record and daily counts, also described below. Nothing else a user sends is written to the database.',
    ],
    [
      'What is received',
      "Tool calls arrive as search parameters, for example a keyword or jurisdiction. These are used to answer the request and are not stored, logged to durable storage, or associated with any identity. A paid call also carries an x402 payment authorization, a signed USDC transfer from the caller's wallet. It is passed to the payment facilitator and not stored here. A licensed call carries the institution's key, which is checked against a stored hash and not stored itself.",
    ],
    [
      'Payment claims',
      'For each paid call, a keyed hash of its payment authorization is kept so one payment cannot buy two answers. A payment may stay valid for at most an hour, and its claim is deleted by the first scheduled run after it expires, so within a day. It holds no query, and without the service\'s key it cannot be matched to the transfer.',
    ],
    [
      'Regulator watches',
      "A watch, once bought, is the one thing here that remembers a buyer, and it is an exception to the rows above. It keeps the regulator, the address it was bought at, its dates, its signed receipts, a one way hash of the paying wallet and the payment's transaction, which is public on Base and shows the wallet that paid. If the buyer gives a webhook address, alerts are posted to it, and it is removed once the watch is over and its last alert is sent. Alerts are deleted 90 days after a watch ends. The rest is kept as the record of the sale. Whoever holds a watch's id can read the watch, but never its webhook.",
    ],
    [
      'Licences',
      'An institution that takes a licence has one record: its name as written on the licence, an internal note about the agreement, when the licence was issued and revoked, and a one-way hash of its key. The key itself is never stored. Each answered call under a licence adds one to a daily count for that licence and endpoint, which is what the invoice reads. No query or address is stored with it.',
    ],
    [
      'Accounts',
      'There are none for people. The service has no sign in, so it holds no passwords or email addresses. A licence is not an account: it holds only what the Licences row describes.',
    ],
    [
      'Analytics',
      'This page uses Cloudflare Web Analytics, a cookieless measurement service. It records the page viewed, the referring link, browser and operating system, approximate country and page load timings. It sets no cookies and writes nothing to your device. Visitor IP addresses are used to derive country and are not stored by the service. The connector endpoint at /mcp does not load the beacon. Tool calls are counted only as described above.',
    ],
    [
      'Third party sharing',
      "We do not sell personal information. Regulatory records are answered by paid call or under a licence. This page loads no third party fonts, no advertising and no cross site trackers. The only third party request it makes is the analytics beacon described above. A paid call's payment authorization goes to Coinbase's x402 facilitator, which verifies it and settles the transfer on the Base network, where the transfer is public. The query is never sent to it.",
    ],
    [
      'Retention',
      "Regulatory records and their revision history are retained indefinitely, because the historical record is the point of the service. Daily totals per tool are retained to report usage. Payment claims are deleted once they expire. Licence records and their daily counts are kept for invoicing and audit. Like everything in the database, a deleted row stays in Cloudflare D1's point-in-time recovery for up to 30 days, where only the service can restore it. Request parameters are not retained.",
    ],
    [
      'Infrastructure',
      "Hosted on Cloudflare Workers and D1, with Cloudflare Web Analytics on this page. The Worker keeps no request logs: it logs errors and the collection summary, never a caller's address or query. Cloudflare processes requests as an infrastructure provider and as an analytics processor under its own terms. Paid calls settle through Coinbase's x402 facilitator under its own terms.",
    ],
    ['Contact', 'bsibeth@dap.solutions'],
  ],
};

/** The DAP Agent Payments page, named wherever the price is. */
const AGENT_PAYMENTS_URL = 'https://dap.solutions/solutions/systems/agent-payments/';

/** Escape anything interpolated into markup. Registry text is ours, but a
 *  page that trusts its inputs teaches the next person to do the same. */
function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Coverage, grouped by jurisdiction, straight from the registry. */
function coverageMarkup() {
  const active = enabledSources();
  const byJurisdiction = new Map();
  for (const source of active) {
    if (!byJurisdiction.has(source.jurisdiction)) byJurisdiction.set(source.jurisdiction, []);
    byJurisdiction.get(source.jurisdiction).push(source);
  }

  const blocks = [...byJurisdiction.keys()]
    .sort()
    .map((code) => {
      const rows = byJurisdiction
        .get(code)
        .map(
          (s) =>
            `<li><span class="reg">${esc(s.regulator)}</span> <span class="feed">${esc(s.name)}</span></li>`
        )
        .join('');
      return `<div class="jur">
            <h3>${esc(JURISDICTIONS[code] || code)}</h3>
            <ul class="feeds">${rows}</ul>
          </div>`;
    })
    .join('');

  const disabled = SOURCES.filter((s) => !s.enabled);
  const notMonitored = disabled.length
    ? `<p class="note">Not monitored: ${disabled
        .map((s) => `${esc(s.regulator)} (${esc(JURISDICTIONS[s.jurisdiction] || s.jurisdiction)})`)
        .join(', ')}. These are listed rather than quietly omitted, because an absence of results is only meaningful if you know what is being watched.</p>`
    : '';

  return `<div class="jurs">${blocks}</div>${notMonitored}`;
}

/**
 * The price, from the live settings. While the paid tier is off the page says
 * no payment is asked, because none is: a price the connector does not charge
 * is a claim it cannot support.
 *
 * @param {{ status: string, price?: string, networkLabel?: string }} pricing
 */
function priceMarkup(pricing) {
  const licence = `<p id="licence">Institutions can take a licence instead: one agreement, one invoice, and a key for your agents, with no crypto wallet. Write to <a href="mailto:bsibeth@dap.solutions">bsibeth@dap.solutions</a>.</p>`;
  if (!isPriced(pricing)) {
    return `<p>The paid tier is off, so no tool and no call asks for payment, including the JSON API.</p>\n${licence}`;
  }
  return `<p>Every call to the three data tools costs ${esc(pricing.price)} in USDC on ${esc(pricing.networkLabel)}, from the first call, paid with x402 through <a href="${AGENT_PAYMENTS_URL}">DAP Agent Payments</a>. A call that fails is never charged. list_coverage is not priced.</p>
${licence}
<p>Agents that call HTTP rather than MCP can use the JSON API at /api, at the same price. It is described at <a href="/openapi.json">/openapi.json</a>, and in plain text, with the terms and prices, at <a href="/llms.txt">/llms.txt</a>.</p>`;
}

function privacyMarkup() {
  const rows = PRIVACY.rows
    .map(([term, text]) => {
      const body = term === 'Contact' ? `<a href="mailto:${esc(text)}">${esc(text)}</a>` : esc(text);
      return `  <dt>${esc(term)}</dt>\n  <dd>${body}</dd>`;
    })
    .join('\n');
  return `<p>${esc(PRIVACY.intro)}</p>\n<dl>\n${rows}\n</dl>`;
}

/** The brand face, Inter, self hosted: the page makes no third party font request. */
const FONT_FACES = `@font-face{font-family:"Inter";src:url("/fonts/2027/Inter-Regular.woff2") format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:"Inter";src:url("/fonts/2027/Inter-Medium.woff2") format("woff2");font-weight:500;font-display:swap}
@font-face{font-family:"Inter Display";src:url("/fonts/2027/InterDisplay-Medium.woff2") format("woff2");font-weight:500;font-display:swap}`;

/** DAP 2027 colours (the kit's guidelines). Red is the line's alone: never a fill, never words. */
const TOKENS = `:root{--white:#FFFFFF;--ink:#181819;--muted:#626165;--hairline:#D9D8D9;--red:#D8412F;--sans:"Inter",Arial,sans-serif;--display:"Inter Display","Inter",Arial,sans-serif;--ease:cubic-bezier(.16,1,.3,1)}`;

/** The DAP lockup for a white ground, linking home. A supplied kit file, never redrawn. */
const LOGO = '<a class="logo" href="https://dap.solutions"><img src="/brand/2027/dap-logo-horizontal-light.svg" width="200" height="35" alt="DAP, Dartmouth Advisory Partners"></a>';

/**
 * The page a person gets when they paste the connector URL into a browser
 * instead of into Claude.
 *
 * Served only for a GET whose Accept ranks text/html above the protocol types,
 * so no MCP client can reach it. It exists because the honest protocol answer,
 * a JSON-RPC error saying SSE is not supported, reads as a broken service to
 * the one audience most likely to see it.
 *
 * Self contained rather than sharing the landing page's stylesheet: this is a
 * dead end page, and coupling it to the main sheet would mean every future
 * landing page change has to be re-checked here. It shares only the fonts and
 * colour tokens, which are the brand, not the layout. The DAP lockup carries
 * this view's one red line, so nothing else here is red.
 *
 * @param {string} origin the request origin, so the URL shown is the one the
 *   visitor actually reached and will actually work
 */
export function renderConnectorNotice(origin) {
  const mcpUrl = `${origin}/mcp`;
  let host = origin;
  try {
    host = new URL(origin).host;
  } catch {
    // An unparseable origin is not worth failing a page over.
  }

  return `<!doctype html>
<html lang="en-CA">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DAP Bellwether, connector endpoint</title>
<meta name="robots" content="noindex">
<meta name="theme-color" content="#FFFFFF">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32.png">
<style>
${FONT_FACES}
${TOKENS}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--white);color:var(--ink);font-family:var(--sans);font-size:17px;line-height:1.5}
a{color:inherit;text-underline-offset:.2em;text-decoration-thickness:1px}
a:focus-visible{outline:2px solid var(--ink);outline-offset:4px}
.wrap{max-width:46rem;margin:0 auto;padding:40px 24px 64px}
.logo{display:inline-block}
.logo img{display:block;width:200px;height:auto}
.meta{color:var(--muted);margin:72px 0 0}
h1{font-family:var(--display);font-weight:500;font-size:clamp(34px,5vw,52px);line-height:1.06;letter-spacing:-.036em;margin:12px 0 0;text-wrap:balance}
.lede{margin:20px 0 0;max-width:34rem;color:var(--muted)}
.connector{margin:40px 0 0;border-top:1px solid var(--hairline);border-bottom:1px solid var(--hairline);padding:20px 0}
.connector .meta{margin:0 0 4px}
.url{font-weight:500;font-size:20px;word-break:break-all;margin:0;user-select:all}
ol{margin:28px 0 0;padding-left:1.2rem;max-width:34rem}
li{margin:0 0 8px}
.note{margin:20px 0 0;max-width:34rem;color:var(--muted)}
footer{margin-top:56px;padding-top:20px;border-top:1px solid var(--hairline);color:var(--muted)}
</style>
</head>
<body>
<div class="wrap">
${LOGO}
<p class="meta">DAP Bellwether</p>
<h1>This is a connector endpoint, not a web page</h1>
<p class="lede">Paste this address into Claude as a custom connector. Nothing is broken: there is simply nothing here for a browser to show.</p>

<div class="connector">
  <p class="meta">Connector URL</p>
  <p class="url">${esc(mcpUrl)}</p>
</div>
<ol>
${SETUP_STEPS.map((step) => `  <li>${esc(step)}</li>`).join('\n')}
</ol>
<p class="note">Nothing to sign in to. Adding a connector does not switch it on by itself, so the last step matters.</p>

<footer>
  <p>What it covers and what it costs: <a href="${esc(origin)}/">${esc(host)}</a></p>
</footer>
</div>
</body>
</html>
`;
}

/**
 * @param {string} origin the request origin, so the page advertises the host
 *   it was actually reached on rather than a hardcoded one
 * @param {object} [pricing] pricingSummary() of the live settings; off when absent
 * @param {{ scene: string, detail: string } | null} [picture] renderPicture() of the record; null when it cannot be read
 */
export function renderLanding(origin, pricing = { status: 'off' }, picture = null) {
  const mcpUrl = `${origin}/mcp`;
  const feedCount = enabledSources().length;
  const title = esc(TITLE);
  const description = esc(describe(pricing));
  const on = isPriced(pricing);
  const priced = on ? ' The three data tools are priced from the first call: a client that cannot pay with x402 gets the price, not an answer.' : '';

  return `<!doctype html>
<html lang="en-CA">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
<meta name="theme-color" content="#FFFFFF">
<link rel="canonical" href="${esc(CANONICAL_URL)}">

<meta property="og:type" content="website">
<meta property="og:site_name" content="DAP Bellwether">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:url" content="${esc(CANONICAL_URL)}">
<meta property="og:image" content="${esc(origin)}${CARD}">
<meta property="og:image:type" content="image/jpeg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(CARD_ALT)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${description}">
<meta name="twitter:image" content="${esc(origin)}${CARD}">
<meta name="twitter:image:alt" content="${esc(CARD_ALT)}">
${dataBlock(pageData({ home: CANONICAL_URL, description: describe(pricing), price: on ? pricing.price : null }))}

<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="16x16" href="/icons/favicon-16.png">
<link rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32.png">
<link rel="icon" type="image/png" sizes="48x48" href="/icons/favicon-48.png">
<link rel="icon" type="image/png" sizes="192x192" href="/icons/favicon-192.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<link rel="preload" as="font" type="font/woff2" href="/fonts/2027/InterDisplay-Medium.woff2" crossorigin>

<style>
${FONT_FACES}
${TOKENS}
${STYLE}</style>
</head>
<body>

<header class="wrap top"><p>Bellwether</p><nav aria-label="On this page"><a href="#tools">What it answers</a><a href="#coverage">Coverage</a><a href="#price">Price</a><a href="#add">Connect</a></nav></header>

<main>
${film({ say: OPENING, title: HEADLINE, lede: lede(), links: LINKS, scene: picture ? picture.scene : '', beats: beats(pricing) })}

<section class="more" aria-label="The detail"><div class="wrap">
${row('How it works', `<p>Bellwether goes to each regulator's own public feed several times a day. It works from the source, not from news coverage or someone else's summary.</p><p>Each publication becomes one record: the regulator, the jurisdiction, the title, the date and a link back to the original. Canada, the US, the UK and the EU all come out in the same shape, so one question can cover all four.</p><p>Some regulators limit how their words may be reused. For those, Bellwether gives the title, the date and the link, and sends you to the regulator for the text.</p><p>The coverage tool shows when each feed was last collected, so you can tell a quiet regulator from a feed that has stopped.</p>`, 'how')}
${row(`The ${feedCount} feeds it watches`, `${coverageMarkup()}<p class="note">This list comes from the live source registry. Coverage begins when Bellwether first collected each source. It is not a complete historical archive, and the tools say so, rather than let an absence of results look like an absence of regulation.</p>`, 'coverage')}
${picture ? row('The record, month by month', picture.detail, 'record') : ''}
${row('When a regulator changes its words', `<p>Regulators revise what they have already published. A summary can be rewritten, or a title corrected, under the same link.</p><p>Bellwether compares each publication with the one it already holds. When the words differ, it records the new version and keeps the old one, with the time it saw each.</p><p>So you can answer a question that is hard to answer later: what did this say on the day we relied on it?</p><p>It records what the feed said. It does not judge whether a change matters. That call stays with your team.</p><p><strong>An example.</strong> ${esc(EXAMPLE.title)}. The headline stayed. The summary in the SEC's own feed changed overnight, and both are on record.</p>${EXAMPLE.versions.map(([day, text]) => `<div><h3>${esc(day)}</h3><p class="note">${esc(text)}</p></div>`).join('')}<p><a href="${esc(EXAMPLE.url)}">Read the release at sec.gov</a></p>`, 'change')}
${row('What you can ask it', `<p><strong>Compliance.</strong> Start the week with everything new from the regulators you answer to, each with its source.</p><p><strong>Legal.</strong> Check whether a release has changed since you last cited it, and read both versions.</p><p><strong>Risk and investment teams.</strong> Ask about one topic across four jurisdictions, in one question.</p><p><strong>AI agents.</strong> Call it inside a longer job, and get records with links that a person can check.</p><p>You ask in your own words. Your assistant chooses the tool, and the answer comes from the record, not from the model's memory.</p><p>It has four tools, and all four only read. Nothing you ask can change the record.</p><ul class="asks"><li><strong>search_regulatory_changes</strong><span>A topic, a regulator or a window</span></li><li><strong>recent_regulatory_changes</strong><span>What is new everywhere</span></li><li><strong>get_regulatory_change</strong><span>One record and every version</span></li><li><strong>list_coverage</strong><span>Who is watched, and how fresh</span></li></ul><p class="muted">Check list_coverage before you conclude that nothing was published. It shows what is watched and how fresh each feed is.</p>`, 'tools')}
${row('Price and licences', `${on ? `<p>Your agent asks. Bellwether replies with the price. The agent signs a payment from its own wallet and asks again. The answer is released once the payment settles.</p><p>There is no account to open, no subscription and no minimum. You pay for the calls you make.</p><p>An assistant with no way to pay sees the price instead of an answer. An institution can use a licence key and be billed by invoice.</p>` : ''}${priceMarkup(pricing)}`, 'price')}
${row('Connect it', `<div class="connect"><p class="url">${esc(mcpUrl)}</p><button type="button" class="copy" hidden>Copy</button></div><p>Point any MCP client at this address. To add it to Claude:</p><ol class="steps">${SETUP_STEPS.map((step) => `<li>${esc(step)}</li>`).join('')}</ol><p class="muted">Nothing to sign in to. Adding a connector does not switch it on by itself, so the last step matters. Some Claude plans allow only one custom connector. On Team and Enterprise plans, an owner adds it for the organization first.${priced}</p><p class="muted">Agents connect over streamable HTTP. It is listed in the official MCP Registry as solutions.dap/bellwether.</p>`, 'add')}
${row('Who built it', `<p>Dartmouth Advisory Partners builds systems like this for compliance, risk and investment teams. Results as a service, not software as a service. Work that is quoted in quarters elsewhere gets delivered here in weeks, and often in days.</p>
    <p>Bellwether went from a question to a deployed public service in under forty minutes. <a href="https://github.com/bsibeth234/dap-bellwether">The source is public under the MIT licence.</a></p>`, 'about')}
${row('Privacy', privacyMarkup(), 'privacy')}
</div></section>
</main>

<footer>
  <div class="wrap end"><span class="tail" aria-hidden="true"></span><a class="mark" href="https://dap.solutions"><img src="/brand/2027/dap-mark-light.svg" width="186" height="72" alt="DAP, Dartmouth Advisory Partners"></a></div>
  <div class="wrap small"><p>This is a public information service. It is not legal or compliance advice.</p><p>Dartmouth Advisory Partners, Toronto</p></div>
</footer>
<span class="line" aria-hidden="true"></span>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
