/**
 * What the page lands on, under its headline: every publication Bellwether recorded, one mark each, standing on the day it was published, on
 * DAP's one red line, which ends in the D of DAP (the 2027 brand). It shows the whole idea at once (Brendan Sibeth,
 * 1 January 2027: "this should be what the page initially lands on").
 *
 * Drawn from the database on each request, never typed: what is not in the record is not in the picture. Counts only.
 * No title, link or text is shown, because those are what a call answers. With no record to read, the page stands
 * without the picture (renderPicture returns null) and nothing is drawn in its place.
 */

import { JURISDICTIONS } from './sources.js';

/** The day after the first collection. That first run took in each feed's backlog, which is not a day's publishing. */
export const FIRST_DAY = '2026-07-26';
/** At most this many days are drawn, so a mark stays wide enough to see. */
export const MOST_DAYS = 160;
/** On a phone, the last this many. */
const PHONE_DAYS = 66;
const DAY = 86400000;
const ORDER = ['CA', 'US', 'UK', 'EU'];
const SHORT = { CA: 'Canada', US: 'US', UK: 'UK', EU: 'EU' };

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const say = (day, options) => new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
const long = (day) => say(day, { day: 'numeric', month: 'long', year: 'numeric' });
const num = (n) => n.toLocaleString('en-CA');

/** The first day drawn. */
export const since = (now) => {
  const earliest = dayOf(now - (MOST_DAYS - 1) * DAY);
  return earliest > FIRST_DAY ? earliest : FIRST_DAY;
};

/**
 * @param {{ total: number, rows: { day: string, jurisdiction: string, later: number, n: number }[] } | null} record
 *   publicationDays() in db.js
 * @param {number} now
 * @returns {{ scene: string, detail: string } | null} the picture, and what stands behind it for a line that opens
 */
export function renderPicture(record, now = Date.now()) {
  if (!record || !record.rows.length) return null;
  const first = since(now);
  const days = [];
  for (let at = Date.parse(`${first}T00:00:00Z`); at <= now; at += DAY) days.push(dayOf(at));
  const byDay = new Map(days.map((d) => [d, []]));
  const totals = Object.fromEntries(ORDER.map((j) => [j, 0]));
  const months = new Map();
  let shown = 0;
  let later = 0;
  for (const r of record.rows) {
    if (!byDay.has(r.day) || !ORDER.includes(r.jurisdiction)) continue;
    byDay.get(r.day).push(r);
    totals[r.jurisdiction] += r.n;
    shown += r.n;
    if (r.later) later += r.n;
    const m = r.day.slice(0, 7);
    if (!months.has(m)) months.set(m, Object.fromEntries(ORDER.map((j) => [j, 0])));
    months.get(m)[r.jurisdiction] += r.n;
  }
  if (!shown) return null;

  const columns = days
    .map((d, i) => {
      const marks = byDay
        .get(d)
        .sort((a, b) => ORDER.indexOf(a.jurisdiction) - ORDER.indexOf(b.jurisdiction) || a.later - b.later)
        .map((r) => `<i class="${r.jurisdiction}${r.later ? ' later' : ''}"></i>`.repeat(r.n))
        .join('');
      return `<b${i < days.length - PHONE_DAYS ? ' class="wide"' : ''} data-d="${say(d, { day: 'numeric', month: 'long' })}" style="--i:${i}">${marks}</b>`;
    })
    .join('');
  const labels = days
    .map((d, i) => (d.endsWith('-01') && i < days.length - 8 ? `<span style="left:${((i / days.length) * 100).toFixed(2)}%">${say(d, { month: 'long' })}</span>` : ''))
    .join('');
  const choice = (id, label, n, checked = '') =>
    `<label><input type="radio" name="who" id="who-${id}" value="${id}"${checked}><span>${label} <em>${num(n)}</em></span></label>`;
  const table = [...months.keys()]
    .sort()
    .map((m) => {
      const c = months.get(m);
      const all = ORDER.reduce((n, j) => n + c[j], 0);
      return `<tr><th scope="row">${say(`${m}-01`, { month: 'long', year: 'numeric' })}</th>${ORDER.map((j) => `<td>${num(c[j])}</td>`).join('')}<td>${num(all)}</td></tr>`;
    })
    .join('');
  const summary = `${num(shown)} publications from ${long(first)} to ${long(days[days.length - 1])}: ${ORDER.map((j) => `${JURISDICTIONS[j]} ${num(totals[j])}`).join(', ')}.`;

  const scene = `<figure class="picture" aria-labelledby="picture-title">
  <div class="picture-head">
    <figcaption id="picture-title"><strong>${num(record.total)} publications held.</strong> <span>Each mark is one, on the day it came out.</span></figcaption>
    <fieldset class="who"><legend class="sr">Show marks from</legend>${choice('all', 'All', shown, ' checked')}${ORDER.map((j) => choice(j, SHORT[j], totals[j])).join('')}</fieldset>
  </div>
  <div class="field" style="--days:${days.length};--phone-days:${Math.min(days.length, PHONE_DAYS)}">
    <div class="marks" role="img" aria-label="${summary}">${columns}</div>
    <span class="rail" aria-hidden="true"></span>
    <img class="home" src="/brand/2027/dap-mark-light.svg" width="186" height="72" alt="DAP">
    <div class="months" aria-hidden="true">${labels}</div>
  </div>
  <div class="foot"><span>From ${long(first)}.${later ? ` An open mark has a later version on record: ${num(later)} so far.` : ''}</span><a href="#record">View as a table</a></div>
</figure>`;
  const detail = `<p>Each mark is a publication, from ${long(first)}, the day after Bellwether first collected.${later ? ` An open mark has a later version on record: ${num(later)} so far.` : ''} ESMA states no dates, so its marks stand on the day they were collected.</p><div class="scroll"><table><caption class="sr">Publications by month and jurisdiction</caption><thead><tr><th scope="col">Month</th>${ORDER.map((j) => `<th scope="col">${SHORT[j]}</th>`).join('')}<th scope="col">All</th></tr></thead><tbody>${table}</tbody></table></div>`;
  return { scene, detail };
}
