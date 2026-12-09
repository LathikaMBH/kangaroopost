const router = require('express').Router();
const wrap = require('../middleware/async');
const { queries } = require('../database');
const { auth, ownerOrAdmin } = require('../middleware/auth');
const { canView, canManage, loadRoute, checkRiderForRoute, checkSortersForRoute } = require('../middleware/access');
const { routeName, ROUTE_NAME_FORMAT } = require('../lib/inserts');
const { parseEuros } = require('../lib/payouts');

// List: each role only ever gets its own routes
router.get('/', auth, wrap(async (req, res) => {
  if (req.user.role === 'admin')        return res.json(await queries.getAllRoutes());
  if (req.user.role === 'route_owner')  return res.json(await queries.getRoutesByOwner(req.user.id));
  if (req.user.role === 'sorter')       return res.json([]); // sorters see their routes through /api/sorting (KAN-68)
  if (req.user.acting_owner === true)   return res.json(await queries.getRoutesByOwner(req.user.id)); // route owner riding
  res.json(await queries.getRoutesForRider(req.user.id));
}));

router.get('/:id', auth, wrap(async (req, res) => {
  const route = await loadRoute(req, res, req.params.id, canView);
  if (!route) return;
  res.json({ ...route, stops: await queries.getStopsByRoute(route.id), road_path: await queries.getRoadPath(route.id) });
}));

// Every route is in a city (region -> city -> route). Sends 400 itself and returns null when the city is missing/unknown.
async function checkCity(res, city_id) {
  const id = Number(city_id);
  const city = Number.isInteger(id) && id > 0 ? await queries.getCityById(id) : null;
  if (!city) { res.status(400).json({ error: 'Choose the city this route is in' }); return null; }
  return city;
}

// A route given to another rider while it is being delivered: the run stays credited to the rider who started it,
// and the change (who, when, from and to) is logged on the run (KAN-38)
async function logReassign(route, rider_id, user) {
  if (route.rider_id === rider_id || (route.status !== 'ongoing' && route.status !== 'paused')) return;
  const to = rider_id ? await queries.getUserById(rider_id) : null;
  await queries.logRunEvent(route.id, 'reassigned', user,
    { from_rider_id: route.rider_id, from_rider_name: route.rider_name, to_rider_id: rider_id, to_rider_name: to?.name ?? null });
}

router.post('/', auth, ownerOrAdmin, wrap(async (req, res) => {
  const name = routeName(req.body.name);
  if (!name) return res.status(400).json({ error: ROUTE_NAME_FORMAT });
  const city = await checkCity(res, req.body.city_id);
  if (!city) return;
  let owner_id = req.user.id;
  if (req.user.role === 'admin' && req.body.owner_id) {
    const owner = await queries.getOwnerById(req.body.owner_id);
    if (!owner) return res.status(400).json({ error: 'Route owner not found' });
    owner_id = owner.id;
  }
  res.status(201).json(await queries.createRoute(name, owner_id, city.id, req.user.id));
}));

router.put('/:id', auth, ownerOrAdmin, wrap(async (req, res) => {
  const route = await loadRoute(req, res, req.params.id, canManage);
  if (!route) return;
  const { name, rider_id, city_id } = req.body;
  let newRider = route.rider_id;
  if (rider_id !== undefined) {
    const r = await checkRiderForRoute(res, rider_id, route);
    if (!r.ok) return;
    newRider = r.rider_id;
  }
  let newCity = null;
  if (city_id !== undefined) {
    const city = await checkCity(res, city_id);
    if (!city) return;
    newCity = city.id;
  }
  // a new name must be in the form "Name [route code]"; a name from before that rule may stay as it is
  let newName = route.name;
  if (name !== undefined && String(name).trim() && String(name).trim() !== route.name) {
    newName = routeName(name);
    if (!newName) return res.status(400).json({ error: ROUTE_NAME_FORMAT });
  }
  await logReassign(route, newRider, req.user);
  res.json(await queries.updateRoute(route.id, { name: newName, rider_id: newRider, city_id: newCity }));
}));

// KAN-69: the route's prices in euros per delivery week, body { delivery_price, sorting_price } (empty clears one).
// Weeks already delivered or sorted keep the price they had.
router.put('/:id/prices', auth, ownerOrAdmin, wrap(async (req, res) => {
  const route = await loadRoute(req, res, req.params.id, canManage);
  if (!route) return;
  const delivery = parseEuros(req.body?.delivery_price), sorting = parseEuros(req.body?.sorting_price);
  if (Number.isNaN(delivery) || Number.isNaN(sorting)) return res.status(400).json({ error: 'Enter a price in euros, e.g. 45 or 45,50' });
  res.json(await queries.setRoutePrices(route.id, delivery, sorting));
}));

