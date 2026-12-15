// KAN-67: weekly insert lists. The owner uploads a paper, checks the list and publishes it; the rider sees product and
// pcs on the delivery screen. All API calls are mocked (no DB, no Claude), so the reading itself is not tested here.
const { test, expect } = require('@playwright/test');

const OWNER = { id: 2, name: 'Leena Owner', role: 'route_owner', roles: ['route_owner'] };
const RIDER = { id: 5, name: 'Aino Rider', role: 'rider' };
const ROUTES = [{ id: 4, name: 'Isoarontie [28-26606]', code: '28-26606' }, { id: 7, name: 'Kortela [28-28401]', code: '28-28401' }];
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const ITEMS = [{ product: 'HANKKIJA', weight_g: 16, pcs: 199, full_bundles: null, single_pcs: null },
               { product: 'LIDL_V1_JAN_LAU_JÄR', weight_g: 26, pcs: 199, full_bundles: null, single_pcs: null }];
const draft = (o) => ({ id: 1, route_id: 4, route_name: 'Isoarontie [28-26606]', route_code: '28-26606', owner_id: 2, iso_year: 2026, iso_week: 50,
  distribution_date: '2026-12-09', recipient_name: 'Herath', recipient_address: 'Kasvitarhanpolku 5, 26100 Rauma', employee_no: '614039',
  area_class: '2', total_products: 2, status: 'draft', has_photo: true, photo_deleted_at: null, items: ITEMS, item_count: 2, ...o });

async function openOwner(page, { read = draft(), conflict = false, notCompleted = false } = {}) {
  const calls = { read: [], put: [], publish: [] };
  let list = null;
  await page.addInitScript((u) => { localStorage.setItem('kp_token', 'test-token'); localStorage.setItem('kp_user', JSON.stringify(u)); }, OWNER);
  await page.route('**/api/**', async (r) => {
    const path = new URL(r.request().url()).pathname, method = r.request().method();
    const body = method === 'GET' ? null : r.request().postDataJSON?.() || {};
    if (path === '/api/inserts' && method === 'GET')
      return r.fulfill({ json: { week: { iso_year: 2026, iso_week: 50 }, routes: ROUTES, lists: list ? [{ ...list, item_count: list.items.length }] : [], reads: { used: 3, limit: 40 } } });
    if (path === '/api/inserts/read') { calls.read.push(body); list = { ...read }; return r.fulfill({ status: 201, json: { ...list, match: list.route_id ? 'matched' : 'unmatched' } }); }
    if (path === '/api/inserts/1/photo') return r.fulfill({ body: PNG, contentType: 'image/png' });
    if (path === '/api/inserts/1' && method === 'GET') return r.fulfill({ json: list });
    if (path === '/api/inserts/1' && method === 'PUT') {
      calls.put.push(body);
      const route = ROUTES.find(x => x.id === Number(body.route_id));
      list = { ...list, route_id: route?.id ?? null, route_name: route?.name ?? null, total_products: body.total_products === '' ? null : Number(body.total_products),
        items: body.items.filter(i => i.product).map(i => ({ ...i, pcs: i.pcs === '' ? null : Number(i.pcs) })) };
      return r.fulfill({ json: list });
    }
    if (path === '/api/inserts/1/publish') {
      calls.publish.push(body);
      if (conflict && !body.replace) return r.fulfill({ status: 409, json: { error: 'Isoarontie [28-26606] already has a list for week 50. Replace it?', exists: true } });
      if (notCompleted && !body.anyway) return r.fulfill({ status: 409, json: { not_completed: 'ongoing', error: "Isoarontie [28-26606] isn't completed yet. Its rider (or you, with End route) should complete it first. Publish anyway?" } });
      list = { ...list, status: 'published' }; return r.fulfill({ json: list });
    }
    return r.fulfill({ json: [] });
  });
  await page.goto('/owner/inserts');
  await expect(page.getByText('Papers read this month: 3 of 40')).toBeVisible();
  return calls;
}

const upload = page => page.getByTestId('insert-file').setInputFiles({ name: 'paper.png', mimeType: 'image/png', buffer: PNG });

test('owner uploads a paper, checks the matched list and publishes it', async ({ page }) => {
  const calls = await openOwner(page);
  await expect(page.getByTestId('insert-route')).toHaveCount(2);
  await expect(page.getByTestId('insert-route').first()).toContainText('Not uploaded');
  await upload(page);
  await expect(page).toHaveURL(/\/owner\/inserts\/1$/);
  expect(calls.read[0].file).toMatch(/^data:image\/jpeg;base64,/);          // shrunk to a JPEG on the phone
  await expect(page.getByTestId('insert-match')).toContainText('Isoarontie [28-26606]');
  await expect(page.getByAltText('Insert paper')).toBeVisible();
  await expect(page.getByTestId('insert-item')).toHaveCount(2);
  await expect(page.getByLabel('Product').nth(1)).toHaveValue('LIDL_V1_JAN_LAU_JÄR');
  await expect(page.getByTestId('insert-mismatch')).toHaveCount(0);
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(/\/owner\/inserts$/);
  expect(calls.put[0].route_id).toBe(4);
  expect(calls.publish).toEqual([{ replace: false, anyway: false }]);
  await expect(page.getByTestId('insert-route').first()).toContainText('Published · 2');
});

