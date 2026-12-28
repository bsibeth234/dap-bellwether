/**
 * Runs the watches: records each check, raises alerts, adds a day for a missed one, ends a watch, and sends.
 *
 * On its own cron every ten minutes, apart from the ingest, which it never touches: it reads what the
 * ingest wrote. So nothing here can slow or break collection, and an alert that could not be delivered is
 * tried again within minutes rather than at the next collection.
 *
 * Every write can be repeated. An event's id is built from what happened, a check is keyed by its run, and
 * a watch remembers the last day it was judged on, so a run that stops half way is finished by the next.
 */

import { getSourceHealth } from './db.js';
import { signReceipt } from './receipts.js';
import { enabledSources, sourceById } from './sources.js';
import { CHECK_HOURS, MAX_ADDED_DAYS, watchState } from './watch-config.js';
import { eventsQuery, renderEvent } from './watch.js';
import { deliver } from './webhooks.js';

const DAY_MS = 86400000;
/** The wait after each failed attempt. When they run out the alert stays on the pick up page. */
const RETRY_MS = [10, 60, 360, 1440].map((minutes) => minutes * 60000);
const MAX_ATTEMPTS = RETRY_MS.length + 1;
const SENDS_PER_RUN = 100;
/** Watches sent to side by side. A Worker holds six connections at once. */
const WATCHES_AT_ONCE = 5;
/** Alerts are kept this long after a watch ends. The watch itself is the record of a sale and stays. */
const KEEP_EVENTS_DAYS = 90;
const BATCH = 50;

const iso = (ms) => new Date(ms).toISOString();
const feedNames = (ids) => ids.map((id) => (sourceById(id) || { name: id }).name);

/** Whether an event is pushed or held for pick up. */
const PUSH = "CASE WHEN w.webhook IS NULL THEN 'none' ELSE 'due' END";
/** A watch a check speaks for: running, on this regulator, and bought before the check finished. */
const OPEN = "w.status = 'active' AND w.regulator = ? AND w.created_at < ?";
/** A check is incomplete for a watch when any feed it was sold on was not collected, including one since retired. */
const INCOMPLETE = 'EXISTS (SELECT 1 FROM json_each(w.feeds) f WHERE f.value NOT IN (SELECT value FROM json_each(?)))';

async function inBatches(db, statements) {
  for (let i = 0; i < statements.length; i += BATCH) await db.batch(statements.slice(i, i + BATCH));
}

/**
 * Signs a record of the last collection run for every regulator, and raises what it means for each watch:
 * one alert per change, one when its checks start being missed and one when they are complete again. An
 * outage is told once, not every hour; every missed check in it is still signed and on record. One
 * transaction, so a check is never on record without its alerts.
 *
 * @returns {Promise<boolean>} whether there was a new run to record
 */
