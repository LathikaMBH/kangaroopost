// KAN-72: a route completed before this week's delivery window with no insert list published for the week shows
// "Insert not available" (no_inserts from the API) to every role, with its own status tile. All API calls are mocked.
const { test, expect } = require('@playwright/test');

const WEEK = { iso_year: 2026, iso_week: 51 };
const ROUTES = [
  { id: 4, name: 'Kortela [28-28401]', status: 'completed', no_inserts: true, completed_at: '2026-12-10T19:40:00Z', stop_count: 3, delivered_count: 3, owner_name: 'Leena Owner', rider_name: 'Aino Rider' },
  { id: 5, name: 'Hiukkavaara [28-28402]', status: 'not_started', no_inserts: false, completed_at: '2026-12-10T19:00:00Z', stop_count: 3, delivered_count: 0, owner_name: 'Leena Owner', rider_name: 'Aino Rider' },
  { id: 6, name: 'Kaakkuri [28-28403]', status: 'completed', no_inserts: false, completed_at: '2026-12-16T19:00:00Z', stop_count: 2, delivered_count: 2, owner_name: 'Leena Owner', rider_name: 'Aino Rider' },
];

async function open(page, user, url) {
  await page.addInitScript((u) => { localStorage.setItem('kp_token', 'test-token'); localStorage.setItem('kp_user', JSON.stringify(u)); }, user);
  await page.route('**/api/**', async (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === '/api/routes') return r.fulfill({ json: ROUTES });
    if (path === '/api/sorting') return r.fulfill({ json: { week: WEEK, routes: ROUTES.map(x => ({ id: x.id, name: x.name, completed_at: x.completed_at, no_inserts: x.no_inserts, has_sorter: true, sorting: null, inserts: null })) } });
    return r.fulfill({ json: [] });
  });
  await page.goto(url);
}

const OWNER = { id: 2, name: 'Leena Owner', role: 'route_owner', roles: ['route_owner'] };

test('route owner: the route shows "Insert not available", with its own tile that filters', async ({ page }) => {
  await open(page, OWNER, '/owner');
  await expect(page.getByText('Insert not available', { exact: true })).toHaveCount(2);   // tile + badge
  const tile = page.getByRole('button', { name: /1\s*Insert not available/ });
  await expect(page.getByRole('button', { name: /1\s*Completed/ })).toBeVisible();          // Kaakkuri only
  await tile.click();
  await expect(page.locator('.card', { hasText: 'Kortela' })).toBeVisible();
  await expect(page.locator('.card', { hasText: 'Hiukkavaara' })).toHaveCount(0);
  await page.getByRole('button', { name: 'List' }).click();
  await expect(page.getByText('Insert not available', { exact: true })).toHaveCount(2);   // tile + list status
});

test('route owner Routes page shows the status and filters by it', async ({ page }) => {
  await open(page, OWNER, '/owner/routes');
  await expect(page.locator('.badge-no_inserts')).toHaveText(['Insert not available']);
  await page.getByRole('button', { name: 'Insert not available' }).click();      // the filter chip
  await expect(page.locator('.badge')).toHaveText(['Insert not available']);
});

test('admin Routes page shows the status', async ({ page }) => {
  await open(page, { id: 1, name: 'Admin', role: 'admin' }, '/admin/routes');
  await expect(page).toHaveURL(/\/admin\/routes$/);
  await expect(page.locator('.card', { hasText: 'Kortela' })).toContainText('Insert not available');
  await expect(page.getByText('Insert not available', { exact: true })).toHaveCount(1);
});

test('rider sees "Insert not available" and can still start the route', async ({ page }) => {
  await open(page, { id: 5, name: 'Aino Rider', role: 'rider' }, '/rider');
  const card = page.locator('.card', { hasText: 'Kortela' });
  await expect(card.locator('.badge-no_inserts')).toHaveText('Insert not available');
  await expect(card.getByRole('button', { name: /Start Route/ })).toBeEnabled();
});

test('sorter sees "Insert not available" on that route only', async ({ page }) => {
  await open(page, { id: 9, name: 'Sanna Sorter', role: 'sorter' }, '/sorter');
  await expect(page.getByTestId('sort-route')).toHaveCount(3);
  await expect(page.getByTestId('sort-route').filter({ hasText: 'Kortela' }).locator('.badge-no_inserts')).toBeVisible();
  await expect(page.locator('.badge-no_inserts')).toHaveCount(1);
});