test('a paper whose code matches none of my routes: I pick the route before publishing', async ({ page }) => {
  const calls = await openOwner(page, { read: draft({ route_id: null, route_name: null, route_code: '99-99999' }) });
  await upload(page);
  await expect(page.getByTestId('insert-match')).toContainText('No route of yours has the code 99-99999');
  await page.getByLabel('Route').selectOption({ label: 'Kortela [28-28401]' });
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(/\/owner\/inserts$/);
  expect(calls.put[0].route_id).toBe('7');
  expect(calls.publish.length).toBe(1);
});

test('the list has fewer items than the paper\'s total: a warning, gone once the row is added', async ({ page }) => {
  await openOwner(page, { read: draft({ total_products: 3 }) });
  await upload(page);
  await expect(page.getByTestId('insert-mismatch')).toContainText('The paper says 3 products, the list has 2');
  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByLabel('Product').nth(2).fill('RUSTA');
  await page.getByLabel('Pcs').nth(2).fill('199');
  await expect(page.getByTestId('insert-mismatch')).toHaveCount(0);
});

test('publishing over an existing list asks before replacing it', async ({ page }) => {
  const calls = await openOwner(page, { conflict: true });
  await upload(page);
  let asked = '';
  page.once('dialog', d => { asked = d.message(); d.accept(); });
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(/\/owner\/inserts$/);
  expect(asked).toContain('already has a list for week 50');
  expect(calls.publish).toEqual([{ replace: false, anyway: false }, { replace: true, anyway: false }]);
});

// KAN-72: publishing starts the route's week; a route not completed yet is warned about first
test('publishing for a route that is not completed yet warns, and Publish anyway publishes', async ({ page }) => {
  const calls = await openOwner(page, { notCompleted: true });
  await upload(page);
  let asked = '';
  page.once('dialog', d => { asked = d.message(); d.accept(); });
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(/\/owner\/inserts$/);
  expect(asked).toContain("isn't completed yet");
  expect(calls.publish).toEqual([{ replace: false, anyway: false }, { replace: false, anyway: true }]);
});

test('cancelling the not-completed warning does not publish', async ({ page }) => {
  const calls = await openOwner(page, { notCompleted: true });
  await upload(page);
  page.once('dialog', d => d.dismiss());
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect.poll(() => calls.publish.length).toBe(1);
  await expect(page).toHaveURL(/\/owner\/inserts\/1$/);
});

async function openRider(page, inserts) {
  await page.addInitScript((u) => { localStorage.setItem('kp_token', 'test-token'); localStorage.setItem('kp_user', JSON.stringify(u)); }, RIDER);
  await page.route('**/api/**', (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === '/api/routes/7') return r.fulfill({ json: { id: 7, name: 'Kortela [28-28401]', status: 'not_started', road_path: null,
      stops: [{ id: 1, route_id: 7, order_num: 1, address: 'Koulukatu 1', lat: 61.128, lng: 21.511, type: 'mailbox', delivered: false }] } });
    if (path === '/api/inserts/route/7/current') return r.fulfill({ json: inserts });
    return r.fulfill({ json: {} });
  });
  await page.goto('/rider/navigate/7');
  await expect(page.getByRole('button', { name: /Start Route/ })).toBeVisible();
}

test('the rider sees this week\'s inserts: product and pcs only', async ({ page }) => {
  await openRider(page, { iso_year: 2026, iso_week: 50, distribution_date: '2026-12-09',
    items: [{ product: 'HANKKIJA', pcs: 199 }, { product: 'INTERSPORT', pcs: 150 }] });
  const card = page.getByTestId('inserts-card');
  await expect(card).toContainText("This week's inserts (2)");
  await expect(page.getByTestId('inserts-item')).toHaveCount(0);           // collapsed until tapped
  await card.getByRole('button').click();
  await expect(page.getByTestId('inserts-item')).toHaveCount(2);
  await expect(page.getByTestId('inserts-item').nth(1)).toHaveText('INTERSPORT150');
  await expect(card).not.toContainText(' g');
});

test('no card when the route has no list this week', async ({ page }) => {
  await openRider(page, null);
  await expect(page.getByTestId('inserts-card')).toHaveCount(0);
});

test('a rider cannot open the upload page', async ({ page }) => {
  await page.addInitScript((u) => { localStorage.setItem('kp_token', 'test-token'); localStorage.setItem('kp_user', JSON.stringify(u)); }, RIDER);
  await page.route('**/api/**', r => r.fulfill({ json: [] }));
  await page.goto('/owner/inserts');
  await expect(page).toHaveURL(/\/rider$/);
  await expect(page.getByTestId('insert-file')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Inserts' })).toHaveCount(0);
});
