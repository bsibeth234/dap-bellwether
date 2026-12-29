# Mutants: Bellwether

Each mutant edits one payment or analytics branch of the change of 4 November 2026 (Use when descriptions, a Bazaar listing on every price, one Analytics Engine data point per answered call) of 25 December 2026 (priced from the first call, B25 to B28) of 28 December 2026 (the regulator watch, B29 to B48) or of 29 December 2026 (the watch by card, B49 to B68) and must Deny: npm test must fail with the edit applied. A copy with no edit passes first. Run: `node scripts/mutants/run.mjs`.

| Mutant | Defect | Result | First failing tests |
| --- | --- | --- | --- |
| B1 | a tool description without its price: the MCP line stops after the job | Deny | every tool description opens with Use when, then the job, then the price, under 300 characters, with no dash |
| B2 | a priced API endpoint described without its price in its 402 | Deny | each priced API endpoint describes itself in its 402 with a Use when line and the price, as the OpenAPI file does |
| B3 | the Bazaar input schema dropped from every priced API route | Deny | every priced API route carries a Bazaar listing whose example its own schema accepts, as the facilitator checks |
| B4 | the MCP example arguments dropped from every metered tool | Deny | every metered MCP tool carries a Bazaar listing with example arguments its input schema accepts, and an example answer |
| B5 | the MCP example answer dropped from every metered tool | Deny | every metered MCP tool carries a Bazaar listing with example arguments its input schema accepts, and an example answer |
| B6 | the allowed values of an enum left out of the query schema | Deny | every priced API route carries a Bazaar listing whose example its own schema accepts, as the facilitator checks |
| B7 | an integer parameter listed as any string, with no digit pattern | Deny | every priced API route carries a Bazaar listing whose example its own schema accepts, as the facilitator checks |
| B8 | an example call the endpoint refuses with 400 instead of pricing | Deny | each priced API endpoint describes itself in its 402 with a Use when line and the price, as the OpenAPI file does; every priced API route carries a Bazaar listing whose example its own schema accepts, as the facilitator checks |
| B9 | a 402 challenge counted as a paid API call in analytics | Deny | one data point per answered API call: challenged, paid, refused, licensed, free; the payer only as a hash; fuzz: no data point ever holds a wallet address, a query or a licence key |
| B10 | the paying wallet written to analytics as it is | Deny | one data point per answered API call: challenged, paid, refused, licensed, free; the payer only as a hash; fuzz: no data point ever holds a wallet address, a query or a licence key |
| B11 | revenue counted on a refused API call | Deny | one data point per answered API call: challenged, paid, refused, licensed, free; the payer only as a hash; fuzz: no data point ever holds a wallet address, a query or a licence key |
| B12 | a licensed MCP call recorded as paid | Deny | one data point per answered tools/call: challenged, paid, refused, licensed, and free where nothing is priced; fuzz: no data point ever holds a wallet address, a query or a licence key |
| B13 | a licensed API call recorded as paid | Deny | one data point per answered API call: challenged, paid, refused, licensed, free; the payer only as a hash; fuzz: no data point ever holds a wallet address, a query or a licence key |
| B14 | the analytics write throwing into the answer | Deny | without the binding nothing is written and nothing fails, and a write that throws never touches an answer |
| B15 | a paid MCP call not recorded in analytics | Deny | one data point per answered tools/call: challenged, paid, refused, licensed, and free where nothing is priced |
| B16 | the payer hashed without the shared prefix, so no surface can match it | Deny | one data point per answered API call: challenged, paid, refused, licensed, free; the payer only as a hash; one data point per answered tools/call: challenged, paid, refused, licensed, and free where nothing is priced |
| B17 | the query written into the tool name of an API data point | Deny | one data point per answered API call: challenged, paid, refused, licensed, free; the payer only as a hash; fuzz: no data point ever holds a wallet address, a query or a licence key |
| B18 | a free API call with the paid tier off recorded as refused | Deny | one data point per answered API call: challenged, paid, refused, licensed, free; the payer only as a hash |
| B19 | a free MCP call the tool refused recorded as free | Deny | one data point per answered tools/call: challenged, paid, refused, licensed, and free where nothing is priced |
| B20 | the price asked of an unpaid MCP call not recorded | Deny | one data point per answered tools/call: challenged, paid, refused, licensed, and free where nothing is priced; fuzz: no data point ever holds a wallet address, a query or a licence key |
| B21 | a call that sends a payment without the id treated as a price probe, so the payment reaches the gate | Deny | a payment sent without the id is refused before verification, and never charged |
| B22 | a bare call to /api/change refused with 400, so a directory never sees its price | Deny | every spelling of a priced path is priced through the Worker, never answered unpaid; a bare call to an endpoint with a required parameter gets the price, as a directory probes it |
| B23 | a licensed bare call answered with no id instead of refused | Deny | a bare call with a licence key, or with the paid tier off, is refused: there is no price to show |
| B24 | the workers.dev fallback served the open robots.txt, so a second copy can be indexed | Deny | robots.txt is open on the custom domain and closed on the workers.dev fallback |
| B25 | a wrong payment setting answers the data tools unpaid, as it did before 25 December 2026 | Deny | a wrong payment setting refuses every priced call, says why, and never answers one unpaid |
| B26 | the first call of a caller is answered with no payment | Deny | every metered MCP tool carries a Bazaar listing with example arguments its input schema accepts, and an example answer; the live check passes against the Worker this code builds, with the production settings |
| B27 | the coverage tool says it is free again | Deny | every tool description opens with Use when, then the job, then the price, under 300 characters, with no dash; no setting and no description names an allowance |
| B28 | the scheduled run leaves a day of the old address counts behind | Deny | the scheduled run deletes every row the old daily allowance left, whatever its day; the scheduled run purges them alongside the ingest |
| B29 | the watch cron falls through and collects every regulator every ten minutes | Deny | the two crons in wrangler.toml are the ones the Worker tells apart, and each does only its own job; a watch run that fails is logged and breaks nothing |
| B30 | a watch is sold for ten cents | Deny | every address offers one dollar by card beside the x402 price, and every offer is its own; a card payment buys one watch, charged once, with receipts from both sides |
| B31 | a watch is sold on a regulator whose last check failed | Deny | a webhook that does not answer, or a regulator off sale, charges nothing and keeps the payment good; a regulator is sold only while its last check is complete and recent |
| B32 | a webhook is taken without being proven | Deny | a webhook is proven before anything is charged |
| B33 | a watch stays open after its payment is refused | Deny | a payment that is refused at settlement leaves no watch |
| B34 | a payment nobody confirmed is recorded as a sale | Deny | when the payment service never answers, the buyer keeps the watch and it is not counted as a sale; the sales report runs, and keeps an unconfirmed payment apart from a sale |
| B35 | an alert carries text a source does not let us repeat | Deny | a source we may only link to is alerted with its title and link, never its text |
| B36 | a watch is alerted to everything published before it was bought | Deny | a watch hears of each new and amended publication once, and only its own regulator and period; a publication collected but not yet recorded when the watch is bought is still an alert |
| B37 | a webhook's redirect is followed to an address that was never proven | Deny | a webhook is proven before anything is charged; a source we may only link to is alerted with its title and link, never its text |
| B38 | a watch is sold although its receipts cannot be signed | Deny | nothing is sold on a key that cannot sign, or before the tables exist |
| B39 | a feed that never comes back keeps a watch open for ever | Deny | a feed that never comes back adds at most thirty days, then the watch ends; one watch hears its alerts in order, the end last, however slowly they are signed or answered |
| B40 | two overlapping runs send the same alert | Deny | every alert is signed, carries its id, and is sent once however many runs overlap; two runs that pick up the same alert at the same moment send it once |
| B41 | a buyer's webhook is kept after the watch is over | Deny | a watch ends on its day with a signed summary, sends its last alert, and forgets the webhook |
| B42 | the documents name the watch before it is listed | Deny | the OpenAPI document matches the router, and is served; with no Stripe settings no card is offered, taken or named |
| B43 | every address carries a Bazaar listing, so the Bazaar sends buyers to another listing's address | Deny | once listed, each document names its own address, and only the Bazaar address carries a Bazaar listing |
| B44 | a check that missed a feed counts as complete | Deny | a day with no complete check adds a day, and a day with one does not |
| B45 | a payment sent with a licence key is taken | Deny | two payments at once, a licence key, a GET and an empty order are refused uncharged; a licence key does not buy a watch, a paid GET is refused, and neither is charged |
| B46 | an outage is reported again every hour | Deny | a failed feed is signed as a miss, the watch is warned once, and told when it is back |
| B47 | every regulator is collected hourly although no watch can be sold | Deny | collection is hourly only while the watch is on, and every sixth hour while it is off |
| B48 | a buyer with many checks is not told there are more | Deny | a buyer can read every check, a page at a time, and misses none |
| B49 | a card is asked ten dollars | Deny | every address offers one dollar by card beside the x402 price, and every offer is its own; a card payment buys one watch, charged once, with receipts from both sides |
| B50 | a card price the buyer has changed is taken as ours | Deny | a price that was changed, expired, or is not ours buys nothing; an Authorization that is not a payment is refused or ignored, and nothing breaks |
| B51 | a card price is still paid after it has expired | Deny | a price that was changed, expired, or is not ours buys nothing |
| B52 | a card price for one regulator buys another | Deny | a price that was changed, expired, or is not ours buys nothing |
| B53 | one card price is paid by two cards | Deny | one price is paid once: a second card cannot use it, and two at once charge one; a webhook that does not answer, or a regulator off sale, charges nothing and keeps the payment good |
| B54 | each new try of a charge can charge the card again | Deny | an answer lost on the way back is asked for again, and the card is charged once; an unconfirmed watch is removed only when Stripe says the card was declined |
| B55 | a declined card keeps its watch | Deny | a declined card leaves no watch, is not told why, and can be followed by another card; an unconfirmed watch is removed only when Stripe says the card was declined |
| B56 | a charge with no clear answer is treated as no charge | Deny | when Stripe never gives a clear answer the buyer keeps the watch, and sending it again settles it; an unconfirmed watch is removed only when Stripe says the card was declined |
| B57 | a test key sells real watches for nothing | Deny | a wrong Stripe setting stops cards alone, and says so without showing the key |
| B58 | a token Stripe says cannot pay goes on to the webhook and the charge | Deny | a token that cannot pay is refused before the webhook is called or anything is written |
| B59 | a settled card sale is marked down by a later answer | Deny | a sale once settled is never marked down by a later, less certain answer |
| B60 | a watch that may be paid for is removed on an unclear refusal | Deny | an unconfirmed watch is removed only when Stripe says the card was declined |
| B61 | a card payment refused before any charge cannot be sent again | Deny | a webhook that does not answer, or a regulator off sale, charges nothing and keeps the payment good |
| B62 | a payment waiting on a person is left to go through later | Deny | a declined card leaves no watch, is not told why, and can be followed by another card |
| B63 | one card payment sent twice is counted as two sales | Deny | the same card payment sent again is the same watch and never a second charge |
| B64 | Stripe is given the id that reads the watch | Deny | a card payment buys one watch, charged once, with receipts from both sides |
| B65 | the live check passes any card price | Deny | the live check fails a card price that is not one real dollar |
| B66 | a card payment Stripe has not finished is counted as a sale | Deny | a payment Stripe has not finished runs the watch and is not counted as a sale |
| B67 | anything after spt_ is put into an address at Stripe | Deny | an Authorization that is not a payment is refused or ignored, and nothing breaks |
| B68 | a key refused after a try that may have charged is treated as no charge | Deny | when Stripe refuses our key or is too busy, nothing is sold and the same payment works later |

All 68 Deny.
