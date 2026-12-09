// KAN-68: sorters. The sorter starts sorting with a ready time, marks the route sorted and can undo it; riders see when
// the bundle will be ready; the owner adds sorters and assigns them to routes. All API calls are mocked (no DB).
const { test, expect } = require('@playwright/test');

const WEEK = { iso_year: 2026, iso_week: 50 };
const SORTER = { id: 9, name: 'Sanna Sorter', role: 'sorter' };
const OWNER = { id: 2, name: 'Leena Owner', email: 'leena@example.com', role: 'route_owner', roles: ['route_owner'] };
const RIDER = { id: 5, name: 'Aino Rider', role: 'rider' };
const INSERTS = { distribution_date: '2026-12-09', items: [{ product: 'HANKKIJA', pcs: 199 }, { product: 'INTERSPORT', pcs: 199 }] };
const min = m => new Date(Date.now() + m * 60000).toISOString();

async function signIn(page, user) {
  await page.addInitScript((u) => { localStorage.setItem('kp_token', 'test-token'); localStorage.setItem('kp_user', JSON.stringify(u)); }, user);
}

async function openSorter(page) {
  const calls = { start: [], eta: [], ready: 0, undo: 0 };
  let sorting = null;
  await signIn(page, SORTER);
  page.on('dialog', d => d.accept());
  await page.route('**/api/**', async (r) => {
    const path = new URL(r.request().url()).pathname, method = r.request().method();
    const body = method === 'GET' ? null : r.request().postDataJSON?.() || {};
    const reply = () => r.fulfill({ json: { route_id: 4, week: WEEK, sorting } });
    if (path === '/api/sorting') return r.fulfill({ json: { week: WEEK, routes: [{ id: 4, name: 'Kortela [28-28401]', has_sorter: true, sorter_names: ['Sanna Sorter'], sorting, inserts: INSERTS }] } });
    if (path === '/api/sorting/route/4/start') { calls.start.push(body.eta); sorting = { status: 'sorting', eta: body.eta }; return reply(); }
    if (path === '/api/sorting/route/4/eta') { calls.eta.push(body.eta); sorting = { ...sorting, eta: body.eta }; return reply(); }
    if (path === '/api/sorting/route/4/ready') { calls.ready++; sorting = { ...sorting, status: 'ready', ready_at: new Date().toISOString() }; return reply(); }
    if (path === '/api/sorting/route/4/undo') { calls.undo++; sorting = { ...sorting, status: 'sorting', ready_at: null }; return reply(); }
    return r.fulfill({ json: [] });
  });
  await page.goto('/sorter');
  return calls;
}

