import axios from 'axios';
// VITE_API_URL is the backend's public address, set at build time when the screens are hosted elsewhere (Netlify).
// Empty: the API is on the same address (served by the backend on Railway, or the Vite proxy in development).
const API_URL = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
const api = axios.create({ baseURL: `${API_URL}/api` });
api.interceptors.request.use(cfg => {
  const t = localStorage.getItem('kp_token');
  if (t) cfg.headers.Authorization = `Bearer ${t}`;
  return cfg;
});
// no response at all (offline / server unreachable): give callers a readable { error } like server errors (KAN-22)
const NETWORK_ERROR = "Can't reach the server. Check your connection and try again.";
// a 401 on a signed-in request means the token expired or is invalid: drop the session and go back to login (KAN-26).
// Not for /auth/login itself, where 401 is just a wrong email or password.
const signOutExpired = e => {
  if (e.response?.status !== 401 || !e.config?.headers?.Authorization || e.config.url === '/auth/login') return;
  localStorage.removeItem('kp_token');
  localStorage.removeItem('kp_user');
  if (window.location.pathname !== '/login') window.location.replace('/login');
};
api.interceptors.response.use(r => r.data, e => {
  signOutExpired(e);
  return Promise.reject(e.response?.data || (e.code === 'ERR_NETWORK' ? { error: NETWORK_ERROR, network: true } : e));
});

