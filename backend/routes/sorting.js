// KAN-68: sorting. Each week a route's papers and inserts are sorted before the rider collects the bundle. The sorter
// starts sorting with an expected ready time (eta), may change it, and marks the route sorted (or undoes that). Riders
// see a countdown. It is information only: a rider can always start the route.
//   GET  /             : this delivery week's routes with their sorting. Sorter: the routes they sort, with the
//                        published insert list (product, pcs). Owner: their routes. Rider: the routes they ride.
//                        Admin: all routes.
//   GET  /route/:id    : one route's sorting this week (whoever may see it)
//   POST /route/:id/start { eta } | /eta { eta } | /ready | /undo : its sorter or owner
// Every change is sent live (sorting:update) to the route's room and to its owner.
const router = require('express').Router();
const wrap = require('../middleware/async');
const { queries } = require('../database');
const { auth } = require('../middleware/auth');
const { canSort, canSeeSorting, loadRoute } = require('../middleware/access');
const { deliveryWeek } = require('../lib/inserts');

router.use(auth);

const MAX_AHEAD = 24 * 60 * 60 * 1000;   // an expected time no further than this away
const week = () => deliveryWeek(null);

// the routes the caller sees on the sorting overview
const routesFor = u =>
  u.role === 'admin' ? queries.getAllRoutes()
  : u.role === 'route_owner' || u.acting_owner === true ? queries.getRoutesByOwner(u.id)
  : u.role === 'sorter' ? queries.getRoutesForSorter(u.id)
  : queries.getRoutesForRider(u.id);

router.get('/', wrap(async (req, res) => {
  const w = week();
  const routes = await routesFor(req.user);
  const ids = routes.map(r => r.id);
  const [sortings, names] = await Promise.all([queries.getSortings(ids, w.iso_year, w.iso_week), queries.getRouteSorterNames(ids)]);
  const byRoute = new Map(sortings.map(s => [s.route_id, s]));
  const withInserts = req.user.role === 'sorter';
  res.json({ week: w, routes: await Promise.all(routes.map(async r => {
    const list = withInserts ? await queries.getPublishedInsertList(r.id, w.iso_year, w.iso_week) : null;
    return {
      id: r.id, name: r.name, owner_id: r.owner_id, owner_name: r.owner_name, rider_name: r.rider_name, completed_at: r.completed_at, no_inserts: r.no_inserts,
      sorter_names: names.filter(n => n.route_id === r.id).map(n => n.name),
      has_sorter: (r.sorter_ids || []).length > 0,
      sorting: byRoute.get(r.id) || null,
      ...(withInserts && { inserts: list && { distribution_date: list.distribution_date, items: list.items.map(i => ({ product: i.product, pcs: i.pcs })) } }),
    };
  })) });
}));

router.get('/route/:id', wrap(async (req, res) => {
  const route = await loadRoute(req, res, req.params.id, canSeeSorting);
  if (!route) return;
  const w = week();
  res.json({ week: w, route_id: route.id, has_sorter: (route.sorter_ids || []).length > 0,
    sorting: await queries.getSorting(route.id, w.iso_year, w.iso_week) });
}));

// "2026-12-09T17:30:00.000Z" -> a Date between now and 24 hours ahead, or null
const parseEta = v => {
  const d = new Date(v);
  if (!v || Number.isNaN(d.getTime())) return null;
  const ms = d.getTime() - Date.now();
  return ms > -60 * 1000 && ms <= MAX_AHEAD ? d : null;
};
const ETA_ERROR = 'Choose a ready time within the next 24 hours';

// runs one sorting action on the route in the URL and sends the new state to everyone watching
const action = (fn) => wrap(async (req, res) => {
  const route = await loadRoute(req, res, req.params.id, canSort);
  if (!route) return;
  const w = week();
  const current = await queries.getSorting(route.id, w.iso_year, w.iso_week);
  const by = { id: req.user.id, name: req.user.name };
  const err = await fn({ route, w, current, by, body: req.body || {} });
  if (err) return res.status(err.status).json({ error: err.error });
  const sorting = await queries.getSorting(route.id, w.iso_year, w.iso_week);
  const msg = { route_id: route.id, route_name: route.name, week: w, sorting };
  req.io.to(`route_${route.id}`).emit('sorting:update', msg);
  if (route.owner_id) req.io.to(`user_${route.owner_id}`).emit('sorting:update', msg);
  res.json(msg);
});

router.post('/route/:id/start', action(async ({ route, w, current, by, body }) => {
  if (current) return { status: 409, error: current.status === 'ready' ? 'This route is already sorted' : 'Sorting has already started' };
  const eta = parseEta(body.eta);
  if (!eta) return { status: 400, error: ETA_ERROR };
  await queries.createSorting(route, w, { status: 'sorting', eta }, by);
}));

router.post('/route/:id/eta', action(async ({ current, by, body }) => {
  if (!current || current.status !== 'sorting') return { status: 409, error: 'Start sorting first' };
  const eta = parseEta(body.eta);
  if (!eta) return { status: 400, error: ETA_ERROR };
  await queries.updateSorting(current.id, 'eta', eta, by);
}));

// sorted; a route can be marked sorted without starting first (then there is no expected time)
router.post('/route/:id/ready', action(async ({ route, w, current, by }) => {
  if (current?.status === 'ready') return { status: 409, error: 'This route is already sorted' };
  if (current) await queries.updateSorting(current.id, 'ready', null, by);
  else await queries.createSorting(route, w, { status: 'ready', eta: null }, by);
}));

router.post('/route/:id/undo', action(async ({ current, by }) => {
  if (current?.status !== 'ready') return { status: 409, error: 'This route is not marked sorted' };
  await queries.updateSorting(current.id, 'undone', null, by);
}));

module.exports = router;