test('sorter sees the route and its insert list, starts sorting with +1 h, marks it sorted and undoes it', async ({ page }) => {
  const calls = await openSorter(page);
  const card = page.getByTestId('sort-route');
  await expect(card).toContainText('Kortela [28-28401]');
  await expect(card.getByTestId('sorting-status')).toHaveText(/Not started/);
  await card.getByRole('button', { name: /This week's inserts \(2\)/ }).click();
  await expect(card.getByTestId('inserts-item')).toHaveText(['HANKKIJA199', 'INTERSPORT199']);

  await card.getByRole('button', { name: /Start sorting/ }).click();
  await card.getByRole('button', { name: '+1 h' }).click();
  await expect.poll(() => calls.start.length).toBe(1);
  const ahead = (new Date(calls.start[0]) - Date.now()) / 60000;
  expect(ahead).toBeGreaterThan(55); expect(ahead).toBeLessThan(61);
  await expect(card.getByTestId('sorting-status')).toHaveText(/Ready in (59 min|1 h 00 min)/);

  await card.getByRole('button', { name: 'Change time' }).click();
  await card.getByRole('button', { name: '+30 min' }).click();
  await expect.poll(() => calls.eta.length).toBe(1);
  await expect(card.getByTestId('sorting-status')).toHaveText(/Ready in (29|30) min/);

  await card.getByRole('button', { name: /Mark sorted/ }).click();
  await expect(card.getByTestId('sorting-status')).toHaveAttribute('data-state', 'ready');
  await expect(card.getByTestId('sorting-status')).toHaveText(/Ready ✓ since \d\d[.:]\d\d/);

  await card.getByRole('button', { name: /Undo sorted/ }).click();
  await expect.poll(() => calls.undo).toBe(1);
  await expect(card.getByTestId('sorting-status')).toHaveAttribute('data-state', 'sorting');
});

async function openRider(page, sorting) {
  await signIn(page, RIDER);
  await page.route('**/api/**', async (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === '/api/routes') return r.fulfill({ json: [{ id: 4, name: 'Kortela [28-28401]', status: 'not_started', stop_count: 3, delivered_count: 0 }] });
    if (path === '/api/sorting') return r.fulfill({ json: { week: WEEK, routes: [{ id: 4, name: 'Kortela [28-28401]', has_sorter: true, sorting }] } });
    return r.fulfill({ json: [] });
  });
  await page.goto('/rider');
}

test('rider sees "Ready in N min" on their route while it is being sorted', async ({ page }) => {
  await openRider(page, { status: 'sorting', eta: min(25) });
  await expect(page.getByTestId('sorting-status')).toHaveText(/Ready in (24|25) min/);
});

test('rider sees that sorting is late once the ready time has passed', async ({ page }) => {
  await openRider(page, { status: 'sorting', eta: min(-10) });
  await expect(page.getByTestId('sorting-status')).toHaveAttribute('data-state', 'late');
  await expect(page.getByTestId('sorting-status')).toHaveText(/Sorting is late \(expected/);
});

test('rider sees "Ready ✓" once the route is sorted', async ({ page }) => {
  await openRider(page, { status: 'ready', eta: min(-5), ready_at: min(-3) });
  await expect(page.getByTestId('sorting-status')).toHaveText(/Ready ✓ since/);
});

test('owner adds a sorter, and gives the Sorter role to themselves with their own email', async ({ page }) => {
  const calls = [];
  await signIn(page, OWNER);
  let sorters = [];
  await page.route('**/api/**', async (r) => {
    const path = new URL(r.request().url()).pathname, method = r.request().method();
    if (path === '/api/users/sorters' && method === 'POST') {
      const b = r.request().postDataJSON(); calls.push(b);
      const self = b.email === OWNER.email;
      const u = self ? { id: 2, name: OWNER.name, email: OWNER.email, kind: 'owner', self: true, existing: true } : { id: 9, name: b.name, email: b.email, kind: 'sorter' };
      sorters = [...sorters, u]; return r.fulfill({ status: 201, json: u });
    }
    if (path === '/api/users/sorters') return r.fulfill({ json: sorters });
    return r.fulfill({ json: [] });
  });
  await page.goto('/owner/sorters');
  await expect(page.getByRole('tab', { name: /Sorters/ })).toHaveAttribute('aria-selected', 'true');

  await page.getByRole('button', { name: 'Add sorter' }).click();
  await page.getByPlaceholder('Email address').fill('sanna@example.com');
  await page.getByPlaceholder('Full name').fill('Sanna Sorter');
  await page.getByPlaceholder('Password').fill('secret123');
  await page.getByRole('button', { name: 'Create Sorter' }).click();
  await expect(page.getByText('Sorter created')).toBeVisible();
  expect(calls[0]).toMatchObject({ email: 'sanna@example.com', name: 'Sanna Sorter', password: 'secret123' });

  await page.getByRole('button', { name: 'Add sorter' }).click();
  await page.getByPlaceholder('Email address').fill(OWNER.email);
  await expect(page.getByTestId('sorter-existing-note')).toContainText('your own email');
  await page.getByRole('button', { name: 'Give the Sorter role' }).click();
  await expect(page.getByText('You are now a sorter too')).toBeVisible();
  expect(calls[1]).toEqual({ email: OWNER.email });
  await expect(page.getByTestId('sorter-row')).toHaveCount(2);
});

test('owner assigns a sorter to a route on the route page', async ({ page }) => {
  const puts = [];
  await signIn(page, OWNER);
  let route = { id: 4, name: 'Kortela [28-28401]', owner_id: 2, status: 'not_started', stops: [], road_path: null, sorter_ids: [] };
  await page.route('**/api/**', async (r) => {
    const path = new URL(r.request().url()).pathname, method = r.request().method();
    if (path === '/api/routes/4/sorters') { const b = r.request().postDataJSON(); puts.push(b.sorter_ids); route = { ...route, sorter_ids: b.sorter_ids }; return r.fulfill({ json: route }); }
    if (path === '/api/routes/4' && method === 'GET') return r.fulfill({ json: route });
    if (path === '/api/users/sorters') return r.fulfill({ json: [{ id: 9, name: 'Sanna Sorter', email: 's@example.com', kind: 'sorter' }] });
    if (path === '/api/sorting/route/4') return r.fulfill({ json: { week: WEEK, route_id: 4, has_sorter: route.sorter_ids.length > 0, sorting: null } });
    return r.fulfill({ json: [] });
  });
  await page.goto('/owner/routes/4');
  const box = page.getByTestId('route-sorters');
  await box.getByRole('checkbox', { name: 'Sanna Sorter' }).check();
  await expect.poll(() => puts).toEqual([[9]]);
  await expect(box.getByTestId('sorting-status')).toHaveText(/Not started/);
});

test('the login screen offers the Sorting role', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('combobox').locator('option')).toContainText(['Sorting']);
});
