// KAN-67: weekly insert lists. Pure helpers: route codes, delivery weeks, and cleaning up a list read from a paper or
// edited by the owner. The paper (SSM Oy) prints the route code as "Piiri 28_26606"; the route's name carries it in
// brackets, "Isoarontie [28-26606]". The delivery window is Tue 18:00 – Thu 23:00 Helsinki time (see kd_window_* in
// database.js).

// "28_26606", " 28 - 26606 " -> "28-26606"; '' when there is nothing
const normCode = s => String(s ?? '').trim().toUpperCase().replace(/\s*[_\-–—]\s*/g, '-').replace(/\s+/g, '');

// the code in brackets in a route's name, or null
const routeCode = name => { const m = /\[([^\]]+)\]/.exec(String(name ?? '')); return m ? normCode(m[1]) || null : null; };

// Route names have a fixed form, "Name [route code]" (e.g. "Kortela [28-28401]"), so a paper finds its route. Returns the
// tidied name ("Kortela  [28_28401] " -> "Kortela [28-28401]"), or null when the name is not in that form.
const ROUTE_NAME_FORMAT = 'Use the form Name [route code], e.g. Kortela [28-28401]';
function routeName(name) {
  const m = /^(.*?\S)\s*\[\s*(\d+)\s*[-_]\s*(\d+)\s*\]$/.exec(String(name ?? '').trim());
  return m ? `${m[1].replace(/\s+/g, ' ')} [${m[2]}-${m[3]}]` : null;
}

// "9.12.2026" (or 2026-12-09) -> "2026-12-09", null when it is not a real date
function parseDate(s) {
  const t = String(s ?? '').trim();
  let m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(t), y, mo, d;
  if (m) [d, mo, y] = [+m[1], +m[2], +m[3]];
  else if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t))) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

// ISO year and week of a calendar date "2026-12-09"
function isoWeek(date) {
  const d = new Date(`${date}T00:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7;                       // Monday 0
  d.setUTCDate(d.getUTCDate() - day + 3);                    // the Thursday of that week decides the year
  const iso_year = d.getUTCFullYear();
  const jan4 = new Date(Date.UTC(iso_year, 0, 4));
  return { iso_year, iso_week: 1 + Math.round(((d - jan4) / 864e5 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7) };
}

// the date in Helsinki ("2026-12-09") and its hour, for a moment in time
function helsinki(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Helsinki', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(now).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), weekday: p.weekday };
}

// The delivery week a list belongs to: the week of the paper's distribution date, otherwise the week being delivered
// now, or the next one once this week's window has closed (Thu 23:00 onwards).
function deliveryWeek(distributionDate, now = new Date()) {
  if (distributionDate) return isoWeek(distributionDate);
  const h = helsinki(now);
  const closed = ['Fri', 'Sat', 'Sun'].includes(h.weekday) || (h.weekday === 'Thu' && h.hour >= 23);
  if (!closed) return isoWeek(h.date);
  const next = new Date(`${h.date}T12:00:00Z`); next.setUTCDate(next.getUTCDate() + 7);
  return isoWeek(next.toISOString().slice(0, 10));
}

// "2026-50" -> { iso_year, iso_week }, or null
const parseWeek = s => { const m = /^(\d{4})-(\d{1,2})$/.exec(String(s ?? '')); return m && +m[2] >= 1 && +m[2] <= 53 ? { iso_year: +m[1], iso_week: +m[2] } : null; };

const text = (v, max) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s ? s.slice(0, max) : null; };
const count = v => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isInteger(n) && n >= 0 && n < 1e6 ? n : null; };

// one list's fields, as read from the paper or sent by the owner, trimmed to what is stored. Rows without a product go.
function cleanList(d = {}) {
  return {
    route_code: normCode(d.route_code) || null,
    distribution_date: parseDate(d.distribution_date),
    recipient_name: text(d.recipient_name, 200),
    recipient_address: text(d.recipient_address, 300),
    employee_no: text(d.employee_no, 50),
    area_class: text(d.area_class, 50),
    total_products: count(d.total_products),
    items: (Array.isArray(d.items) ? d.items : []).slice(0, 100).map(i => ({
      product: text(i?.product, 200), weight_g: count(i?.weight_g), pcs: count(i?.pcs),
      full_bundles: count(i?.full_bundles), single_pcs: count(i?.single_pcs),
    })).filter(i => i.product),
  };
}

// Claude Sonnet 5.5: $2 per million input tokens, $10 per million output tokens
const costUsd = (usage = {}) => ((usage.input_tokens || 0) * 2 + (usage.output_tokens || 0) * 10) / 1e6;

module.exports = { normCode, routeCode, routeName, ROUTE_NAME_FORMAT, parseDate, isoWeek, deliveryWeek, parseWeek, cleanList, costUsd };
