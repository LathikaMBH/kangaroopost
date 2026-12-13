// KAN-69: monthly payouts. Pure helpers: months, euros, grouping a month's lines by person, the CSV export.
// A line is one route delivered (kind 'delivery') or sorted ('sorting') in the month; adjustments are the owner's
// extra lines (+ bonus, - deduction); a paid month keeps the lines it was paid with.

const FIRST = { year: 2026, month: 12 };   // payouts start in December 2026

// "2026-12" -> { year, month }, or null (also before December 2026)
function parseMonth(s) {
  const m = /^(\d{4})-(\d{1,2})$/.exec(String(s ?? ''));
  if (!m) return null;
  const year = +m[1], month = +m[2];
  if (month < 1 || month > 12 || year * 12 + month < FIRST.year * 12 + FIRST.month) return null;
  return { year, month };
}

// this month in Helsinki
function thisMonth(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Helsinki', year: 'numeric', month: '2-digit' })
    .formatToParts(now).map(x => [x.type, x.value]));
  return { year: +p.year, month: +p.month };
}

// the months that have payouts, newest first: December 2026 to this month
function months(now = new Date()) {
  const out = [], t = thisMonth(now);
  for (let k = t.year * 12 + t.month - 1; k >= FIRST.year * 12 + FIRST.month - 1; k--) out.push({ year: Math.floor(k / 12), month: k % 12 + 1 });
  return out;
}
const monthKey = ({ year, month }) => `${year}-${String(month).padStart(2, '0')}`;

// euros to two decimals, as a number: 0.1 + 0.2 -> 0.3
const eur = n => Math.round((Number(n) || 0) * 100) / 100;

// "12,50" or "12.5" -> 12.5; '' / null -> null; anything else (negative where not allowed, > 100 000) -> NaN
function parseEuros(v, { negative = false } = {}) {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const s = String(v).trim().replace(',', '.');
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return NaN;
  const n = Number(s);
  if ((!negative && n < 0) || Math.abs(n) > 100000) return NaN;
  return n;
}

// a line as it is shown and kept when paid
const lineOut = l => ({ kind: l.kind, ref_id: l.ref_id, route_id: l.route_id, route_name: l.route_name, iso_year: l.iso_year,
  iso_week: l.iso_week, at: l.at, outcome: l.outcome ?? null, price: l.price == null ? null : eur(l.price), price_now: !!l.price_now });

// The month of one owner's people: [{ user_id, name, deliveries, sortings, delivery_total, sorting_total,
// adjustments_total, total, missing_prices, lines, adjustments, paid }]. A paid person shows the lines they were paid
// with. Sorted by name.
function people(lines, adjustments, paid) {
  const by = new Map();
  const person = (id, name) => by.get(id) || by.set(id, { user_id: id, name, lines: [], adjustments: [], paid: null }).get(id);
  lines.forEach(l => person(l.user_id, l.user_name).lines.push(lineOut(l)));
  adjustments.forEach(a => person(a.user_id, a.user_name).adjustments.push({ id: a.id, amount: eur(a.amount), note: a.note, created_by_name: a.created_by_name, created_at: a.created_at }));
  paid.forEach(p => {
    const x = person(p.user_id, p.user_name);
    x.paid = { paid_at: p.paid_at, paid_by_name: p.paid_by_name, total: eur(p.total) };
    x.lines = p.lines.lines;                   // as they were when paid
    x.adjustments = p.lines.adjustments;
  });
  return [...by.values()].map(x => {
    const sum = (arr, f = l => l.price) => eur(arr.reduce((s, l) => s + (Number(f(l)) || 0), 0));
    const d = x.lines.filter(l => l.kind === 'delivery'), s = x.lines.filter(l => l.kind === 'sorting');
    const delivery_total = sum(d), sorting_total = sum(s), adjustments_total = sum(x.adjustments, a => a.amount);
    return { ...x, deliveries: d.length, sortings: s.length, delivery_total, sorting_total, adjustments_total,
      total: x.paid ? x.paid.total : eur(delivery_total + sorting_total + adjustments_total),
      missing_prices: x.lines.filter(l => l.price == null).length };
  }).sort((a, b) => String(a.name).localeCompare(String(b.name), 'fi'));
}

// one CSV cell: quoted when needed; a leading = + - @ is prefixed so a spreadsheet doesn't run it as a formula
const cell = v => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const fiDate = t => t ? new Date(t).toLocaleDateString('fi-FI', { timeZone: 'Europe/Helsinki' }) : '';
const money = n => n == null ? '' : eur(n).toFixed(2).replace('.', ',');

// The month as CSV (semicolon separated, decimal comma: opens in Finnish Excel). One row per line and adjustment,
// then a total row per person. owners: [{ owner_name, people }]
function csv(month, owners) {
  const rows = [['Month', 'Route owner', 'Person', 'Type', 'Date', 'Week', 'Route', 'Note', 'Amount (EUR)', 'Paid']];
  for (const o of owners) for (const p of o.people) {
    const paid = p.paid ? `Paid ${fiDate(p.paid.paid_at)}` : '';
    for (const l of p.lines) rows.push([monthKey(month), o.owner_name, p.name, l.kind === 'delivery' ? 'Delivered' : 'Sorted', fiDate(l.at),
      `${l.iso_year}-${l.iso_week}`, l.route_name, l.price == null ? 'No price set' : '', money(l.price), paid]);
    for (const a of p.adjustments) rows.push([monthKey(month), o.owner_name, p.name, 'Adjustment', fiDate(a.created_at), '', '', a.note, money(a.amount), paid]);
    rows.push([monthKey(month), o.owner_name, p.name, 'Total (before taxes)', '', '', '', '', money(p.total), paid]);
  }
  return '﻿' + rows.map(r => r.map(cell).join(';')).join('\r\n') + '\r\n';
}

module.exports = { FIRST, parseMonth, thisMonth, months, monthKey, eur, parseEuros, people, csv };
