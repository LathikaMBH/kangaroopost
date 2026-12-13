const router = require('express').Router();
const wrap = require('../middleware/async');
const bcrypt = require('bcryptjs');
const { queries } = require('../database');
const { auth, adminOnly, ownerOrAdmin } = require('../middleware/auth');
const { PHONE_ERROR, normalizePhone, createOwner } = require('../lib/owners');

// Shared by owner and rider profile edits. Trims, lower-cases the email (exactly how /auth/login looks it up,
// so the new email works for sign-in) and validates. Returns { data } or { error }.
const profileUpdate = ({ name, email, phone, city }) => {
  const data = {};
  if (name !== undefined) {
    data.name = String(name).trim();
    if (!data.name) return { error: 'Name cannot be empty' };
  }
  if (email !== undefined) {
    data.email = String(email).trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(data.email)) return { error: 'Enter a valid email address' };
  }
  if (phone !== undefined) {
    data.phone = normalizePhone(phone);
    if (data.phone === null) return { error: PHONE_ERROR };
  }
  if (city !== undefined) data.city = String(city).trim();
  return { data };
};

// Loads the rider named in the URL if the caller may manage them (admin: any rider, route owner: only their own).
// Sends the 404/403 itself and returns null when not allowed.
async function findManagedRider(req, res) {
  const rider = await queries.getUserById(req.params.id);
  if (!rider || rider.role !== 'rider') { res.status(404).json({ error: 'Rider not found' }); return null; }
  if (req.user.role === 'route_owner' && rider.owner_id !== req.user.id) { res.status(403).json({ error: 'Not your rider' }); return null; }
  return rider;
}

// ── Admin: get all route owners ──────────────────────────────────────────────
router.get('/owners', auth, adminOnly, wrap(async (req, res) => res.json(await queries.getAllOwners())));

// ── Admin: create route owner ────────────────────────────────────────────────
router.post('/owners', auth, adminOnly, wrap(async (req, res) => {
  const can_ride = req.body.can_ride === true; // the Rider role on top of Route owner
  const r = await createOwner({ ...req.body, can_ride });
  res.status(r.status).json(r.body);
}));

// ── Admin: update / delete owner ─────────────────────────────────────────────
router.put('/owners/:id', auth, adminOnly, wrap(async (req, res) => {
  if (!await queries.getOwnerById(req.params.id)) return res.status(404).json({ error: 'Route owner not found' });
  const { data, error } = profileUpdate(req.body);
  if (error) return res.status(400).json({ error });
  if (typeof req.body.can_ride === 'boolean') data.can_ride = req.body.can_ride;
  try {
    res.json(await queries.updateUser(req.params.id, data));
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Email already exists' });
    throw e;
  }
}));
router.delete('/owners/:id', auth, adminOnly, wrap(async (req, res) => {
  const owner = await queries.getOwnerById(req.params.id);
  if (!owner) return res.status(404).json({ error: 'Route owner not found' });
  await queries.deleteOwnerCascade(owner.id);
  res.json({ success: true });
}));

// ── Owner: get own riders ────────────────────────────────────────────────────
router.get('/riders', auth, ownerOrAdmin, wrap(async (req, res) => {
  if (req.user.role === 'admin') return res.json(await queries.getAllRiders());
  res.json(await queries.getRidersByOwner(req.user.id));
}));

// ── Owner: create rider (max 5) ──────────────────────────────────────────────
// KAN-53: a rider with the route owner's own email is the owner themselves: their account gets the Rider role
// (can_ride) instead of a second account. They keep their password, sign in choosing Rider, and ride all their own
// routes. It doesn't count towards the 5 riders.
router.post('/riders', auth, ownerOrAdmin, wrap(async (req, res) => {
  const owner_id = req.user.role === 'admin' ? req.body.owner_id : req.user.id;
  if (!owner_id) return res.status(400).json({ error: 'owner_id required' });
  const owner = await queries.getOwnerById(owner_id);
  if (!owner) return res.status(400).json({ error: 'Route owner not found' });
  if (String(req.body.email ?? '').trim().toLowerCase() === owner.email) {
    if (owner.can_ride) return res.status(409).json({ error: req.user.role === 'admin' ? 'This route owner already has the Rider role' : 'You already have the Rider role' });
    await queries.updateUser(owner.id, { can_ride: true });
    return res.status(201).json({ id: owner.id, name: owner.name, email: owner.email, role: 'route_owner', can_ride: true, self: true });
  }
  const count = await queries.countRidersByOwner(owner_id);
  if (count >= 5) return res.status(400).json({ error: 'Maximum 5 riders per route owner' });
  const { name, email, password, phone = '' } = req.body;
  const ph = normalizePhone(phone);
  if (ph === null) return res.status(400).json({ error: PHONE_ERROR });
  if (!name || !email || !password) return res.status(400).json({ error: 'Name, email and password required' });
  try {
    const hash = bcrypt.hashSync(password, 10);
    const user = await queries.createUser(name, email.toLowerCase().trim(), hash, 'rider', { owner_id: Number(owner_id), city: '', phone: ph });
    res.status(201).json({ id: user.id, name, email, role: 'rider', owner_id, phone: ph });
  } catch (e) {
    if (e.message === 'EMAIL_EXISTS') return res.status(409).json({ error: 'Email already exists' });
    res.status(500).json({ error: e.message });
  }
}));

