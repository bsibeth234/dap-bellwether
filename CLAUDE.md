# DAP Bellwether

A public, read-only MCP connector serving regulatory publications from
financial regulators in Canada, the US, the UK and the EU. Agents pay per call from
the first call, institutions take a licence (Brendan, 25 December 2026: nothing at
DAP is free). A cron job ingests
feeds into Cloudflare D1 and the MCP tools read from D1. Read `README.md` for
what it does.

## Deployment record

| | |
| --- | --- |
| Canonical URL | https://bellwether.dap.solutions |
| Canonical MCP endpoint | https://bellwether.dap.solutions/mcp |
| Fallback URL | https://dap-bellwether.dap-solutions.workers.dev, kept enabled via `workers_dev = true` |
| Custom domain bound | 2026-07-25. Creates one proxied DNS record for `bellwether` in the dap.solutions zone and its certificate. No other record in the zone was touched. |
| D1 database names | `bellwether` (records, usage, payments) and `dap-licences` (licences only, `licences.sql`, shared with the Compute Market Tracker agent) |
| `dap-licences` | Created 2026-11-01 about 16:35 UTC in the Cloudflare dashboard, id `e22f1525-8bf3-43f1-a6da-89ca00a475bc`, automatic location. Both tables from `licences.sql` added from the dashboard console and checked against `sqlite_master`. |
| workers.dev subdomain | dap-solutions |
| Cron | `0 * * * *`, hourly: the ingest, which skips every hour but each sixth while the regulator watch is off (`collectsNow` in `src/index.js`), so collection stays at every six hours until the watch is switched on. Until 28 December 2026, `0 */6 * * *`. `3,13,23,33,43,53 * * * *`, every ten minutes: the regulator watches, which do nothing while the watch is off (28 December 2026) |
| First successful ingest | 2026-07-25, 10 of 10 sources, 117 records |
| Sources verified against the live web | 2026-07-24 |
| Registry name | `solutions.dap/bellwether` |
| Registry entry | https://registry.modelcontextprotocol.io, 1.0.0 published 2026-07-25; 1.1.0 published 2026-11-01T06:22:31Z ("Free for people, agents pay per call."), status active, latest |
| Signing key | `~/.config/mcp-publisher/dap-solutions-key.pem`, mode 600, outside the repo, not recoverable, also held in a password manager |
| Domain proof | TXT record at the `dap.solutions` apex, starts `v=MCPv1`. The registry re-verifies domain ownership at each login, so removing this record blocks future publishes even though it does not break the existing listing. |
| Republishing | Bump `version` in `server.json`, then `mcp-publisher login dns`, then `mcp-publisher publish`. The registry rejects a republish at the same version. |
| Paid tier | `src/pricing.js` and `src/payments.js`. $0.01 USDC on Base through x402 (DAP Agent Payments), from the first call to the three data tools (until 25 December 2026, after 50 calls per address per UTC day). Off until the secret `X402_PAY_TO` is set; `/health` reports `payments.status` as off, on, misconfigured or degraded. README, "The paid tier", has the switch-on steps. |
| JSON API and licences | `src/api.js`, `src/licences.js`, `src/openapi.js`, `scripts/licence.mjs`. `GET /api/search`, `/api/recent`, `/api/change?id=` priced from the first call ($0.01, x402, Bazaar metadata on search and recent); `/api/coverage` not priced; OpenAPI at `/openapi.json`. Licence keys (`dapk_`) on `/mcp` and `/api` skip x402 and are counted per licence per day in `licence_usage_daily` for invoicing. Licences live in their own database, `dap-licences`, bound as `LICENCES` (`npm run db:migrate:licences`); `/health` reports `licences.status`. The licence tables left in the `bellwether` database hold only the self tests run before the move and are kept, unused, as an archive. |
| Paid tier switched on | 2026-11-01 about 06:18 UTC, by Brendan running `scripts/switch-on.sh` on his Mac: CDP key checked with the facilitator, tables added, four secrets set, deploy version `61c5dd42-5ff9-4edd-af41-6eeeeec44bc1`, `/health` on, then from his Mac 50 of 50 searches free and call 51 priced at 10000 atomic USDC on Base to `0xa590d98bbee97533bd7dfed19c0a89ffeeeb1384`. Checked again from Chrome: `/health` on with 10 of 10 feeds, and the Claude connector still answers a search free. Off again: `npx wrangler secret delete X402_PAY_TO`. |
| Source limits and API terms | 2026-11-02. `linkOnly` sources (OSFI, OSC, FCA, FINRA) answer with title, date and link; their stored text is not served or searched (`servable` in `src/sources.js`). FINRA collection is paused because its terms bar commercial use, databases and robots; lift either limit only on the source's written permission. ESMA records carry the notice its legal terms require. `/mcp` and `/api` answers carry a `Link` header to https://dap.solutions/terms/api/, and the MCP instructions, notices and OpenAPI name the same page. |
| Licences shared with the Compute Market Tracker | 2026-11-01. PR 9 merged by Brendan; Bellwether deployed on `dap-licences` (version `f2702ced-969b-4918-98b3-ec73ef2cb4be`), then the compute agent (dap-solutions-site, version `2936ef7a-9b81-40da-807b-5a5c91328a23`). `node scripts/licence.mjs check` from Brendan's Mac about 16:45 UTC: 9 of 9 PASS (402 without a key and 200 with it on both APIs and both MCP endpoints, 401 after revoke on both, all four calls counted in one usage report; self test licence `lic_409b9687` revoked and kept). First paid compute API call 16:46:23 UTC, Base block 53381118, tx `0xff53100fed54287a8db328d68d33cc397d03ca1fddf8a33f2e990ad318b14cd3`. Coinbase Bazaar at 16:58 UTC lists three DAP endpoints: the Foundry day count, `bellwether.dap.solutions/api/search` and `dap.solutions/compute/api/contracts`. |
| Agent listings and analytics | 4 November 2026, PR 13. Deployed by Claude Code on Brendan's Mac at his go: Bazaar examples built from the live feeds of 9 of 9 sources, 173 tests pass, version `7fa9a540-dc91-4172-97a8-44b69d01b2b1` (rollback `25a14964-8423-4fc4-b34c-8dd1df3b00fb`); `/api/search`, `/api/recent` and `/api/change` answer 402 for 10000 on `eip155:8453` with a Bazaar listing. The DAP Agent Payments library updated to dap-foundry `3265ee8` (`gate.ts` and `mcp.ts` only, hashes in `src/x402/VENDORED.md`). Every tool description opens with Use when, then the job, then the price, under 300 characters (`src/descriptions.js`). A Bazaar listing on every price: `/api/search`, `/api/recent`, `/api/change` and the three metered MCP tools carry an example call, the input schema field by field and an example answer (`src/bazaar-examples.json`, written by `npm run build:bazaar`; the committed copy is built from the test regulator, `--feeds` builds it from the regulators). One Workers Analytics Engine data point per answered call (binding `AGENT_CALLS`, dataset `dap_agent_calls`, `src/agent-events.js`), and the privacy statement says so. 173 tests; mutants B1 to B20 all Deny (`scripts/mutants/REPORT.md`). To deploy, Brendan runs, on his Mac (the regulators' feeds are reachable there): `npm ci && npm run build:bazaar -- --feeds && npm test && npm run deploy`. `npm run deploy` refuses while the examples still come from the test regulator (`scripts/check-bazaar-examples.mjs`), so no made-up record reaches a public listing. Then he republishes `server.json` 1.2.0 with `mcp-publisher` (`mcp-publisher login dns`, then `mcp-publisher publish`). |
| Price probes and robots.txt | 7 November 2026, from the Cloudflare logs of 6 November: a directory monitor called `/api/change` bare every 30 minutes and got 400, so it never saw a price (165 of 166 calls in 24 hours), and `/robots.txt` answered 404 (125 calls). Now a bare GET (no query string, no `PAYMENT-SIGNATURE`) to a priced endpoint gets the 402 and its Bazaar listing (`isPriceProbe` in `src/api.js`); anything with parameters or a payment is still checked first, so a payment without an id is refused 400 before verification, and a licensed or unpriced bare call is refused 400. `/robots.txt` is open on the custom domain (the API stays crawlable for directories) and `Disallow: /` on workers.dev. 177 tests; mutants B21 to B24 Deny. Deploys the usual way from Brendan's Mac. |
| llms.txt | 15 November 2026, PR 15. Deployed the same day by the deploy-on-merge pipeline's first run (PR 16, main `61e5fcb`, run 43678891242), version `64d4365a-cf10-43e0-aa9a-d754fae4be7e`; its live check passed on the first attempt: `/llms.txt` 200 `text/plain; charset=utf-8`, `/openapi.json` 200, unpaid `/api/search` 402 asking 10000 on `eip155:8453` to the recorded wallet. `GET /llms.txt` answers `text/plain`: what Bellwether is, how to connect, the four tools, the API routes paid or free, the price, the allowance, the licence path, the terms, the source and the operator. Built per request by `src/llms.js` from `openApiDocument()`, `TOOLS`, `server.json` and `pricingFor(env)`, the same way `/openapi.json` is built, never written by hand. Per request, not at build time, because the allowance and whether the tier is on are runtime settings. With the tier off it states no price. `test/llms.test.mjs` fails if any price or allowance in it differs from the config. The landing page, the README and the API 404 link it next to `/openapi.json`; the 402 challenge and its `Link` header are unchanged. 185 tests. |
| Deploy on merge | 15 November 2026. `.github/workflows/deploy.yml`, the same shape as dap-solutions-site's pipeline. Job `test` on every pull request and push (`npm ci`, `npm run build:bazaar -- --feeds`, `npm test`, a bundle check; no secret). On a push to `main` after `test` passes: `deploy` reads the live version (the rollback target), checks the tested examples, then `wrangler deploy --tag <sha>`; then `live-check` runs `scripts/live-check.mjs` (`/llms.txt` 200 `text/plain`, `/openapi.json` 200, bare `GET /api/search` 402 asking 10000 on `eip155:8453` to `0xa590d98bbee97533bd7dfed19c0a89ffeeeb1384`) and on a failure runs `wrangler rollback` to that version and fails the run. One deploy at a time, never cancelled. Secret `CLOUDFLARE_API_TOKEN` (Brendan, 15 November 2026), on wrangler steps only; `CLOUDFLARE_ACCOUNT_ID` optional. Actions pinned to commits. `test/pipeline.test.mjs` and `test/live-check.test.mjs`; 199 tests. Rollback by hand: `npx wrangler rollback --message "..."`. |
| Priced from the first call | 25 December 2026 (Brendan: "Nothing at DAP is free. Every paid tool should charge from the first call."). The allowance of 50 calls per address per UTC day is gone, and with it the hashed address counts. The live check also makes one unpaid `tools/call` on `/mcp` and fails unless the first is answered with the price. No word served says free or names an allowance, but for ESMA's own notice about its own website (a test holds it). `server.json` 1.3.0: republish it after the deploy, since the registry's 1.1.0 entry still says "Free for people". It goes live back to back with dap-solutions-site pull request 270, which states the same price. 198 tests; mutants B1 to B28 all Deny. DAP's own callers need a licence key from that moment: the weekly Compute sense run (Actions secret `DAP_LICENCE_KEY`) and TIM's sensing. |
| The 2027 logo | 25 December 2026 (Brendan: "please fix all"). The DAP lockup on the landing page, the `/mcp` notice and the social card is the 2027 kit's (`brand/kit-2027` in dap-solutions-site), copied to `public/brand/2027/` and held to the kit's bytes by a test. A new folder, because assets are cached for a year at their address; the 2026 file stays at `public/brand/` for a page already open. The card is `/og.jpg?v=2027` for the same reason. Bellwether's own icon (the four lines) is the product's and did not change. |
| One version | 31 December 2026, deployed 1 January 2027 (version `f54f46ff-f5a0-44d4-8ee3-efc0227bd606`). The live server answered `initialize` with 1.0.0 while the registry listed 1.1.0. `SERVER_INFO` in `src/mcp.js` now reads `server.json` (1.3.0), held by `test/mcp.test.mjs`: bump `server.json` and both move. Deploy, then publish 1.3.0, which also takes "Free for people" out of the latest registry entry, then deploy dap-solutions-site, whose AI Catalog states the same version (`HOSTED_SERVERS`). |
| The page, redone | 1 January 2027 (Brendan: "simpler. only main facts", "slightly cinematic", "the red line somewhere somehow moving through all of these scroll screens"). White, Inter alone. It opens on "Regulators move. Your software should adapt.", which fades by itself after 3.8 s, and lands on the picture (`src/picture.js`): "See what regulators publish, and what they change." over every publication on record, one mark a day's publication, standing on the red line into DAP (Brendan, the same day: "this should be what the page initially lands on"). The opening line stays there, under the headline: he missed it when it only flashed. From there a few words fade in as the reader scrolls (`src/story.js`), and everything else is in lines that open. Its thoughts are his: it senses, it reads, it answers, for $0.01 a call. There is one red line (`.line`), placed by the script under whatever is on the screen and home into the D of DAP at the foot, a twelfth of the mark's height: never draw a second. The regulators come from the registry and the picture and its counts from the record (`publicationDays`), never typed: with no record to read, the page stands without the picture. Never write that Bellwether changes a client's software, or call it a watchdog: in finance that is the regulator. Nothing loops, and a scroll, a key or a press ends the opening at once: never add a loop without a pause control. With reduced motion or no script the opening is left out and the picture and thoughts stand one under the other. The link preview is `npm run build:og`, then `npm run build:assets`, and a new `?v=` on `CARD`. |
| Regulator watch | 28 December 2026, built and not switched on. $1.00 for 30 days on one regulator (`src/watch.js`, `src/watch-run.js`, `src/watch-config.js`, `src/receipts.js`, `src/webhooks.js`; README, "The regulator watch"). Off until the secret `WATCH_SIGNING_KEY` is set by `bash scripts/watch-on.sh`, which also adds its three tables. Unlisted until `WATCH_LISTED` is `"true"`. Switching it on also makes collection hourly. 243 tests, one of them a whole watch on workerd and D1 (`test/runtime.test.mjs`); mutants B29 to B48 all Deny. `scripts/live-check.mjs` holds its price in `EXPECTED_WATCH`. |
| What a search engine reads | 1 January 2027, `src/seo.js`. `GET /sitemap.xml` names the one indexed page, `robots.txt` names the sitemap (the workers.dev fallback has neither), and the page carries one `WebApplication` data block: its own description, the places in the source registry, the live price while calls are priced, and the firm by the `@id` dap.solutions gives it. Nothing in it is typed twice, and no rating or review goes in it unless a real one exists. `test/seo.test.mjs`. |
| Dependency triage | 15 November 2026. `npm audit` showed 6 (2 moderate, 4 high). wrangler pinned to 4.155.0 (was ^4.0.0, resolved 4.114.0), which brings miniflare 5.20261023.2-beta, undici 7.30.1 and sharp 0.35.5; ajv 8.20.0 (was 8.17.1). All dev and build only: the Worker bundle (`wrangler deploy --dry-run --metafile`) holds only zod, fast-xml-parser and strnum from npm, and was byte identical before and after. Left open: fast-xml-parser 4.5.7 (GHSA-gh4j-gqv2-49f6, XMLBuilder, never called; GHSA-474x-hrwr-fgx4, stop nodes, none configured), which the parser reads only on the cron, never from a request. Its fix is 5.x, a major change to the code that builds records, so it waits for a pull request that compares v4 and v5 output on the live feeds. |
| Dependency triage, second | 26 December 2026. `npm audit` showed 3 high and 1 moderate. wrangler pinned to 4.177.0 (was 4.155.0) and the lock refreshed inside its ranges. 0 high left. Build only: the Worker bundle (`wrangler deploy --dry-run`) is byte identical before and after, and 199 tests pass. Left open, as above: fast-xml-parser 4.5.7, moderate, whose fix is a major change. |

