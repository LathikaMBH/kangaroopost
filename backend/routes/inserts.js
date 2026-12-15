// KAN-67: weekly insert lists. A route owner photographs a route's insert paper (one paper per route); Claude reads it
// into a draft, matched to the owner's route by the code printed on it. The owner corrects the draft and publishes it
// for the route's delivery week. Riders see the published list of their route for the week: product and pcs only.
//   read     : route owner. Up to MONTHLY_READS papers a calendar month. A code on another owner's route is refused.
//   edit, publish, delete, photo : the owner of the list (admin may look, not change)
//   route/:id/current : anyone who may view the route (riders get product and pcs only)
//   usage    : admin, the reading log and its cost
const router = require('express').Router();
const wrap = require('../middleware/async');
const { queries } = require('../database');
const { auth, adminOnly } = require('../middleware/auth');
const { canView } = require('../middleware/access');
const { routeCode, deliveryWeek, parseWeek, cleanList, costUsd } = require('../lib/inserts');
const { readPaper, decodeUpload, ReadError } = require('../lib/insertReader');

const MONTHLY_READS = 40;
const ownerOnly = (req, res, next) => req.user.role === 'route_owner' ? next() : res.status(403).json({ error: 'Route owner only' });
router.use(auth);

// the list named in the URL, when the caller owns it (or is admin and only looks). Sends the 404 itself otherwise.
async function loadList(req, res, { change = false } = {}) {
  const list = await queries.getInsertList(req.params.id);
  const mine = list && list.owner_id === req.user.id && req.user.role === 'route_owner';
  if (!list || !(mine || (!change && req.user.role === 'admin'))) { res.status(404).json({ error: 'List not found' }); return null; }
  return list;
}

// the owner's route with this code, or why not: { route } | { other: true } (another owner's) | {} (none)
async function matchRoute(code, owner_id) {
  if (!code) return {};
  const found = (await queries.getCodedRoutes()).filter(r => routeCode(r.name) === code);
  const own = found.find(r => r.owner_id === owner_id);
  return own ? { route: own } : found.length ? { other: true } : {};
}

// overview: this delivery week, the owner's routes, and their lists of the last year (admin: everyone's lists)
router.get('/', wrap(async (req, res) => {
  if (req.user.role === 'rider') return res.status(403).json({ error: 'Not for riders' });
  const week = deliveryWeek(null);
  if (req.user.role === 'admin') return res.json({ week, routes: [], lists: await queries.getInsertLists() });
  const [routes, lists] = await Promise.all([queries.getRoutesByOwner(req.user.id), queries.getInsertLists(req.user.id)]);
  res.json({ week, routes: routes.map(r => ({ id: r.id, name: r.name, code: routeCode(r.name) })), lists,
    reads: { used: await queries.countInsertReads(req.user.id), limit: MONTHLY_READS } });
}));

// admin: every paper read, with its cost
router.get('/usage', adminOnly, wrap(async (_req, res) => res.json(await queries.getInsertUsage())));

// Read one paper: body { file: "data:image/jpeg;base64,..." }. Creates a draft (201) with match: matched | unmatched.
router.post('/read', ownerOnly, wrap(async (req, res) => {
  let file;
  try { file = decodeUpload(req.body?.file); } catch (e) { if (e instanceof ReadError) return res.status(e.status).json({ error: e.message }); throw e; }
  if (await queries.countInsertReads(req.user.id) >= MONTHLY_READS)
    return res.status(429).json({ error: `You have read ${MONTHLY_READS} papers this month, the monthly limit. Type the list by hand or ask the admin.` });
  let result;
  try { result = await readPaper(file); }
  catch (e) {
    if (!(e instanceof ReadError)) throw e;
    if (e.usage) await queries.logInsertRead({ owner_id: req.user.id, usage: e.usage, cost_usd: costUsd(e.usage), ok: false });
    return res.status(e.status).json({ error: e.message });
  }
  const { list, usage } = result;
  const match = await matchRoute(list.route_code, req.user.id);
  if (match.other) {
    await queries.logInsertRead({ owner_id: req.user.id, usage, cost_usd: costUsd(usage), ok: false });
    return res.status(403).json({ error: "This paper is for a route you don't own." });
  }
  const week = deliveryWeek(list.distribution_date);
  const id = await queries.createInsertList({ ...list, ...week, route_id: match.route?.id ?? null, route_name: match.route?.name ?? null,
    owner_id: req.user.id, created_by: req.user.id }, list.items, file);
  await queries.logInsertRead({ owner_id: req.user.id, route_id: match.route?.id ?? null, list_id: id, usage, cost_usd: costUsd(usage), ok: list.readable });
  res.status(201).json({ ...(await queries.getInsertList(id)), match: match.route ? 'matched' : 'unmatched', readable: list.readable });
}));

