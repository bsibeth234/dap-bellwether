-- DAP Bellwether schema (Cloudflare D1 / SQLite)
-- Apply with:
--   npx wrangler d1 execute bellwether --file=./schema.sql --remote

CREATE TABLE IF NOT EXISTS changes (
  id            TEXT PRIMARY KEY,        -- stable across runs, derived from source + guid
  source_id     TEXT NOT NULL,
  regulator     TEXT NOT NULL,
  jurisdiction  TEXT NOT NULL,           -- CA | US | UK | EU
  category      TEXT NOT NULL,           -- rules | enforcement | guidance | news
  guid          TEXT NOT NULL,           -- the feed's own identifier, kept for tracing
  title         TEXT NOT NULL,
  url           TEXT,
  summary       TEXT,
  published_at  TEXT,                    -- ISO 8601, nullable when the feed omits it
  first_seen_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  content_hash  TEXT NOT NULL,
  revision      INTEGER NOT NULL DEFAULT 1
);

-- Query paths the tools actually use: recency, jurisdiction, regulator.
CREATE INDEX IF NOT EXISTS idx_changes_published  ON changes (published_at DESC);
CREATE INDEX IF NOT EXISTS idx_changes_first_seen ON changes (first_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_changes_juris      ON changes (jurisdiction, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_changes_regulator  ON changes (regulator, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_changes_source     ON changes (source_id);

-- Prior state. This table is the difference between detecting change and
-- displaying a list. Never truncated.
CREATE TABLE IF NOT EXISTS change_revisions (
  change_id    TEXT NOT NULL,
  revision     INTEGER NOT NULL,
  observed_at  TEXT NOT NULL,
  title        TEXT,
  summary      TEXT,
  url          TEXT,
  content_hash TEXT NOT NULL,
  PRIMARY KEY (change_id, revision)
);

-- The watch reads a run's changes by when they were seen (src/watch-run.js).
CREATE INDEX IF NOT EXISTS idx_revisions_observed ON change_revisions (observed_at);

CREATE TABLE IF NOT EXISTS source_health (
  source_id            TEXT PRIMARY KEY,
  last_ok_at           TEXT,
  last_error           TEXT,
  last_error_at        TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_item_count      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ingest_runs (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at        TEXT NOT NULL,
  finished_at       TEXT NOT NULL,
  sources_attempted INTEGER NOT NULL,
  sources_ok        INTEGER NOT NULL,
  sources_failed    INTEGER NOT NULL,
  inserted          INTEGER NOT NULL,
  revised           INTEGER NOT NULL,
  unchanged         INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ingest_runs_started ON ingest_runs (started_at DESC);

-- Retired. The old daily allowance kept one row per caller per UTC day here, a
-- keyed one-way hash of the network address. Every call is priced now, so
-- nothing writes to it, and each scheduled run deletes whatever is left. The
-- table stays, empty, so that run always finds it.
CREATE TABLE IF NOT EXISTS allowance_counts (
  day    TEXT NOT NULL,                  -- YYYY-MM-DD, UTC
  caller TEXT NOT NULL,
  calls  INTEGER NOT NULL,
  PRIMARY KEY (day, caller)
) WITHOUT ROWID;

-- What the tools are actually used for: a daily total per tool and outcome,
-- with no caller attached. tool is an MCP tool name, or api:search,
-- api:recent or api:change for the JSON API, or api:watch/<listing> for the
-- regulator watch. outcome is unmetered, challenged, paid, licensed,
-- not_charged or, for a watch whose settlement was never confirmed,
-- unconfirmed; allowance on days before every call was priced.
CREATE TABLE IF NOT EXISTS tool_usage_daily (
  day     TEXT NOT NULL,                 -- YYYY-MM-DD, UTC
  tool    TEXT NOT NULL,
  outcome TEXT NOT NULL,
  calls   INTEGER NOT NULL,
  PRIMARY KEY (day, tool, outcome)
) WITHOUT ROWID;

-- Payment claims, while the paid tier is on. One row per paid call, held from
-- verification until the payment authorization expires (at most a day), so
-- one signed payment cannot buy two answers on two Worker instances. claim is
-- a SHA-256 of the gate's claim key; no wallet, nonce or query is readable.
CREATE TABLE IF NOT EXISTS payment_claims (
  claim      TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL            -- epoch milliseconds
) WITHOUT ROWID;

-- The regulator watch (src/watch.js, src/watch-run.js). One row per watch
-- sold, which is also the record of the sale. It holds the regulator, the
-- address the buyer asked us to alert (removed once the watch is over), a one
-- way hash of the paying wallet or card, and the payment's transaction: public
-- on Base for x402, a Stripe payment id for a card. payment_ref is a keyed hash
-- of the payment itself: one payment opens one watch, however many times it is
-- sent.
CREATE TABLE IF NOT EXISTS watches (
  id           TEXT PRIMARY KEY,         -- wch_ and 128 random bits: whoever holds it can read the watch
  payment_ref  TEXT NOT NULL UNIQUE,
  regulator    TEXT NOT NULL,
  feeds        TEXT NOT NULL,            -- JSON list of source ids, fixed at the sale
  listing      TEXT NOT NULL,            -- the address it was bought at
  rail         TEXT NOT NULL,            -- x402 | stripe
  amount       TEXT NOT NULL,            -- atomic USDC, 6 decimals, or US cents by card
  network      TEXT NOT NULL,            -- a CAIP-2 network | stripe | stripe:test
  settlement   TEXT NOT NULL,            -- unconfirmed | pending | settled
  tx_hash      TEXT,
  payer_hash   TEXT,
  webhook      TEXT,
  status       TEXT NOT NULL,            -- active | ended
  created_at   TEXT NOT NULL,
  baseline_at  TEXT NOT NULL,            -- the last check before the sale: anything seen after it is an alert
  ends_at      TEXT NOT NULL,
  days_judged  INTEGER NOT NULL DEFAULT 0,
  missed_days  INTEGER NOT NULL DEFAULT 0,
  added_days   INTEGER NOT NULL DEFAULT 0,
  down_since   TEXT,                     -- since when its checks have been missed, null while they are complete
  receipt      TEXT,                     -- the signed purchase receipt
  summary      TEXT,                     -- the signed summary, once ended
  ended_at     TEXT
);

CREATE INDEX IF NOT EXISTS idx_watches_status ON watches (status, regulator);

-- One signed record per regulator per collection run. Shared by every watch
-- on that regulator, so it names no buyer.
CREATE TABLE IF NOT EXISTS watch_checks (
  regulator    TEXT NOT NULL,
  checked_at   TEXT NOT NULL,            -- when the collection run finished
  status       TEXT NOT NULL,            -- ok | missed
  ok_feeds     TEXT NOT NULL,            -- JSON list of source ids that were collected
  failed_feeds TEXT NOT NULL,            -- JSON list of source ids that were not
  receipt      TEXT NOT NULL,
  PRIMARY KEY (regulator, checked_at)
) WITHOUT ROWID;

-- What each watch was told: one row per alert, whether pushed or picked up.
-- A change is held by its id and revision, never copied, so the limits on
-- what a source allows us to serve apply here too.
CREATE TABLE IF NOT EXISTS watch_events (
  id              TEXT PRIMARY KEY,      -- built from what happened, so it can be recorded only once
  watch_id        TEXT NOT NULL,
  kind            TEXT NOT NULL,         -- started | change | check_missed | check_restored | day_added | ended
  created_at      TEXT NOT NULL,
  change_id       TEXT,
  change_revision INTEGER,
  detail          TEXT,                  -- JSON, for a missed or restored check or an added day
  delivery        TEXT NOT NULL,         -- none | due | sent | failed
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER                -- epoch milliseconds
);

CREATE INDEX IF NOT EXISTS idx_watch_events_watch ON watch_events (watch_id, created_at);
CREATE INDEX IF NOT EXISTS idx_watch_events_due   ON watch_events (delivery, next_attempt_at);

-- Licences live in their own database, dap-licences, bound as LICENCES by
-- Bellwether and by the Compute Market Tracker agent: see licences.sql. The
-- licence tables this file once created in the bellwether database are left
-- in place, unused, as an archive of the self tests run before the move.