## The corrected endpoints

This is the durable finding. Eight of the thirteen endpoints originally in
`src/sources.js` failed when first pulled against the live web. Without this
record the next person repeats the whole verification.

| Source | Was | Now | Why |
| --- | --- | --- | --- |
| `ca-osfi-news` | `osfi-bsif.gc.ca/en/rss/news.xml` | `osfi-bsif.gc.ca/en/rss.xml` | 404. OSFI serves one site-wide feed and no news-only feed, so the entry is named "Site-wide publications" rather than claiming to be news. |
| `ca-osc-news` | `osc.ca/en/rss/news.xml` | `feeds.feedburner.com/rss_osc_headlines_en` | 404, and osc.ca returns 403 to non-browser clients. This is the address the OSC's own RSS page publishes. |
| `us-sec-proposed-rules` | `sec.gov/rss/rules/proposed.xml` | Federal Register, SEC, type PRORULE | Answered 200 and parsed while frozen since 2023-07-26. The SEC retired its rules feeds and points at the Federal Register. |
| `us-sec-final-rules` | `sec.gov/rss/rules/final.xml` | Federal Register, SEC, type RULE | 404, same reason. |
| `us-finra-notices` | `finra.org/rss/notices.xml` | `finra.org/rules-guidance/notices/rss` | 404. |