// ── The signed-in account (KAN-53: whether a route owner has the Rider role) ──
router.get('/me', auth, wrap(async (req, res) => res.json(await queries.getUserById(req.user.id))));

// KAN-53: a route owner gives up their own Rider role (an admin can still give it back under Owners)
router.delete('/me/ride', auth, wrap(async (req, res) => {
  const me = await queries.getUserById(req.user.id);
  if (!me || me.role !== 'route_owner') return res.status(403).json({ error: 'Route owner only' });
  res.json(await queries.updateUser(me.id, { can_ride: false }));
}));

// ── Owner: update / delete rider ─────────────────────────────────────────────
router.put('/riders/:id', auth, ownerOrAdmin, wrap(async (req, res) => {
  const rider = await findManagedRider(req, res);
  if (!rider) return;
  const { data, error } = profileUpdate({ ...req.body, city: undefined }); // riders have no city
  if (error) return res.status(400).json({ error });
  try {
    res.json(await queries.updateUser(rider.id, data));
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Email already exists' });
    throw e;
  }
}));
router.delete('/riders/:id', auth, ownerOrAdmin, wrap(async (req, res) => {
  const rider = await findManagedRider(req, res);
  if (!rider) return;
  await queries.deleteUser(rider.id); res.json({ success: true });
}));

// ── Reset / set a new password ───────────────────────────────────────────────
// Admin: any route owner. Admin or the rider's own route owner: a rider.
// Old logins keep working until their token expires; the new password applies to the next login.
const validPassword = p => typeof p === 'string' && p.length >= 6 && p.length <= 100;

router.post('/owners/:id/password', auth, adminOnly, wrap(async (req, res) => {
  const { password } = req.body;
  if (!validPassword(password)) return res.status(400).json({ error: 'Password must be 6–100 characters' });
  const user = await queries.setPassword(req.params.id, bcrypt.hashSync(password, 10), 'route_owner');
  if (!user) return res.status(404).json({ error: 'Route owner not found' });
  res.json({ success: true, id: user.id, email: user.email });
}));

router.post('/riders/:id/password', auth, ownerOrAdmin, wrap(async (req, res) => {
  const { password } = req.body;
  if (!validPassword(password)) return res.status(400).json({ error: 'Password must be 6–100 characters' });
  const rider = await findManagedRider(req, res);
  if (!rider) return;
  await queries.setPassword(rider.id, bcrypt.hashSync(password, 10), 'rider');
  res.json({ success: true, id: rider.id, email: rider.email });
}));

// ── Sorters (KAN-68) ─────────────────────────────────────────────────────────
// A route owner's sorters: sorter accounts they create (max 5), their riders given the Sorter role, and themselves.
// Adding a sorter with the owner's own email, or with the email of one of their riders, gives that account the Sorter
// role (can_sort) instead of creating a new one. Removing it takes the role away (a sorter account is deleted).
const ownerIdFor = async (req, res) => {
  const owner_id = req.user.role === 'admin' ? req.body?.owner_id ?? req.query.owner_id : req.user.id;
  const owner = owner_id && await queries.getOwnerById(owner_id);
  if (!owner) { res.status(400).json({ error: 'Route owner not found' }); return null; }
  return owner;
};