async function recordRun(db, jwk, nowMs) {
  const run = await db.prepare('SELECT started_at, finished_at FROM ingest_runs ORDER BY started_at DESC LIMIT 1').first();
  if (!run) return false;
  const { results: last } = await db.prepare('SELECT regulator, MAX(checked_at) AS at FROM watch_checks GROUP BY regulator').all();
  if (last.some((row) => row.at >= run.finished_at)) return false;
  const previous = Object.fromEntries(last.map((row) => [row.regulator, row.at]));

  const health = await getSourceHealth(db);
  const { results: counted } = await db
    .prepare(
      `SELECT c.regulator, SUM(r.revision = 1) AS added, SUM(r.revision > 1) AS amended
         FROM change_revisions r JOIN changes c ON c.id = r.change_id
        WHERE r.observed_at >= ? AND r.observed_at <= ? GROUP BY c.regulator`
    )
    .bind(run.started_at, run.finished_at)
    .all();
  const counts = Object.fromEntries(counted.map((row) => [row.regulator, row]));

  const byRegulator = new Map();
  for (const source of enabledSources()) {
    if (!byRegulator.has(source.regulator)) byRegulator.set(source.regulator, { ok: [], failed: [] });
    const collected = (health[source.id] || {}).last_ok_at;
    byRegulator.get(source.regulator)[collected && collected >= run.started_at ? 'ok' : 'failed'].push(source.id);
  }

  const at = iso(nowMs);
  const statements = [];
  for (const [regulator, feeds] of byRegulator) {
    const status = feeds.failed.length === 0 ? 'ok' : 'missed';
    const found = counts[regulator] || { added: 0, amended: 0 };
    const receipt = await signReceipt(
      jwk,
      'watch.check',
      {
        regulator,
        checked_at: run.finished_at,
        previous_check_at: previous[regulator] || null,
        status,
        feeds_checked: feedNames(feeds.ok),
        feeds_missed: feedNames(feeds.failed),
        new_publications: found.added,
        amended_publications: found.amended,
      },
      nowMs
    );
    const okFeeds = JSON.stringify(feeds.ok);
    statements.push(
      db
        .prepare('INSERT OR IGNORE INTO watch_checks (regulator, checked_at, status, ok_feeds, failed_feeds, receipt) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(regulator, run.finished_at, status, okFeeds, JSON.stringify(feeds.failed), receipt),
      db
        .prepare(
          `INSERT OR IGNORE INTO watch_events (id, watch_id, kind, created_at, detail, delivery, next_attempt_at)
           SELECT w.id || ':missed:' || ?, w.id, 'check_missed', ?, ?, ${PUSH}, ?
             FROM watches w WHERE ${OPEN} AND w.down_since IS NULL AND ${INCOMPLETE}`
        )
        .bind(run.finished_at, at, JSON.stringify({ checked_at: run.finished_at, receipt }), nowMs, regulator, run.finished_at, okFeeds),
      db
        .prepare(
          `INSERT OR IGNORE INTO watch_events (id, watch_id, kind, created_at, detail, delivery, next_attempt_at)
           SELECT w.id || ':restored:' || ?, w.id, 'check_restored', ?,
                  json_object('checked_at', ?, 'missed_since', w.down_since, 'receipt', ?), ${PUSH}, ?
             FROM watches w WHERE ${OPEN} AND w.down_since IS NOT NULL AND NOT ${INCOMPLETE}`
        )
        .bind(run.finished_at, at, run.finished_at, receipt, nowMs, regulator, run.finished_at, okFeeds),
      db
        .prepare(`UPDATE watches AS w SET down_since = CASE WHEN ${INCOMPLETE} THEN COALESCE(w.down_since, ?) ELSE NULL END WHERE ${OPEN}`)
        .bind(okFeeds, run.finished_at, regulator, run.finished_at)
    );
  }
  statements.push(
    db
      .prepare(
        `INSERT OR IGNORE INTO watch_events (id, watch_id, kind, created_at, change_id, change_revision, delivery, next_attempt_at)
         SELECT w.id || ':' || r.change_id || ':' || r.revision, w.id, 'change', ?, r.change_id, r.revision,
                ${PUSH}, ?
           FROM watches w
           JOIN changes c ON c.regulator = w.regulator AND c.source_id IN (SELECT value FROM json_each(w.feeds))
           JOIN change_revisions r ON r.change_id = c.id
          WHERE w.status = 'active' AND r.observed_at > w.baseline_at`
      )
      .bind(at, nowMs)
  );
  await db.batch(statements);
  return true;
}

/**
 * Collection itself has stopped: no run has finished for longer than one cycle and an hour. Each watch is
 * told, as for any other missed check, because a buyer reading silence as "nothing changed" is the one
 * failure that matters.
 */
async function raiseSilence(db, jwk, nowMs) {
  const { at: last } = await db.prepare('SELECT MAX(checked_at) AS at FROM watch_checks').first();
  if (!last || nowMs - Date.parse(last) <= (CHECK_HOURS + 1) * 3600000) return;
  const { results: watched } = await db
    .prepare("SELECT DISTINCT regulator FROM watches WHERE status = 'active' AND down_since IS NULL")
    .all();
  const at = iso(nowMs);
  const statements = [];
  for (const { regulator } of watched) {
    const receipt = await signReceipt(jwk, 'watch.check', { regulator, checked_at: null, previous_check_at: last, status: 'missed' }, nowMs);
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO watch_events (id, watch_id, kind, created_at, detail, delivery, next_attempt_at)
           SELECT w.id || ':silent:' || ?, w.id, 'check_missed', ?, ?, ${PUSH}, ?
             FROM watches w WHERE w.status = 'active' AND w.down_since IS NULL AND w.regulator = ?`
        )
        .bind(last, at, JSON.stringify({ checked_at: null, previous_check_at: last, receipt }), nowMs, regulator),
      db.prepare("UPDATE watches SET down_since = ? WHERE status = 'active' AND down_since IS NULL AND regulator = ?").bind(at, regulator)
    );
  }
  if (statements.length > 0) await db.batch(statements);
}

/** Whether a check collected every feed a watch was sold on. */
function complete(check, feeds) {
  return feeds.every((id) => check.ok.includes(id));
}

/**
 * Judges every whole day a watch has finished: a day with no complete check is missed and adds a day.
 * A watch that has reached its end is closed with a signed summary.
 */
async function judge(db, jwk, nowMs) {
  const { results: watches } = await db.prepare("SELECT * FROM watches WHERE status = 'active' ORDER BY id").all();
  if (watches.length === 0) return;
  const oldest = watches.reduce((min, w) => (w.created_at < min ? w.created_at : min), watches[0].created_at);
  const { results: rows } = await db
    .prepare(
      `SELECT regulator, checked_at, ok_feeds FROM watch_checks
        WHERE checked_at >= ? AND regulator IN (SELECT regulator FROM watches WHERE status = 'active') ORDER BY checked_at`
    )
    .bind(oldest)
    .all();
  const checks = rows.map((r) => ({ regulator: r.regulator, at: Date.parse(r.checked_at), ok: JSON.parse(r.ok_feeds) }));

  const at = iso(nowMs);
  const statements = [];
  for (const w of watches) {
    const feeds = JSON.parse(w.feeds);
    const start = Date.parse(w.created_at);
    const mine = checks.filter((c) => c.regulator === w.regulator && c.at >= start);
    let ends = Date.parse(w.ends_at);
    let { days_judged: judged, missed_days: missed, added_days: added } = w;
    const push = w.webhook ? 'due' : 'none';
    for (; start + (judged + 1) * DAY_MS <= nowMs && start + judged * DAY_MS < ends; judged += 1) {
      const from = start + judged * DAY_MS;
      if (mine.some((c) => c.at >= from && c.at < from + DAY_MS && complete(c, feeds))) continue;
      missed += 1;
      if (added >= MAX_ADDED_DAYS) continue;
      added += 1;
      ends += DAY_MS;
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO watch_events (id, watch_id, kind, created_at, detail, delivery, next_attempt_at)
             VALUES (?, ?, 'day_added', ?, ?, ?, ?)`
          )
          .bind(`${w.id}:day:${judged}`, w.id, at, JSON.stringify({ day_missed: iso(from), ends_at: iso(ends) }), push, nowMs)
      );
    }
    const over = nowMs >= ends && start + judged * DAY_MS >= ends;
    let summary = null;
    if (over) {
      const { alerts } = await db.prepare("SELECT COUNT(*) AS alerts FROM watch_events WHERE watch_id = ? AND kind = 'change'").bind(w.id).first();
      summary = await signReceipt(
        jwk,
        'watch.summary',
        {
          watch_id: w.id,
          regulator: w.regulator,
          starts_at: w.created_at,
          ended_at: iso(ends),
          checks_complete: mine.filter((c) => complete(c, feeds)).length,
          checks_missed: mine.filter((c) => !complete(c, feeds)).length,
          days_missed: missed,
          days_added: added,
          changes_alerted: alerts,
        },
        nowMs
      );
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO watch_events (id, watch_id, kind, created_at, delivery, next_attempt_at)
             VALUES (?, ?, 'ended', ?, ?, ?)`
          )
          .bind(`${w.id}:ended`, w.id, at, push, nowMs)
      );
    }
    if (over || judged !== w.days_judged) {
      statements.push(
        db
          .prepare('UPDATE watches SET days_judged = ?, missed_days = ?, added_days = ?, ends_at = ?, status = ?, summary = ?, ended_at = ? WHERE id = ?')
          .bind(judged, missed, added, iso(ends), over ? 'ended' : 'active', summary, over ? at : null, w.id)
      );
    }
  }
  await inBatches(db, statements);
}

/** Removes the webhook of a watch that is over and has nothing left to send, and alerts past their time. */
async function tidy(db, nowMs) {
  await db.batch([
    db.prepare(
      `UPDATE watches SET webhook = NULL
        WHERE status = 'ended' AND webhook IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM watch_events e WHERE e.watch_id = watches.id AND e.delivery = 'due')`
    ),
    db
      .prepare("DELETE FROM watch_events WHERE watch_id IN (SELECT id FROM watches WHERE status = 'ended' AND ended_at < ?)")
      .bind(iso(nowMs - KEEP_EVENTS_DAYS * DAY_MS)),
  ]);
}

async function sendOne(db, jwk, due, nowMs, send) {
  // Taken before it is sent, with the next attempt already booked: two runs cannot send the same attempt,
  // and a run that stops here is picked up at that time.
  const wait = RETRY_MS[Math.min(due.attempts, RETRY_MS.length - 1)];
  const taken = await db
    .prepare("UPDATE watch_events SET attempts = attempts + 1, next_attempt_at = ? WHERE id = ? AND delivery = 'due' AND attempts = ? RETURNING id")
    .bind(nowMs + wait, due.id, due.attempts)
    .first();
  if (!taken) return 'taken';
  const row = await db.prepare(eventsQuery('WHERE e.id = ?')).bind(due.id).first();
  const watch = await db.prepare('SELECT * FROM watches WHERE id = ?').bind(due.watch_id).first();
  if (!row || !watch || !watch.webhook) return 'taken';
  const event = renderEvent(row, watch);
  const outcome = await deliver(watch.webhook, { event, receipt: await signReceipt(jwk, 'watch.alert', { event }, nowMs) }, due.id, send);
  if (outcome === 'gone') {
    await db.batch([
      db.prepare("UPDATE watch_events SET delivery = 'failed' WHERE watch_id = ? AND delivery = 'due'").bind(due.watch_id),
      db.prepare('UPDATE watches SET webhook = NULL WHERE id = ?').bind(due.watch_id),
    ]);
  } else if (outcome === 'sent' || due.attempts + 1 >= MAX_ATTEMPTS) {
    await db.prepare('UPDATE watch_events SET delivery = ? WHERE id = ?').bind(outcome === 'sent' ? 'sent' : 'failed', due.id).run();
  }
  return outcome;
}

/**
 * Sends what is due. Each watch gets its alerts one at a time, in order, with the end last. An address that
 * does not take one is left alone until the next run, so a dead one cannot hold the others up.
 */
async function sendDue(db, jwk, nowMs, send) {
  const { results: due } = await db
    .prepare(
      `SELECT id, watch_id, attempts FROM watch_events WHERE delivery = 'due' AND next_attempt_at <= ?
        ORDER BY created_at, kind = 'ended', id LIMIT ?`
    )
    .bind(nowMs, SENDS_PER_RUN)
    .all();
  const byWatch = new Map();
  for (const event of due) byWatch.set(event.watch_id, [...(byWatch.get(event.watch_id) || []), event]);
  let sent = 0;
  const sendAll = async (events) => {
    for (const event of events) {
      try {
        if ((await sendOne(db, jwk, event, nowMs, send)) !== 'sent') return;
        sent += 1;
      } catch (err) {
        console.error(`Bellwether alert was not sent: ${err && err.message ? err.message : String(err)}`);
      }
    }
  };
  const queues = [...byWatch.values()];
  for (let i = 0; i < queues.length; i += WATCHES_AT_ONCE) await Promise.all(queues.slice(i, i + WATCHES_AT_ONCE).map(sendAll));
  return { due: due.length, sent };
}

/**
 * One run. With the watch off it does nothing and reads nothing.
 *
 * @param {object} env
 * @param {{ now?: () => number, fetch?: typeof fetch }} [overrides]  tests only
 */
export async function runWatches(env, overrides = {}) {
  const state = watchState(env);
  if (state.status !== 'on') return null;
  const nowMs = (overrides.now || Date.now)();
  const recorded = await recordRun(env.DB, state.jwk, nowMs);
  if (recorded) {
    await judge(env.DB, state.jwk, nowMs);
    await tidy(env.DB, nowMs);
  } else {
    await raiseSilence(env.DB, state.jwk, nowMs);
  }
  return { recorded, ...(await sendDue(env.DB, state.jwk, nowMs, overrides.fetch || fetch)) };
}