Disabled, because no collectable feed exists:

- `ca-ciro-bulletins`: CIRO returns 403 to automated clients at every address
  including the site root, under our user agent and a browser one alike.
- `uk-tpr-news`: TPR publishes no RSS. Nothing declared on the media hub or
  the site root, no address pattern resolves.
- `eu-eiopa-news`: EIOPA publishes no RSS. Nothing on the homepage, the media
  page or the Commission newsroom, and every pattern 404s including the one
  its sibling ESMA serves.

Two failures were ours rather than the regulators':

- The XML parser rejected valid documents on fast-xml-parser's default
  `maxTotalExpansions` of 1000. Regulator feeds embed escaped HTML in
  descriptions and exceed that on volume alone. ESMA died at 1002 on a valid
  50KB feed. Ceiling raised in `src/feedparser.js`.
- FCA stamps items `Thursday, July 23, 2026 - 12:05`, which `Date.parse`
  refuses, so every UK record was landing with no date. Handled in `toIso`.

## Gotchas worth knowing before you debug

- **Do not trust local `wrangler dev` for coverage.** OSFI and CFTC both fail
  in local `workerd` with a header-independent `internal error` while working
  perfectly from Cloudflare's network. Verified: 8 of 10 sources locally, 10
  of 10 from the edge. Use `wrangler dev --remote` when checking ingest.
