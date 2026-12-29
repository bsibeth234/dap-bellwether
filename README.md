# DAP Bellwether

A regulatory change feed for financial regulators in Canada, the United States, the United Kingdom and the European Union, delivered as an MCP connector.

Agents pay per call, from the first call. Institutions can take a licence, billed by invoice.

Built and maintained by [Dartmouth Advisory Partners](https://dap.solutions), Toronto.

## What it does

Bellwether collects what financial regulators publish, normalises it into one record shape, and serves it to any MCP client as a set of read-only tools. It holds prior state, so it can tell you that a document was amended after publication and what the earlier text said. That is the difference between detecting change and displaying a list.

Coverage begins from when the service first collected each source. It is not a complete historical archive, and the tools say so rather than letting an absence of results look like an absence of regulation.

This is a public information service. It is not legal or compliance advice.

## Using it

Add the server as a custom connector in Claude:

```
https://bellwether.dap.solutions/mcp
```

1. In Claude, open Customize, then Connectors.
2. Click the plus button next to Connectors and choose add custom connector.
3. Give it a name, paste the URL above, and click Add.
4. In a chat, click the plus button, hover Connectors, and toggle it on.

There is nothing to authenticate and nothing to configure. Adding a connector does not switch it on by itself, so the last step matters. Claude's entry plan allows one custom connector, which is one reason a Connectors Directory listing is worth pursuing. Claude cannot pay with x402, so its calls to the three data tools are answered with the price, not with records; `list_coverage` answers. No submission has been made yet. On Team and Enterprise plans an owner adds it for the organization first.

The Worker also answers on `https://dap-bellwether.dap-solutions.workers.dev/mcp`, which is kept enabled as a fallback and serves an identical response. Hand out the `bellwether.dap.solutions` address.

### Tools

| Tool | What it answers |
| --- | --- |
| `search_regulatory_changes` | What has a regulator published on this topic, or in this window |
| `recent_regulatory_changes` | What is new across all regulators |
| `get_regulatory_change` | Full record, plus every revision observed since first collection |
| `list_coverage` | What is monitored, and how fresh each source is |

All four are read-only. There is no write surface.

Each tool's description, which is what an agent reads before it calls, opens with when to use the tool, then says what it does, then the price, in under 300 characters, for example: "Use when you have a record id and need to know whether the publication was amended and what changed. Returns the record in full with every revision observed since first collection. $0.01 USDC on Base per call via x402. A call that fails is never charged." The lines live in `src/descriptions.js`, which the tool list, the price list and the OpenAPI file all read; what an agent needs to build a call is in each tool's input schema.

### Price

The three data tools cost $0.01 a call in USDC on Base, from the first call, with [x402](https://x402.org) through [DAP Agent Payments](https://dap.solutions/solutions/systems/agent-payments/). `list_coverage`, `initialize` and `tools/list` are not priced.

An agent that cannot pay gets a payment required result with the price. A call that fails is never charged. An answer is released only once its payment has been sent to the chain, one payment buys one answer however many Worker instances it reaches, and a payment may stay valid for at most an hour. Nothing is counted per caller.

The paid tier is off until it is switched on (see Deploying), which is how a copy run by someone else behaves: while it is off, no call asks for payment. The landing page, `/health` and the MCP `instructions` all say which state is live.

### JSON API

The same records as JSON over HTTPS GET, for agents and systems that do not speak MCP. Described in OpenAPI 3.1 at `https://bellwether.dap.solutions/openapi.json`, and in plain text at `https://bellwether.dap.solutions/llms.txt`.

| Endpoint | Price |
| --- | --- |
| `GET /api/search?query=&jurisdiction=&regulator=&category=&since=&until=&limit=` | $0.01 from the first call |
| `GET /api/recent?jurisdiction=&days=&limit=` | $0.01 from the first call |
| `GET /api/change?id=` | $0.01 from the first call |
| `GET /api/coverage` | Not priced |

The price is asked from the first call, as on `/mcp`. That is also what lets x402 directories such as Coinbase's Bazaar list it, since they index an endpoint by calling it and expecting the price. A request with an unknown parameter or a bad value is refused with 400 before any payment is asked for. A record that does not exist answers 404 and is never charged. `since` and `until` are compared as UTC times: a year, a month or a date alone covers that whole period, a time may use `T` or a space, and a time without a zone is UTC. A date the regulator did not publish is `null`, never our collection time. The record id is a query parameter so it never reaches the payment facilitator, which sees the path only.

Every priced endpoint's 402, and every payment required result from a data tool on `/mcp`, carries an x402 Bazaar listing: an example call that the endpoint answers with the price, its parameters field by field (as strings on the API, with what is required, the values an enum takes, integers as digits), and an example answer with a small schema, so a directory can list the call and an agent can build a valid one before it pays. `/.well-known/x402` names all three priced endpoints. The listing is the same for every caller and holds nothing a caller sent. The examples are in `src/bazaar-examples.json`, written by `npm run build:bazaar`, which runs the real ingest, API and tools over records in the test D1 database and cuts each answer to its first record; the file says where its records came from and when. The copy here was built from the test regulator the tests use, a made up source at example.test. To list real publications instead, run `npm run build:bazaar -- --feeds` on a machine that can reach the regulators, then `npm test`, before deploying.

### Institutional licences

Institutions can take a licence instead of paying per call: one agreement, one invoice, and a key for their agents, with no crypto wallet. One DAP licence also covers the Compute Market Tracker at `dap.solutions/compute/`. Licences live in their own D1 database, `dap-licences` (`licences.sql`), which both Workers bind as `LICENCES` and nothing else binds; the tracker counts its calls under endpoint names starting `compute:`, so one usage report covers both, and neither Worker can reach the other's records. The key (`dapk_` and 43 characters) is sent as `Authorization: Bearer <key>` or `X-API-Key: <key>` on `/mcp` and `/api`. A licensed call skips x402, and each answered call to a data tool or data endpoint adds one to the licence's daily count, which is what the invoice reads. On `/mcp` and the priced `/api` endpoints, an unknown or revoked key answers 401 rather than falling back to payment, so a licensee finds out at once; `/api/coverage`, which is not priced, does not read keys. A key in any other shape, or two different keys, is refused the same way. A licensee may batch MCP calls while the paid tier is off, as anyone may, if every call in the batch carries a string or number id of its own; the batch's counts are written in one transaction before it is released. Any other `Authorization` header is ignored. Every licensed answer is counted before it is released; if the count cannot be written, the answer is withheld with 503. Keys are for the licensee's own servers and agents: the browser preflight does not allow these headers.

## Coverage

Canada: OSFI, OSC.
United States: SEC (press releases, and proposed and final rules through the Federal Register), CFTC.
United Kingdom: FCA.
European Union: ESMA, EBA.

The live list is always what `list_coverage` returns, since a source that fails verification is disabled rather than shown.

Verified against the live web on 2026-07-24. Three regulators are deliberately absent:

- **CIRO** returns 403 to automated clients at every address, including the site root, so there is nothing to collect.
- **TPR** publishes no RSS feed.
- **EIOPA** publishes no RSS feed.

They are listed as not monitored rather than quietly omitted, because the point of `list_coverage` is that an absence of results can be trusted to mean an absence of publications.

Two limits worth knowing:

- **ESMA publishes no date on its items.** Those records are ordered by when Bellwether first collected them, and every result says so in place of a date rather than showing a collection date where a publication date belongs. Their first appearance is a burst of items all collected the same day.
- **The United Kingdom rests on the FCA alone.** If that feed breaks, the jurisdiction goes dark, and `list_coverage` will show it.

### Source limits

Some regulators' terms restrict commercial reuse. Records from OSFI, the OSC, the FCA and FINRA answer with title, date and link, so the regulator's own page remains the place to read them. FINRA collection is paused. ESMA material is available free of charge on the ESMA website.

Use of the API and connector is under the [DAP API terms](https://dap.solutions/terms/api/).

## Architecture

```
cron (hourly *) -> ingest -> normalise -> hash -> D1
                                                  |
                              MCP tools <---------+
                              watches   <---------+  cron (every 10 min), when on

* While the regulator watch is off, only every sixth hour collects.
```

A scheduled job pulls each feed, normalises RSS 2.0, RSS 1.0 (RDF) and Atom into one record shape, hashes the content, and writes to D1. The MCP tools read only from D1 and never call a regulator during a user request.

That separation is deliberate. If the tools fetched regulators on demand, then every outage, rate limit or retired feed would become a broken connector in front of a user, and there would be no prior state to compare against, so nothing could actually be detected as a change.

Sources are isolated during ingest. One regulator failing is recorded against that source and reported through `list_coverage`; the rest of the run continues.

### Notes on choices

- **No auth.** The entire surface is public regulatory material. There is nothing here to protect and nothing a user can damage, and skipping OAuth removes the largest source of directory review friction.
- **Metering by address, not by account.** An account would mean a sign in, which MCP hosts handle differently and many agents cannot do at all. A daily count per network address keeps the connector keyless, and x402 lets an agent pay per call without signing up for anything.
- **D1 rather than Postgres.** The store lives inside the same Worker with no external credentials and no egress. For a public read-only surface, fewer moving parts wins.
- **The MCP layer is written directly against JSON-RPC.** The reference SDK's HTTP transport expects a Node request and response pair, and the Workers path around it wants Durable Objects for session state. A read-only server has no session state worth keeping, so the stateless JSON mode the specification already permits is simpler and has less to break.
- **Keyword search is `LIKE`, not FTS5.** At the volumes these feeds produce, `LIKE` with the jurisdiction and date indexes is comfortably fast, and it avoids keeping an FTS index in sync through revisions. Worth revisiting if the corpus grows an order of magnitude.

## Deploying

```bash
npm install
npm test                     # 199 tests, no network required (Node 22.5 or later)
npm run verify:sources       # confirms every feed endpoint is live, requires network
```

`verify:sources` must pass before the first deploy, and again after any change to the registry. It checks that each feed resolves, parses, carries recent items and carries dates. The last two matter more than they sound: the first sweep of this registry produced two passes that were false, an SEC feed answering 200 while frozen since 2023 and an FCA feed returning twenty items with no parseable date between them. Both would have shipped as healthy coverage against a check that only asked whether a document arrived.

Anything that fails is corrected or set to `enabled: false`. Feeds that are legitimately sparse or legitimately undated carry an explicit flag on the registry entry, so the exception is recorded and reported on every run rather than the threshold being lowered for everyone.

Then:

```bash
npx wrangler d1 create bellwether        # paste database_id into wrangler.toml
npm run db:migrate                       # applies schema.sql to the remote D1
npx wrangler deploy
npx wrangler d1 execute bellwether --remote --command "SELECT COUNT(*) FROM changes"
```

The first ingest runs on the next cron tick. To trigger one immediately against the deployed database rather than waiting up to six hours:

```bash
npx wrangler dev --remote --test-scheduled     # then, in another shell:
curl "http://localhost:8790/__scheduled?cron=0+*/6+*+*+*"
```

Use `--remote` rather than plain `wrangler dev`. Local `workerd` cannot reach every regulator: OSFI and CFTC both fail there with a header-independent connection error while succeeding from Cloudflare's network, so a local run will under-report coverage and tell you a source is broken when it is not.

### Deploy on merge

Production deploys from GitHub Actions, `.github/workflows/deploy.yml`, the same shape as dap-solutions-site's pipeline. Nobody runs `wrangler deploy` by hand any more.

| When | Job | What it does |
| --- | --- | --- |
| Every pull request and push | `test` | `npm ci`, `npm run build:bazaar -- --feeds`, `npm test`, a bundle check. No secret, no Cloudflare call. |
| Push to `main`, tests green | `deploy` | Reads the version live now (the rollback target), checks the examples the test job built come from real publications, then `wrangler deploy`, tagged with the commit. |
| After the deploy | `live-check` | `node scripts/live-check.mjs https://bellwether.dap.solutions`: `/llms.txt` is 200 `text/plain`, `/openapi.json` is 200, and a bare `GET /api/search` is 402 asking 10000 on `eip155:8453` to the DAP wallet, the challenge recorded on 1 November 2026. A bare `GET /api/watch` is 404 while the regulator watch is off, or 402 asking 1000000. Retries for two minutes while the edge catches up. |
| The live check fails | `live-check` | `wrangler rollback` to the version read before the deploy, then the run fails with an error naming it. |

- One production deploy and its live check run at a time. A later push to `main` waits; it is never cancelled.
- The token is the Actions secret `CLOUDFLARE_API_TOKEN`, on the wrangler steps of `deploy` and `live-check` only. `CLOUDFLARE_ACCOUNT_ID` is read the same way if it exists. Without it wrangler finds the account from the token; if it cannot, `deploy` stops at its first, read-only step and nothing is deployed.
- A deliberate change to the price, network or wallet must change `EXPECTED` (or `EXPECTED_WATCH`) in `scripts/live-check.mjs` in the same pull request, or the live check will roll it back.
- `test/pipeline.test.mjs` holds the workflow to its rules: actions pinned to commits, read-only permissions, secrets only on wrangler steps, deploys only on `main` after the tests.

Roll back by hand, from a clone with wrangler logged in, to the version before the current one:

```bash
npx wrangler rollback --message "Roll back by hand"
```

Or name a version from the run summary, or from the Worker's Deployments tab in the Cloudflare dashboard:

```bash
npx wrangler rollback <version-id> --message "Roll back by hand"
```

### The paid tier

The payment code in `src/x402/` is the DAP Agent Payments library, vendored unchanged from the Foundry payment edge (`src/x402/VENDORED.md` records the source and the hash of every file). Bellwether wraps it in `src/payments.js`, and `src/pricing.js` decides from the settings whether the tier is on.

It is off until `X402_PAY_TO` is set. Switching it on is settings, not code, and one script does it in order, checking each step:

```bash
bash scripts/switch-on.sh      # tests, CDP key check, tables, secrets (wallet last), deploy, /health, paywall
```

It asks for the receiving wallet and a Coinbase CDP API key, checks the key with the facilitator before storing anything, and ends by proving the paywall from the machine it runs on: the first call asks for one cent. By hand, the same steps are:

```bash
npm run db:migrate                                     # adds payment_claims and tool_usage_daily
openssl rand -hex 32 | npx wrangler secret put ALLOWANCE_KEY   # hashes payment claims; the name is from the old allowance
npx wrangler secret put CDP_API_KEY_ID                 # a Coinbase Developer Platform API key
npx wrangler secret put CDP_API_KEY_SECRET
npx wrangler secret put X402_PAY_TO                    # the wallet that receives USDC; this one switches it on
curl -s https://bellwether.dap.solutions/health        # payments.status should read "on"
```

`X402_NETWORKS` (Base mainnet, `eip155:8453`) is a plain setting in `wrangler.toml`. A setting that is present but wrong fails closed: the data tools and the priced API answer 503, nothing is charged, and `/health` names the problem. A tier switched on before the migration reports `degraded` on `/health`, because a payment's claim could not be kept, so a paid call is refused. Deleting `X402_PAY_TO` switches it off again, and then no call asks for payment.

Known gap, shared with the Foundry edge because it is library code: if the facilitator does not answer a settlement within 30 seconds, the caller is told to resend the same payment, and a resend after the transfer has in fact landed is refused rather than answered. Fix it in dap-foundry and copy it across.

Usage, with no caller attached:

```bash
npx wrangler d1 execute bellwether --remote --command "SELECT * FROM tool_usage_daily ORDER BY day DESC, calls DESC"
```

Each answered call on `/api` and each answered `tools/call` on `/mcp` also writes one Workers Analytics Engine data point to the dataset `dap_agent_calls` (binding `AGENT_CALLS`, `src/agent-events.js`), in the layout the Foundry edge and the Compute Market Tracker write, so one weekly report sums all three (dap-solutions-site, `workers/agent-report`): the tool, the outcome (paid, licensed, no price, challenged, refused or error; the values are in that file), the amount, the status, the network and, for a paid call, a one way hash of the paying wallet. Never the query, an address or a key.

Mutation tests on the payment and analytics branches: `node scripts/mutants/run.mjs` runs each mutant in `scripts/mutants/` against a passing copy and writes `scripts/mutants/REPORT.md`; every one must Deny.

`test/runtime.test.mjs` runs a whole watch on workerd with a real D1 database, through the Miniflare that wrangler installs: collection, sale, alerts, an outage and the end. It is skipped where Miniflare is missing, and fails there in CI.

### The regulator watch

One payment of $1.00 watches one regulator for 30 days. While the watch is on, every regulator is collected every hour, so an alert follows a publication by about an hour at most. The buyer is told what was published or amended, is warned when checks are missed and told when they are back, and gets signed receipts for the purchase, every check, every alert and the end.

```
POST /api/watch  {"regulator":"SEC","webhook":"https://..."}     webhook is optional
      |
      order checked -> price (402) -> payment verified -> webhook proven -> settled -> receipt
      |
every 10 min   read the last collection run -> sign the check -> alerts -> push, or hold for pick up
      |
GET /api/watch/status?id=wch_...     everything recorded, not priced
```

| What happens | What the buyer gets |
| --- | --- |
| Something is published or amended | An alert, once, with the record as `/api/change` would show it |
| A feed cannot be collected | One warning, within about ten minutes of the run, and one notice when it is back. Every missed check in between is signed and on record |
| Collection stops altogether | The same warning, an hour after a check was due |
| A whole day has no complete check | A day is added to the watch, up to 30. No refunds: no wallet key is held here to make one |
| The webhook does not answer | Five attempts over about a day, then the alert waits for pick up. A 410 stops all pushes |
| The payment is refused at settlement | Nothing is charged and no watch is left |
| The payment service never confirms | The watch runs. The buyer may have paid, so they keep it. It is marked unconfirmed and never counted as a sale |

A pick up returns at most 500 alerts and 500 checks. When there are more it carries `next_since`: ask again with `since=` that time.

A webhook must answer a challenge before anything is charged, so nobody can buy alerts aimed at someone else's server. Receipts are JWTs signed with Ed25519 and verify against `/.well-known/jwks.json` with any standard library. The code is `src/watch.js` (the sale and the pick up), `src/watch-run.js` (the ten minute run), `src/webhooks.js`, `src/receipts.js` and `src/watch-config.js`, which holds the price, the period and the addresses.

It is off until its signing key is set, and unlisted until a second setting says otherwise:

| State | Setting | What it means |
| --- | --- | --- |
| Off | no `WATCH_SIGNING_KEY` | The addresses answer 404, the ten minute run does nothing and collection stays at every six hours |
| On, unlisted | `bash scripts/watch-on.sh` | It sells at its addresses. No document or directory names it |
| Listed | `WATCH_LISTED = "true"` in `wrangler.toml`, by pull request | llms.txt, OpenAPI, x402 discovery, the MCP instructions and the Bazaar name it |

The same watch is sold at one address per listing, so a sale shows where it came from: `/api/watch` itself, and `/api/watch/` followed by `bazaar`, `registry`, `stripe`, `llms`, `catalogue` or `search`. Only the Bazaar address carries a Bazaar listing, so the payment that gets it indexed must be made there. `npm run watch:sales` counts watches by listing and paying wallet or card.

A watch is bought over HTTPS. A licence key does not buy one, and there is no MCP tool for it: the MCP instructions give the address instead.

#### Paying by card

The same dollar can come from a card. This is for agents with a wallet that holds a person's card, such as Stripe's Link: the person approves the spend, the wallet hands the agent a shared payment token, and the token pays once. There is no card form here, and no card number reaches this service.

The price is the same 402. Beside the x402 offer it carries `WWW-Authenticate: Payment`, the Machine Payments Protocol with Stripe's charge method, and the payment comes back in `Authorization: Payment`. Each price is good for ten minutes and is paid once.

| If | Then |
| --- | --- |
| The same payment is sent again | The same watch and the same receipt. One charge, whatever happened to the first answer |
| The card is declined, or the bank wants its owner there | Nothing is charged, no watch is left, and the 402 carries a new price |
| Stripe gives no clear answer after three tries | The watch runs, marked unconfirmed, and is not counted as a sale. Sent again, the same payment settles it or, if the card was declined, removes it |
| Stripe refuses our key | Nothing is sold by card and the log says why. x402 goes on selling |

Cards are off until both settings are there, and a wrong one stops cards alone. `/health` says which, under `watch.cards`.

| Step | Command | What it does |
| --- | --- | --- |
| Try | `bash scripts/cards-try.sh` | Sells watches in Stripe's sandbox with the Worker's own code. No money, nothing live |
| Switch on | `bash scripts/cards-on.sh` | Asks Stripe whether a live key can charge, shows whose account it is, then stores `STRIPE_SECRET_KEY` and `STRIPE_PROFILE_ID` |
| Switch off | `npx wrangler secret delete STRIPE_SECRET_KEY`, then `STRIPE_PROFILE_ID` | Back to x402 alone |

Use a restricted key made for this, with leave to create payments and read shared payment tokens. Never set `STRIPE_TEST_MODE` on the live service: a test card pays nothing. A card buyer can be refunded from Stripe's dashboard, and can dispute the charge with their bank. The code is `src/mpp.js` (the protocol), `src/stripe.js` (the settings and the two calls) and `sellByCard` in `src/watch.js`, written against [Stripe's guide](https://docs.stripe.com/payments/machine/mpp) and the [published specification](https://paymentauth.org/draft-stripe-charge-00.html), with no payment library added.

### Issuing licences

Run on the Mac signed in to Cloudflare, from the repo root. The licence database is created once with `npx wrangler d1 create dap-licences`, its id goes in `wrangler.toml` here and in `workers/compute-agent/wrangler.toml` in dap-solutions-site, and `npm run db:migrate:licences` adds its two tables (it is safe to run again).

```bash
node scripts/licence.mjs issue "Example Pension Plan" --note "Master licence 2026-11"   # prints the key once
node scripts/licence.mjs list
node scripts/licence.mjs usage 2026-11        # answered calls per licence and endpoint, for the invoice
node scripts/licence.mjs revoke lic_1a2b3c4d  # the key answers 401 from then on; the record stays
node scripts/licence.mjs check                # live proof across Bellwether and the Compute Market Tracker: issue, call, revoke, expect 401
```

The key is shown once and never stored, only its SHA-256 is. Give it to the licensee over a secure channel. If it is lost, issue a new one and revoke the old. Revoking never deletes, so past usage can still be billed. Add `--local` to work on the local database. Run `check` a few seconds after a deploy of either service: straight after `wrangler deploy` it can still reach the old version at the edge.

### Verifying it works

```bash
curl https://bellwether.dap.solutions/health

curl -X POST https://bellwether.dap.solutions/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

`/health` reports record count, feeds monitored, and any feed currently failing.

Both hostnames should return byte identical output. If the custom domain fails while the workers.dev fallback answers, the problem is DNS or the certificate, not the Worker.

## Adding a regulator

Add an entry to `SOURCES` in `src/sources.js`, run `npm run verify:sources`, and deploy. Nothing else changes: the parser handles the three feed dialects, and the tools read whatever is in the store.

## Privacy policy

The connector keeps no accounts for people and no email addresses. This page counts visits without cookies or identifiers.

This section is kept word for word in step with the privacy section rendered on the landing page, from `PRIVACY` in `src/landing.js`. A test fails if they differ. Change one and change the other.

- **What is stored.** Regulatory publications retrieved from public regulator websites: title, link, summary, publication date and revision history. A daily total of calls per tool, with no caller attached, so we know what the service is used for. Each answered call also adds one record to Cloudflare Workers Analytics Engine: the tool, the outcome, the amount paid, the time and, for a paid call, a one way hash of the paying wallet or card. It never holds the query, the network address, the wallet address or the licence key. While the paid tier is on, the payment claims described below. Nothing is counted per caller. For a licensed institution, its licence record and daily counts, also described below. Nothing else a user sends is written to the database.
- **What is received.** Tool calls arrive as search parameters, for example a keyword or jurisdiction. These are used to answer the request and are not stored, logged to durable storage, or associated with any identity. A paid call also carries an x402 payment authorization, a signed USDC transfer from the caller's wallet. It is passed to the payment facilitator and not stored here. A licensed call carries the institution's key, which is checked against a stored hash and not stored itself.
- **Payment claims.** For each paid call, a keyed hash of its payment authorization is kept so one payment cannot buy two answers. A payment may stay valid for at most an hour, and its claim is deleted by the first scheduled run after it expires, so within a day. It holds no query, and without the service's key it cannot be matched to the transfer.
- **Regulator watches.** A watch, once bought, is the one thing here that remembers a buyer, and it is an exception to the rows above. It keeps the regulator, the address it was bought at, its dates, its signed receipts, a one way hash of the paying wallet or card and the payment's transaction. A transaction paid in USDC is public on Base and shows the wallet that paid. A card is charged by Stripe under its own terms: the card number never reaches this service, and Stripe is told the regulator watched and part of the watch's id. If the buyer gives a webhook address, alerts are posted to it, and it is removed once the watch is over and its last alert is sent. Alerts are deleted 90 days after a watch ends. The rest is kept as the record of the sale. Whoever holds a watch's id can read the watch, but never its webhook.
- **Licences.** An institution that takes a licence has one record: its name as written on the licence, an internal note about the agreement, when the licence was issued and revoked, and a one-way hash of its key. The key itself is never stored. Each answered call under a licence adds one to a daily count for that licence and endpoint, which is what the invoice reads. No query or address is stored with it.
- **Accounts.** There are none for people. The service has no sign in, so it holds no passwords or email addresses. A licence is not an account: it holds only what the Licences row describes.
- **Analytics.** This page uses Cloudflare Web Analytics, a cookieless measurement service. It records the page viewed, the referring link, browser and operating system, approximate country and page load timings. It sets no cookies and writes nothing to your device. Visitor IP addresses are used to derive country and are not stored by the service. The connector endpoint at /mcp does not load the beacon. Tool calls are counted only as described above.
- **Third party sharing.** We do not sell personal information. Regulatory records are answered by paid call or under a licence. This page loads no third party fonts, no advertising and no cross site trackers. The only third party request it makes is the analytics beacon described above. A paid call's payment authorization goes to Coinbase's x402 facilitator, which verifies it and settles the transfer on the Base network, where the transfer is public. The query is never sent to it. A regulator watch paid by card is charged by Stripe instead, as described above.
- **Retention.** Regulatory records and their revision history are retained indefinitely, because the historical record is the point of the service. Daily totals per tool are retained to report usage. Payment claims are deleted once they expire. Licence records and their daily counts are kept for invoicing and audit. Like everything in the database, a deleted row stays in Cloudflare D1's point-in-time recovery for up to 30 days, where only the service can restore it. Request parameters are not retained.
- **Infrastructure.** Hosted on Cloudflare Workers and D1, with Cloudflare Web Analytics on this page. The Worker keeps no request logs: it logs errors and the collection summary, never a caller's address or query. Cloudflare processes requests as an infrastructure provider and as an analytics processor under its own terms. Paid calls settle through Coinbase's x402 facilitator under its own terms.
- **Contact.** bsibeth@dap.solutions

## Licence

MIT. Use it, fork it, run your own. No lock-in.

The page's fonts (Raleway, Archivo and JetBrains Mono) are self-hosted under the SIL Open Font License, with each licence in `licences/fonts/`. The DAP logo and the Bellwether photograph are DAP brand assets, from the dap.solutions site, and are not covered by the MIT licence.