export default {
  login:         (d)        => api.post('/auth/login', d),
  // Owners (admin)
  getOwners:     ()         => api.get('/users/owners'),
  createOwner:   (d)        => api.post('/users/owners', d),
  updateOwner:   (id, d)    => api.put(`/users/owners/${id}`, d),
  deleteOwner:   (id)       => api.delete(`/users/owners/${id}`),
  getOwnerRiders:(id)       => api.get(`/users/owners/${id}/riders`),
  resetPassword: (kind, id, password) => api.post(`/users/${kind}/${id}/password`, { password }), // kind: 'owners' | 'riders' | 'sorters'
  // Riders (owner)
  getRiders:     ()         => api.get('/users/riders'),
  createRider:   (d)        => api.post('/users/riders', d),
  getMe:         ()         => api.get('/users/me'),
  stopRiding:    ()         => api.delete('/users/me/ride'),
  updateRider:   (id, d)    => api.put(`/users/riders/${id}`, d),
  deleteRider:   (id)       => api.delete(`/users/riders/${id}`),
  // Sorters (KAN-68): the owner's sorter accounts, riders with the Sorter role, and the owner themselves
  getSorters:    (owner_id) => api.get('/users/sorters', { params: owner_id ? { owner_id } : {} }),
  createSorter:  (d)        => api.post('/users/sorters', d),
  updateSorter:  (id, d)    => api.put(`/users/sorters/${id}`, d),
  deleteSorter:  (id)       => api.delete(`/users/sorters/${id}`),
  setRouteSorters: (id, sorter_ids) => api.put(`/routes/${id}/sorters`, { sorter_ids }),
  setRoutePrices: (id, d)   => api.put(`/routes/${id}/prices`, d),   // KAN-69: { delivery_price, sorting_price } euros
  // Routes
  getRoutes:     ()         => api.get('/routes'),
  getRoute:      (id)       => api.get(`/routes/${id}`),
  createRoute:   (d)        => api.post('/routes', d),
  updateRoute:   (id, d)    => api.put(`/routes/${id}`, d),
  deleteRoute:   (id)       => api.delete(`/routes/${id}`),
  assignRoute:   (id, rid)  => api.post(`/routes/${id}/assign`, { rider_id: rid }),
  // Areas: regions and their cities (changes: admin only)
  getAreas:      ()         => api.get('/areas'),
  createRegion:  (name)     => api.post('/areas/regions', { name }),
  renameRegion:  (id, name) => api.put(`/areas/regions/${id}`, { name }),
  deleteRegion:  (id)       => api.delete(`/areas/regions/${id}`),
  createCity:    (region_id, name) => api.post('/areas/cities', { region_id, name }),
  updateCity:    (id, d)    => api.put(`/areas/cities/${id}`, d),
  deleteCity:    (id)       => api.delete(`/areas/cities/${id}`),
  // Stops
  createStop:    (rid, d)   => api.post(`/routes/${rid}/stops`, d),
  saveRoadPath:  (rid, d)   => api.put(`/routes/${rid}/road-path`, d),
  updateStop:    (id, d)    => api.put(`/stops/${id}`, d),
  deleteStop:    (id)       => api.delete(`/stops/${id}`),
  setStopSide:   (id, side) => api.put(`/stops/${id}/side`, { side }),   // 'auto' | 'none' | bearing 0–359 (KAN-55)
  // Delivery
  startRoute:    (id, anyOrder = false) => api.post(`/delivery/start/${id}`, { any_order: anyOrder }),
  setOrderMode:  (id, anyOrder) => api.post(`/delivery/mode/${id}`, { any_order: anyOrder }),   // KAN-55
  pauseRoute:    (id)       => api.post(`/delivery/pause/${id}`),
  resumeRoute:   (id)       => api.post(`/delivery/resume/${id}`),
  deliverStop:   (id, m)    => api.post(`/delivery/stop/${id}`, { method: m, delivered_at: new Date().toISOString() }), // the phone's delivery time
  undoDelivery:  (id)       => api.post(`/delivery/stop/${id}/undo`),   // KAN-55
  endRoute:      (id)       => api.post(`/delivery/end/${id}`),
  pingLocation:  (d)        => api.post('/delivery/ping', d),
  // Missed-delivery complaints
  getComplaints:    ()      => api.get('/complaints'),
  createComplaint:  (d)     => api.post('/complaints', d),
  getComplaintWeeks: ()     => api.get('/complaints/weeks'),
  getComplaintRouteWeek: (route_id, iso_year, iso_week) => api.get('/complaints/route-week', { params: { route_id, iso_year, iso_week } }),
  acceptComplaint:  (id)    => api.post(`/complaints/${id}/accept`),
  resolveComplaint: (id)    => api.post(`/complaints/${id}/resolve`),
  deleteComplaint:  (id)    => api.delete(`/complaints/${id}`),
  // Admin reports (KAN-14)
  getRidersDirectory: ()    => api.get('/admin/reports/riders'),
  getNetworkReport:   (week) => api.get('/admin/reports/network', { params: week ? { week } : {} }),
  getRiderPerformance: (range) => api.get('/admin/reports/rider-performance', { params: range }), // range: { from, to }
  getComplaintsOverview: (range) => api.get('/admin/reports/complaints', { params: range }),
  // Route owner reports (KAN-13)
  getOwnerWeekly:     (week) => api.get('/owner/reports/weekly', { params: week ? { week } : {} }),
  getOwnerRiderPerformance: (range) => api.get('/owner/reports/rider-performance', { params: range }),
  getOwnerComplaintsLog: (range) => api.get('/owner/reports/complaints', { params: range }),
  // Rider reports (KAN-41)
  getMyWeek:          ()       => api.get('/rider/reports/week'),
  getMyHistory:       (before) => api.get('/rider/reports/history', { params: before ? { before } : {} }),
  // Weekly insert lists (KAN-67). file: a data URL (a shrunk photo, or a PDF)
  getInserts:         ()       => api.get('/inserts'),
  readInsertPaper:    (file)   => api.post('/inserts/read', { file }),
  createInsertList:   (d)      => api.post('/inserts', d),
  getInsertList:      (id)     => api.get(`/inserts/${id}`),
  getInsertPhoto:     (id)     => api.get(`/inserts/${id}/photo`, { responseType: 'blob' }),
  updateInsertList:   (id, d)  => api.put(`/inserts/${id}`, d),
  publishInsertList:  (id, { replace = false, anyway = false } = {}) => api.post(`/inserts/${id}/publish`, { replace, anyway }),
  deleteInsertList:   (id)     => api.delete(`/inserts/${id}`),
  getRouteInserts:    (routeId) => api.get(`/inserts/route/${routeId}/current`),
  getInsertUsage:     ()       => api.get('/inserts/usage'),
  // Sorting this delivery week (KAN-68). eta: an ISO time
  getSorting:         ()       => api.get('/sorting'),
  getRouteSorting:    (id)     => api.get(`/sorting/route/${id}`),
  startSorting:       (id, eta) => api.post(`/sorting/route/${id}/start`, { eta }),
  setSortingEta:      (id, eta) => api.post(`/sorting/route/${id}/eta`, { eta }),
  markSorted:         (id)     => api.post(`/sorting/route/${id}/ready`),
  undoSorted:         (id)     => api.post(`/sorting/route/${id}/undo`),
  // Monthly payouts of riders and sorters (KAN-69). month: "2026-12"
  getPayoutMonths:    ()       => api.get('/payouts/months'),
  getPayouts:         (month, owner_id) => api.get('/payouts', { params: { month, ...(owner_id && { owner_id }) } }),
  // format: 'csv' or 'pdf' (KAN-70); user_id: only that person
  exportPayouts:      (month, owner_id, format = 'csv', user_id) => api.get('/payouts/export', { params: { month, format, ...(owner_id && { owner_id }), ...(user_id && { user_id }) }, responseType: 'blob' }),
  exportMyPay:        (month)  => api.get('/payouts/mine/export', { params: { month }, responseType: 'blob' }),
  getMyPay:           (month)  => api.get('/payouts/mine', { params: { month } }),
  addPayoutAdjustment: (d)     => api.post('/payouts/adjustments', d),   // { month, user_id, amount, note }
  deletePayoutAdjustment: (id) => api.delete(`/payouts/adjustments/${id}`),
  markPaid:           (month, user_id) => api.post('/payouts/paid', { month, user_id }),
  unmarkPaid:         (month, owner_id, user_id) => api.delete('/payouts/paid', { params: { month, owner_id, user_id } }),
};