- **`verify:sources` checks more than reachability**, deliberately. Two of the
  original five passes were false: a feed frozen for three years and a feed
  with no parseable dates. It now asserts freshness (90 days, overridable per
  source with `maxAgeDays`) and a dated-items floor (80 percent). Sources that
  are legitimately sparse or undated carry `sparse` or `datesUnavailable` so
  the exception is explicit and reported every run, rather than the threshold
  being lowered for everyone.
- **ESMA publishes no date element at all.** Its records fall back to
  collection time. `formatChange` renders that as "first collected YYYY-MM-DD,
  publication date not provided by source" rather than a bare date, and
  `searchChanges` ranks dated records above undated ones so a collection
  timestamp cannot outrank a real publication date. Do not try to recover the
  date from summary text: those summaries carry comment deadlines alongside
  publication dates, and a pattern that cannot tell them apart will eventually
  stamp a record with the wrong one. A missing date beats a wrong date.
- **The Federal Register feeds are a rolling 30 day window.** A quiet
  rulemaking month returns zero items legitimately, which is why both carry
  `sparse: true`.
- **IPv6 from at least one dev machine cannot reach the worker.** `curl` fails
  with `sslv3 alert handshake failure` over IPv6 and returns 200 over IPv4.
  This is a local network path issue, not an outage. Use `curl -4` before
  concluding the service is down.
