// KAN-71: when a route was last completed, shown next to its "Completed" status for every role, and to sorters as
// "Last completed". Times are Helsinki time. All API calls are mocked (no DB).
const { test, expect } = require('@playwright/test');

const WEEK = { iso_year: 2026, iso_week: 51 };
const AT = '2026-12-10T19:40:00Z';   // Thu 10.12. 21:40 in Helsinki
const ROUTES = [
  { id: 4, name: 'Kortela [28-28401]', status: 'completed', completed_at: AT, stop_count: 3, delivered_count: 3, owner_name: 'Leena Owner', rider_name: 'Aino Rider' },
  // restarted after an earlier completion: not "Completed" now, so no date
  { id: 5, name: 'Hiukkavaara [28-28402]', status: 'ongoing', completed_at: '2026-12-03T19:00:00Z', stop_count: 3, delivered_count: 1, owner_name: 'Leena Owner', rider_name: 'Aino Rider' },
  { id: 6, name: 'Kaakkuri [28-28403]', status: 'not_started', completed_at: null, stop_count: 2, delivered_count: 0, owner_name: 'Leena Owner' },
];

async function open(page, user, url) {
  await page.addInitScript((u) => { localStorage.setItem('kp_token', 'test-token'); localStorage.setItem('kp_user', JSON.stringify(u)); }, user);
  await page.route('**/api/**', async (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === '/api/routes') return r.fulfill({ json: ROUTES });
    if (path === '/api/sorting') return r.fulfill({ json: { week: WEEK, routes: ROUTES.map(x => ({ id: x.id, name: x.name, completed_at: x.completed_at, has_sorter: true, sorting: null, inserts: null })) } });
    return r.fulfill({ json: [] });
  });
  await page.goto(url);
}

const onlyCompleted = async (page) => {
  await expect(page.getByTestId('completed-at')).toHaveCount(1);
  await expect(page.getByTestId('completed-at')).toHaveText('Thu 10.12. 21:40');
};

test('rider sees the completed date on the card and in the list view', async ({ page }) => {
  await open(page, { id: 5, name: 'Aino Rider', role: 'rider' }, '/rider');
  await onlyCompleted(page);
  await page.getByRole('button', { name: 'List' }).click();
  await onlyCompleted(page);
});

test('route owner sees the completed date on Home and on the Routes page', async ({ page }) => {
  await open(page, { id: 2, name: 'Leena Owner', role: 'route_owner', roles: ['route_owner'] }, '/owner');
  await onlyCompleted(page);
  await page.getByRole('button', { name: 'List' }).click();
  await onlyCompleted(page);
  await page.goto('/owner/routes');
  await onlyCompleted(page);
});

test('admin sees the completed date on the Routes page', async ({ page }) => {
  await open(page, { id: 1, name: 'Admin', role: 'admin' }, '/admin/routes');
  await onlyCompleted(page);
});

test('sorter sees "Last completed" on every route that has been completed before', async ({ page }) => {
  await open(page, { id: 9, name: 'Sanna Sorter', role: 'sorter' }, '/sorter');
  await expect(page.getByTestId('sort-route')).toHaveCount(3);
  await expect(page.getByTestId('sort-route').nth(0).getByTestId('completed-at')).toHaveText('Last completed: Thu 10.12. 21:40');
  await expect(page.getByTestId('sort-route').nth(1).getByTestId('completed-at')).toHaveText('Last completed: Thu 3.12. 21:00');
  await expect(page.getByTestId('sort-route').nth(2).getByTestId('completed-at')).toHaveCount(0);
});