// a list typed by hand (no photo): an empty draft for one of the owner's routes, or none yet
router.post('/', ownerOnly, wrap(async (req, res) => {
  const route = req.body?.route_id ? await queries.getRouteById(req.body.route_id) : null;
  if (req.body?.route_id && (!route || route.owner_id !== req.user.id)) return res.status(400).json({ error: 'Pick one of your routes' });
  const id = await queries.createInsertList({ ...cleanList({}), ...deliveryWeek(null), route_id: route?.id ?? null, route_name: route?.name ?? null,
    owner_id: req.user.id, created_by: req.user.id }, [], null);
  res.status(201).json(await queries.getInsertList(id));
}));

router.get('/:id', wrap(async (req, res) => {
  const list = await loadList(req, res);
  if (list) res.json(list);
}));

router.get('/:id/photo', wrap(async (req, res) => {
  if (!(await loadList(req, res))) return;
  const p = await queries.getInsertPhoto(req.params.id);
  if (!p) return res.status(410).json({ error: 'Photo removed after the delivery week' });
  res.set({ 'Content-Type': p.photo_type, 'Cache-Control': 'private, no-store' }).send(p.photo);
}));

// The owner's corrections to a draft: { route_id, distribution_date, week ("2026-50", when there is no date), items, ... }
router.put('/:id', ownerOnly, wrap(async (req, res) => {
  const list = await loadList(req, res, { change: true });
  if (!list) return;
  if (list.status !== 'draft') return res.status(409).json({ error: 'This list is published. Upload the paper again to replace it.' });
  const d = cleanList(req.body);
  let route = null;
  if (req.body.route_id != null && req.body.route_id !== '') {
    route = await queries.getRouteById(req.body.route_id);
    if (!route || route.owner_id !== req.user.id) return res.status(400).json({ error: 'Pick one of your routes' });
  }
  const week = d.distribution_date ? deliveryWeek(d.distribution_date) : parseWeek(req.body.week) || { iso_year: list.iso_year, iso_week: list.iso_week };
  await queries.updateInsertList(list.id, { ...d, ...week, route_id: route?.id ?? null, route_name: route?.name ?? null }, d.items);
  res.json(await queries.getInsertList(list.id));
}));

// Publish a draft for its route and week. Another list published there already: 409 { exists } unless { replace: true }.
router.post('/:id/publish', ownerOnly, wrap(async (req, res) => {
  const list = await loadList(req, res, { change: true });
  if (!list) return;
  if (list.status !== 'draft') return res.status(409).json({ error: 'Already published' });
  if (!list.route_id) return res.status(400).json({ error: 'Pick the route first' });
  if (!list.items.length) return res.status(400).json({ error: 'Add at least one item' });
  const r = await queries.publishInsertList(list.id, req.body?.replace === true, req.body?.anyway === true);
  if (r.conflict) return res.status(409).json({ error: `${list.route_name} already has a list for week ${list.iso_week}. Replace it?`, exists: true });
  if (r.not_completed) return res.status(409).json({ not_completed: r.not_completed,
    error: `${list.route_name} isn't completed yet. Its rider (or you, with End route) should complete it first. Publish anyway?` });
  // KAN-72: the route starts its week (Not started); its rider and owner reload their routes
  if (r.reset) {
    const route = await queries.getRouteById(list.route_id);
    let to = req.io.to(`route_${route.id}`).to(`user_${route.owner_id}`);
    if (route.rider_id) to = to.to(`user_${route.rider_id}`);
    to.emit('route:reset', { routeId: route.id });
  }
  res.json(await queries.getInsertList(list.id));
}));

router.delete('/:id', ownerOnly, wrap(async (req, res) => {
  const list = await loadList(req, res, { change: true });
  if (!list) return;
  await queries.deleteInsertList(list.id);
  res.json({ success: true });
}));

// The published list of a route for the delivery week (this week, or next once this week's window has closed), or null.
// Riders get the product and pcs of each item only.
router.get('/route/:routeId/current', wrap(async (req, res) => {
  const route = await queries.getRouteById(req.params.routeId);
  if (!route || !canView(req.user, route)) return res.status(404).json({ error: 'Route not found' });
  const week = deliveryWeek(null);
  const list = await queries.getPublishedInsertList(route.id, week.iso_year, week.iso_week);
  if (!list) return res.json(null);
  if (req.user.role !== 'rider') return res.json(list);
  res.json({ iso_year: list.iso_year, iso_week: list.iso_week, distribution_date: list.distribution_date,
    items: list.items.map(({ product, pcs }) => ({ product, pcs })) });
}));

module.exports = router;