- **`workers_dev = true` must stay above the `[[routes]]` table** in
  `wrangler.toml`. It is a top level key, and TOML assigns any key after a
  table header to that table, so putting it below makes the deploy fail
  validation. Without it, declaring a route silently disables the workers.dev
  fallback.
- **Run `npm run build:assets` after changing anything in `public/`.** A Worker
  has no filesystem, so icons, the manifest and the fonts are base64 inlined
  into the generated `src/assets.js`, which is committed. Editing `public/`
  without regenerating deploys the previous bytes and nothing complains.
- **The landing page is rendered per request, not static.** Its coverage list
  comes from the source registry, so correcting or disabling a regulator
  updates the public page automatically. Never hardcode that list: the page
  would then claim coverage the connector does not have.

- **`src/x402/` is vendored, not ours to edit here.** It is the DAP Agent
  Payments library copied byte for byte from `dap-foundry/edge/x402/src/lib`.
  `test/payments.test.mjs` fails if a file drifts from the hashes in
  `src/x402/VENDORED.md`. Change it in dap-foundry, where its own tests run,
  then copy it across and update the hashes.
- **`src/bazaar-examples.json` is generated, never edited by hand.** `npm run build:bazaar`
  rebuilds it by running the real ingest, API and tools over the test D1 database
  (add `-- --feeds` to collect the regulators' live feeds instead of the test
  regulator). The tests hold each example to its listing's schema and to the shape
  of the code's answer, so changing an answer's shape means regenerating it. The
  listing rides in every 402 header: each example stays under 4000 characters.
