// KAN-69: monthly payouts of riders and sorters, worked out from the routes they delivered and sorted (from December
// 2026) at each route's price. Totals are before taxes: the app does not handle taxes, withholding or contracts.
//   GET    /months                       : the months that have payouts, newest first
//   GET    /?month=2026-12               : owner: their people that month. Admin: ?owner_id= for one owner, or without
//                                           it a summary per owner
//   GET    /export?month=[&owner_id=][&user_id=][&format=pdf]
//                                         : the same as CSV, or PDF (KAN-70) (owner: theirs; admin: one owner or all;
//                                           user_id: only that person)
//   GET    /mine?month=                  : the signed-in person's own pay, per route owner
//   GET    /mine/export?month=           : the same as PDF
//   POST   /adjustments { month, user_id, amount, note } , DELETE /adjustments/:id : the owner, while not paid
//   POST   /paid { month, user_id }      : the owner marks a person's month paid; its lines and total are kept
//   DELETE /paid?month&owner_id&user_id  : admin unlocks a paid month
const router = require('express').Router();
const wrap = require('../middleware/async');
const { queries } = require('../database');
const { auth, adminOnly } = require('../middleware/auth');
const { parseMonth, months, monthKey, eur, parseEuros, people, csv } = require('../lib/payouts');
const { payoutsPdf } = require('../lib/payoutsPdf');

const ownerOnly = (req, res, next) => req.user.role === 'route_owner' ? next() : res.status(403).json({ error: 'Route owner only' });
router.use(auth);

// the month in the query or body; sends the 400 itself
const monthOf = (req, res) => {
  const m = parseMonth(req.query.month ?? req.body?.month);
  if (!m) res.status(400).json({ error: 'Choose a month from December 2026' });
  return m;
};

// one owner's people in a month
async function ownerMonth(owner_id, m) {
  const [lines, adjustments, paid] = await Promise.all([
    queries.getPayoutLines(owner_id, m.year, m.month), queries.getPayoutAdjustments(owner_id, m.year, m.month),
    queries.getPaidMonths(owner_id, m.year, m.month)]);
  return people(lines, adjustments, paid);
}

// every owner with payouts in a month: [{ owner_id, owner_name, people }]
async function allOwners(m) {
  const [lines, adjustments, paid] = await Promise.all([
    queries.getPayoutLines(null, m.year, m.month), queries.getPayoutAdjustments(null, m.year, m.month), queries.getPaidMonths(null, m.year, m.month)]);
  const owners = new Map();
  const add = (x) => owners.has(x.owner_id) || owners.set(x.owner_id, x.owner_name);
  [...lines, ...adjustments, ...paid].forEach(add);
  return [...owners].map(([owner_id, owner_name]) => ({ owner_id, owner_name,
    people: people(lines.filter(l => l.owner_id === owner_id), adjustments.filter(a => a.owner_id === owner_id), paid.filter(p => p.owner_id === owner_id)) }))
    .sort((a, b) => String(a.owner_name).localeCompare(String(b.owner_name), 'fi'));
}

router.get('/months', wrap(async (_req, res) => res.json(months().map(m => ({ ...m, key: monthKey(m) })))));

router.get('/', wrap(async (req, res) => {
  const m = monthOf(req, res);
  if (!m) return;
  if (req.user.role === 'route_owner') return res.json({ month: m, people: await ownerMonth(req.user.id, m) });
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Not allowed' });
  if (req.query.owner_id) {
    const owner = await queries.getOwnerById(req.query.owner_id);
    if (!owner) return res.status(404).json({ error: 'Route owner not found' });
    return res.json({ month: m, owner: { id: owner.id, name: owner.name }, people: await ownerMonth(owner.id, m) });
  }
  const owners = await allOwners(m);
  res.json({ month: m, owners: owners.map(o => ({ owner_id: o.owner_id, owner_name: o.owner_name, people: o.people.length,
    paid: o.people.filter(p => p.paid).length, total: eur(o.people.reduce((s, p) => s + p.total, 0)),
    missing_prices: o.people.reduce((s, p) => s + p.missing_prices, 0) })) });
}));

router.get('/export', wrap(async (req, res) => {
  const m = monthOf(req, res);
  if (!m) return;
  let owners;
  if (req.user.role === 'route_owner') owners = [{ owner_name: req.user.name, people: await ownerMonth(req.user.id, m) }];
  else if (req.user.role === 'admin') owners = req.query.owner_id
    ? (await allOwners(m)).filter(o => String(o.owner_id) === String(req.query.owner_id)) : await allOwners(m);
  else return res.status(403).json({ error: 'Not allowed' });
  let name = `payouts-${monthKey(m)}`;
  if (req.query.user_id) {
    owners = owners.map(o => ({ ...o, people: o.people.filter(p => String(p.user_id) === String(req.query.user_id)) })).filter(o => o.people.length);
    if (!owners.length) return res.status(404).json({ error: 'Nothing for this person this month' });
    name += `-${fileName(owners[0].people[0].name)}`;
  }
  if (req.query.format !== 'pdf') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
    return res.send(csv(m, owners));
  }
  const one = owners.length === 1 && owners[0].people.length === 1 && req.query.user_id;
  const subtitle = one ? `${owners[0].people[0].name} · Route owner: ${owners[0].owner_name}`
    : owners.length === 1 ? `Route owner: ${owners[0].owner_name}` : 'All route owners';
  sendPdf(res, `${name}.pdf`, await payoutsPdf(m, owners, { subtitle }));
}));