// KAN-68: the route's sorters, replaced by body { sorter_ids: [...] }
router.put('/:id/sorters', auth, ownerOrAdmin, wrap(async (req, res) => {
  const route = await loadRoute(req, res, req.params.id, canManage);
  if (!route) return;
  const ids = await checkSortersForRoute(res, req.body?.sorter_ids, route);
  if (!ids) return;
  await queries.setRouteSorters(route.id, ids);
  res.json(await queries.getRouteById(route.id));
}));

router.delete('/:id', auth, ownerOrAdmin, wrap(async (req, res) => {
  const route = await loadRoute(req, res, req.params.id, canManage);
  if (!route) return;
  await queries.deleteRoute(route.id);
  res.json({ success: true });
}));

router.post('/:id/assign', auth, ownerOrAdmin, wrap(async (req, res) => {
  const route = await loadRoute(req, res, req.params.id, canManage);
  if (!route) return;
  const r = await checkRiderForRoute(res, req.body.rider_id, route);
  if (!r.ok) return;
  await logReassign(route, r.rider_id, req.user);
  await queries.assignRoute(r.rider_id, route.id);
  res.json(await queries.getRouteById(route.id));
}));

// Save the road-following line for a route. The browser asks Google for the roads between consecutive stops and
// posts the result here, so later views (and the riders) reuse it without calling Google again.
//   legs: one encoded polyline per pair of consecutive stops (so stops - 1 legs)
const ROAD_MODES = ['BICYCLE', 'WALK', 'DRIVE'];
const ENCODED_POLYLINE = /^[?-~]{2,60000}$/;   // encoded polylines only use ASCII 63..126
router.put('/:id/road-path', auth, wrap(async (req, res) => {
  const route = await loadRoute(req, res, req.params.id, canView);   // owner, admin or the assigned rider
  if (!route) return;
  const { key, mode, legs, meters } = req.body;
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(key)) return res.status(400).json({ error: 'Invalid key' });
  if (!ROAD_MODES.includes(mode)) return res.status(400).json({ error: 'Invalid travel mode' });
  if (!Array.isArray(legs) || legs.length < 1 || legs.length > 200 || !legs.every(l => typeof l === 'string' && ENCODED_POLYLINE.test(l))) {
    return res.status(400).json({ error: 'Invalid legs' });
  }
  if (legs.reduce((n, l) => n + l.length, 0) > 400000) return res.status(400).json({ error: 'Road path is too large' });
  const stopCount = (await queries.getStopsByRoute(route.id)).length;
  if (legs.length !== stopCount - 1) return res.status(409).json({ error: 'The stops changed; recompute the road path' });
  await queries.setRoadPath(route.id, { key, mode, legs, meters: Number.isFinite(Number(meters)) ? Math.round(Number(meters)) : null });
  await queries.refreshSides(route.id);   // KAN-55: the boxes' sides of the road follow the new path
  res.json({ success: true });
}));

router.get('/:id/stops', auth, wrap(async (req, res) => {
  const route = await loadRoute(req, res, req.params.id, canView);
  if (!route) return;
  res.json(await queries.getStopsByRoute(route.id));
}));

router.post('/:id/stops', auth, ownerOrAdmin, wrap(async (req, res) => {
  const route = await loadRoute(req, res, req.params.id, canManage);
  if (!route) return;
  // a rider is following this route right now: a new stop would stop it from ever completing
  if (route.status === 'ongoing' || route.status === 'paused') {
    return res.status(409).json({ error: 'This route is in progress. Stops can be added once it is finished or not started.' });
  }
  const { address, lat, lng, type = 'mailbox', position } = req.body;
  if (!lat || !lng || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return res.status(400).json({ error: 'lat and lng required' });
  if (!['mailbox', 'apartment'].includes(type)) return res.status(400).json({ error: 'type must be mailbox or apartment' });

  // position given: insert there (1 = first) and shift the later stops; otherwise add at the end
  if (position !== undefined && position !== null && position !== '') {
    const pos = Number(position);
    if (!Number.isInteger(pos) || pos < 1) return res.status(400).json({ error: 'position must be a whole number, 1 or more' });
    return res.status(201).json(await queries.insertStopAt(route.id, pos, String(address ?? '').trim() || 'New stop', lat, lng, type));
  }
  const order_num = await queries.getMaxOrder(route.id) + 1;
  res.status(201).json(await queries.createStop(route.id, order_num, address || `Stop ${order_num}`, lat, lng, type));
}));

module.exports = router;