// Loads the sorter named in the URL if the caller may manage them: a sorter account, a rider with the Sorter role, or
// the owner themselves, all belonging to the caller (admin: anyone's).
async function findManagedSorter(req, res) {
  const u = await queries.getUserById(req.params.id);
  const isSorter = u && (u.role === 'sorter' || (['rider', 'route_owner'].includes(u.role) && u.can_sort));
  if (!isSorter) { res.status(404).json({ error: 'Sorter not found' }); return null; }
  const ownerOfIt = u.role === 'route_owner' ? u.id : u.owner_id;
  if (req.user.role === 'route_owner' && ownerOfIt !== req.user.id) { res.status(403).json({ error: 'Not your sorter' }); return null; }
  return u;
}

router.get('/sorters', auth, ownerOrAdmin, wrap(async (req, res) => {
  if (req.user.role === 'admin') return res.json(req.query.owner_id ? await queries.getSortersByOwner(req.query.owner_id) : await queries.getAllSorters());
  res.json(await queries.getSortersByOwner(req.user.id));
}));

router.post('/sorters', auth, ownerOrAdmin, wrap(async (req, res) => {
  const owner = await ownerIdFor(req, res);
  if (!owner) return;
  const email = String(req.body.email ?? '').trim().toLowerCase();
  const existing = email && await queries.getUserByEmail(email);
  const mine = existing && ((existing.role === 'route_owner' && existing.id === owner.id) || (existing.role === 'rider' && existing.owner_id === owner.id));
  if (mine) {
    if (existing.can_sort) return res.status(409).json({ error: existing.id === req.user.id ? 'You already have the Sorter role' : `${existing.name} already has the Sorter role` });
    const u = await queries.updateUser(existing.id, { can_sort: true });
    return res.status(201).json({ ...u, kind: existing.role === 'route_owner' ? 'owner' : 'rider', self: existing.role === 'route_owner', existing: true });
  }
  if (existing) return res.status(409).json({ error: 'Email already exists' });
  if (await queries.countSortersByOwner(owner.id) >= 5) return res.status(400).json({ error: 'Maximum 5 sorters per route owner' });
  const { name, password, phone = '' } = req.body;
  const ph = normalizePhone(phone);
  if (ph === null) return res.status(400).json({ error: PHONE_ERROR });
  if (!name || !email || !password) return res.status(400).json({ error: 'Name, email and password required' });
  if (!validPassword(password)) return res.status(400).json({ error: 'Password must be 6–100 characters' });
  try {
    const user = await queries.createUser(String(name).trim(), email, bcrypt.hashSync(password, 10), 'sorter', { owner_id: owner.id, phone: ph });
    res.status(201).json({ id: user.id, name: user.name, email, role: 'sorter', kind: 'sorter', owner_id: owner.id, phone: ph });
  } catch (e) {
    if (e.message === 'EMAIL_EXISTS') return res.status(409).json({ error: 'Email already exists' });
    throw e;
  }
}));

// only sorter accounts are edited here (riders under Riders, owners under Owners)
router.put('/sorters/:id', auth, ownerOrAdmin, wrap(async (req, res) => {
  const u = await findManagedSorter(req, res);
  if (!u) return;
  if (u.role !== 'sorter') return res.status(400).json({ error: 'Edit this person under Riders' });
  const { data, error } = profileUpdate({ ...req.body, city: undefined });
  if (error) return res.status(400).json({ error });
  try { res.json(await queries.updateUser(u.id, data)); }
  catch (e) { if (e.code === '23505') return res.status(409).json({ error: 'Email already exists' }); throw e; }
}));

router.delete('/sorters/:id', auth, ownerOrAdmin, wrap(async (req, res) => {
  const u = await findManagedSorter(req, res);
  if (!u) return;
  if (u.role === 'sorter') await queries.deleteUser(u.id);   // their route assignments go with them
  else { await queries.updateUser(u.id, { can_sort: false }); await queries.removeSorterFromRoutes(u.id); }
  res.json({ success: true });
}));

router.post('/sorters/:id/password', auth, ownerOrAdmin, wrap(async (req, res) => {
  const { password } = req.body;
  if (!validPassword(password)) return res.status(400).json({ error: 'Password must be 6–100 characters' });
  const u = await findManagedSorter(req, res);
  if (!u) return;
  if (u.role !== 'sorter') return res.status(400).json({ error: 'Change this password under Riders' });
  await queries.setPassword(u.id, bcrypt.hashSync(password, 10), 'sorter');
  res.json({ success: true, id: u.id, email: u.email });
}));

// ── Owner: riders by owner (admin view) ──────────────────────────────────────
router.get('/owners/:id/riders', auth, adminOnly, wrap(async (req, res) => {
  res.json(await queries.getRidersByOwner(req.params.id));
}));

module.exports = router;
