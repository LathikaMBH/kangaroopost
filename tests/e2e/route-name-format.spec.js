// KAN-67: a route's name is "Name [route code]" (e.g. "Kortela [28-28401]") so the weekly insert paper finds its route.
// The route editor has a Name box and a Route code box and saves them as "Name [code]". All API calls are mocked.
const { test, expect } = require('@playwright/test');

const SATAKUNTA = { id: 1, name: 'Satakunta', cities: [{ id: 1, name: 'Rauma', route_count: 4 }] };
const STOP = { id: 1, route_id: 12, order_num: 1, address: 'Stop 1', lat: 61.128, lng: 21.511, type: 'mailbox' };

async function open(page, route) {
  const calls = { update: [] };
  await page.addInitScript(() => {
    localStorage.setItem('kp_token', 'test-token');
    localStorage.setItem('kp_user', JSON.stringify({ id: 5, name: 'Test Owner', role: 'route_owner' }));
  });
  await page.route('**/api/**', (r) => {
    const url = r.request().url(), method = r.request().method();
    if (url.endsWith('/api/areas')) return r.fulfill({ json: [SATAKUNTA] });
    if (url.endsWith(`/api/routes/${route.id}`) && method === 'PUT') { calls.update.push(r.request().postDataJSON()); return r.fulfill({ json: route }); }
    if (url.endsWith(`/api/routes/${route.id}`)) return r.fulfill({ json: route });
    return r.fulfill({ json: [] });
  });
  await page.goto(`/owner/routes/${route.id}/edit`);
  return calls;
}

const route = (name) => ({ id: 12, name, status: 'not_started', city_id: 1, city_name: 'Rauma', region_id: 1, region_name: 'Satakunta',
  stops: [STOP], road_path: null });

test('an existing route name is split into its name and route code', async ({ page }) => {
  await open(page, route('Kortela [28-28401]'));
  await expect(page.getByRole('textbox', { name: 'Route name' })).toHaveValue('Kortela');
  await expect(page.getByRole('textbox', { name: 'Route code' })).toHaveValue('28-28401');
});

test('saving joins the name and code as "Name [code]"', async ({ page }) => {
  const calls = await open(page, route('Kortela [28-28401]'));
  await expect(page.getByRole('textbox', { name: 'Route name' })).toHaveValue('Kortela');   // loaded
  await page.getByRole('textbox', { name: 'Route name' }).fill('Kortela North');
  await page.getByRole('button', { name: /Save Route/ }).click();
  await expect.poll(() => calls.update).toEqual([{ name: 'Kortela North [28-28401]', city_id: 1 }]);
});

test('a route without a code cannot be saved until the code is entered', async ({ page }) => {
  const calls = await open(page, route('R1'));
  await expect(page.getByRole('textbox', { name: 'Route name' })).toHaveValue('R1');
  await expect(page.getByRole('textbox', { name: 'Route code' })).toHaveValue('');
  let alerted = '';
  page.once('dialog', d => { alerted = d.message(); d.accept(); });
  await page.getByRole('button', { name: /Save Route/ }).click();
  await expect.poll(() => alerted).toContain('route code');
  expect(calls.update).toEqual([]);
  await page.getByRole('textbox', { name: 'Route code' }).fill('28_25104');
  await page.getByRole('button', { name: /Save Route/ }).click();
  await expect.poll(() => calls.update).toEqual([{ name: 'R1 [28_25104]', city_id: 1 }]);   // the server tidies it to 28-25104
});