// "Aino Rider" -> "aino-rider", for a file name
const fileName = s => String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'person';
function sendPdf(res, name, buf) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send(buf);
}

// the signed-in person's own pay (as a rider or sorter), one entry per route owner they worked for
async function myPay(userId, m) {
  const [lines, adjustments, paid] = await Promise.all([
    queries.getPayoutLines(null, m.year, m.month, userId), queries.getPayoutAdjustments(null, m.year, m.month, userId),
    queries.getPaidMonths(null, m.year, m.month, userId)]);
  const owners = new Map();
  [...lines, ...adjustments, ...paid].forEach(x => owners.has(x.owner_id) || owners.set(x.owner_id, x.owner_name));
  return [...owners].map(([owner_id, owner_name]) => ({ owner_id, owner_name,
    pay: people(lines.filter(l => l.owner_id === owner_id), adjustments.filter(a => a.owner_id === owner_id), paid.filter(p => p.owner_id === owner_id))[0] }));
}

router.get('/mine', wrap(async (req, res) => {
  const m = monthOf(req, res);
  if (!m) return;
  res.json({ month: m, owners: await myPay(req.user.id, m) });
}));

router.get('/mine/export', wrap(async (req, res) => {
  const m = monthOf(req, res);
  if (!m) return;
  // one section per route owner they worked for
  const people = (await myPay(req.user.id, m)).map(o => ({ ...o.pay, name: `Route owner: ${o.owner_name}` }));
  sendPdf(res, `my-pay-${monthKey(m)}.pdf`, await payoutsPdf(m, [{ people }], { title: 'My pay', subtitle: req.user.name }));
}));

// a person the owner may pay: one of their riders or sorters, or themselves
async function payee(req, res, user_id) {
  const u = Number.isInteger(Number(user_id)) && await queries.getUserById(user_id);
  const mine = u && (u.id === req.user.id || (['rider', 'sorter'].includes(u.role) && u.owner_id === req.user.id));
  if (!mine) { res.status(404).json({ error: 'Person not found' }); return null; }
  return u;
}
const isPaid = async (owner_id, user_id, m) => (await queries.getPaidMonths(owner_id, m.year, m.month, user_id)).length > 0;
const PAID = 'This month is marked paid and can no longer be changed';

router.post('/adjustments', ownerOnly, wrap(async (req, res) => {
  const m = monthOf(req, res);
  if (!m) return;
  const u = await payee(req, res, req.body.user_id);
  if (!u) return;
  const amount = parseEuros(req.body.amount, { negative: true });
  const note = String(req.body.note ?? '').trim().slice(0, 200);
  if (amount == null || Number.isNaN(amount) || amount === 0) return res.status(400).json({ error: 'Enter an amount in euros, e.g. 20 or -10,50' });
  if (!note) return res.status(400).json({ error: 'Add a note, e.g. bonus or damaged papers' });
  if (await isPaid(req.user.id, u.id, m)) return res.status(409).json({ error: PAID });
  await queries.addPayoutAdjustment({ owner_id: req.user.id, user_id: u.id, user_name: u.name, ...m, amount, note, by: req.user });
  res.status(201).json({ month: m, people: await ownerMonth(req.user.id, m) });
}));

router.delete('/adjustments/:id', ownerOnly, wrap(async (req, res) => {
  const a = await queries.getPayoutAdjustment(req.params.id);
  if (!a || a.owner_id !== req.user.id) return res.status(404).json({ error: 'Adjustment not found' });
  const m = { year: a.year, month: a.month };
  if (await isPaid(req.user.id, a.user_id, m)) return res.status(409).json({ error: PAID });
  await queries.deletePayoutAdjustment(a.id);
  res.json({ month: m, people: await ownerMonth(req.user.id, m) });
}));

router.post('/paid', ownerOnly, wrap(async (req, res) => {
  const m = monthOf(req, res);
  if (!m) return;
  const person = (await ownerMonth(req.user.id, m)).find(p => p.user_id === Number(req.body.user_id));
  if (!person) return res.status(404).json({ error: 'Nothing to pay for this person this month' });
  if (person.paid) return res.status(409).json({ error: 'Already marked paid' });
  if (person.missing_prices) return res.status(409).json({ error: `Set the price of ${person.missing_prices === 1 ? 'one route' : `${person.missing_prices} routes`} first` });
  await queries.markPaid({ owner_id: req.user.id, user_id: person.user_id, ...m, user_name: person.name, total: person.total,
    lines: { lines: person.lines, adjustments: person.adjustments }, by: req.user });
  res.json({ month: m, people: await ownerMonth(req.user.id, m) });
}));

router.delete('/paid', adminOnly, wrap(async (req, res) => {
  const m = monthOf(req, res);
  if (!m) return;
  await queries.unmarkPaid(req.query.owner_id, req.query.user_id, m.year, m.month);
  res.json({ month: m, people: await ownerMonth(req.query.owner_id, m) });
}));

module.exports = router;