- **Tests load the vendored TypeScript through esbuild** (`test/register-ts.mjs`),
  not through Node's own TypeScript support. The library uses parameter
  properties, which plain type stripping refuses, and Node 26 removed the
  `--experimental-transform-types` flag that once allowed them (found on
  Brendan's Mac, 1 November 2026). Wrangler bundles the same files with
  esbuild, so tests and the Worker read one source. Node 22.5 or later.
- **A bad payment setting fails closed, since 25 December 2026.** The data
  tools and the priced API answer 503, nothing is charged, and `/health` names
  the setting, as the Foundry edge does. It failed open before. Off is
  different: with no wallet set, as in a copy run by someone else, no call asks
  for payment.
- **`ALLOWANCE_KEY` keeps its name.** It hashes payment claims. Renaming it
  would mean entering the secret again. The `allowance_counts` table stays,
  empty: the cron deletes whatever the old daily allowance left in it.
- **Claude's tool calls come from Anthropic's published outbound range,
  160.79.104.0/21.** Measured 2026-10-25 to 2026-11-01: 681 `Claude-User`
  requests from 59 addresses, at most 40 per address in the week. Claude
  cannot pay with x402, so since 25 December 2026 those calls are answered with
  the price; only `list_coverage` answers.

- **The API is priced by the gate's own price list.** `src/api.js` routes on
  the canonical path and refuses (500) any priced endpoint the gate would not
  price, so no spelling of a path can be answered unpaid. Bad parameters are
  refused with 400 before any payment is asked for.
- **A DAP key that is wrong answers 401 on `/mcp` and the priced API, it
  never falls back.** Any header
  mentioning `dapk_` is a licence attempt and must be exactly `Bearer <key>`
  or a bare `X-API-Key`; any other Authorization header is ignored and the
  call is priced as any other. A licensed answer is counted before it
  is released, or withheld with 503.
- **`dap-licences` holds the licences for all of DAP, and nothing else.**
  Bellwether and the Compute Market Tracker agent (dap-solutions-site,
  `workers/compute-agent`) both bind it as `LICENCES`; the tracker counts its
  calls as `compute:...`. Neither binds the other's own database. A change to
  `licences.sql` is a change to both services: copy it to
  `workers/compute-agent/test/fixtures/licences.sql` too. Tests keep the two
  databases apart (`new TestD1('licences.sql')`), so licence code that
  reached for `env.DB` fails there.
- **Run `licence.mjs check` a few seconds after a deploy.** Run straight
  after `wrangler deploy`, it can still reach the old version at the edge and
  fail; the second run passes. It checks both services, so run it once both
  are deployed.
- **A licensed batch needs distinct ids.** With the paid tier off a licensee
  may batch; each call that expects an answer must carry a string or number
  id no other call in the batch uses, so every answer matches one count, and
  the batch's counts go in one D1 transaction before it is released.
- **Keep record ids out of paid paths.** The gate sends the request path to
  the facilitator and strips the query, so anything a caller asked for goes
  in the query (`/api/change?id=`), never the path.
- **Production deploys from GitHub Actions, not from a Mac.** Merging to
  `main` deploys (`.github/workflows/deploy.yml`). The live check's
  expectation is written in `scripts/live-check.mjs` (`EXPECTED`), not read
  from the code, so a deploy that changes what paying agents are asked is
  rolled back. A deliberate price, network or wallet change edits `EXPECTED`
  in the same pull request. Change the workflow and `test/pipeline.test.mjs`
  together; never loosen a test to fit a workflow.
- **No Cloudflare account id is written anywhere.** Wrangler finds it from the
  token (it lists `/accounts`). If a later token cannot, the deploy job stops
  at its read-only first step: add the Actions secret `CLOUDFLARE_ACCOUNT_ID`,
  never an `account_id` guessed into `wrangler.toml`.
- **README headings: nothing may contain `## Licence` before the privacy
  section.** The privacy word-for-word test slices the README from
  `## Privacy policy` to the first `## Licence`.

- **Two crons reach `scheduled`, told apart by `event.cron`.** Only an exact match on `WATCH_CRON` runs the
  watches; anything else is the ingest. If the text in `wrangler.toml` and the constant ever differ, every
  regulator is collected every ten minutes. A test holds them together: change both.
- **The watch reads what the ingest wrote and never touches it.** It learns which feeds were collected from
  `source_health` and the last `ingest_runs` row, so it can only judge the latest run. A run it never saw
  shows as a gap in `previous_check_at`, and days are judged on any complete check in the day.
- **A watch row is written before settlement, as `unconfirmed`.** That is deliberate: if the payment
  service or this Worker stops half way, a buyer who may have been charged still has a watch. Count sales
  on `settlement`, never on rows.
- **Keep the watch signing key.** It is `~/.config/dap-bellwether/watch-signing-key.json` on the Mac that
  ran `scripts/watch-on.sh`. Receipts already issued verify only while its public half is served, so
  replacing the key breaks every earlier receipt.
- **The first Bazaar payment for the watch goes to `/api/watch/bazaar`.** The Bazaar lists whichever address
  settles a payment and carries a listing, and only that one does, once `WATCH_LISTED` is `"true"`.

## Conventions

- Never use em dashes or en dashes anywhere, including code comments and
  commit messages.
- "Gate Zero" is the only name for the build framework. Never abbreviate it.
- Canadian spelling in prose.
- Done means demonstrated. A passing build is not a working connector.
