// KAN-69: route prices and monthly payouts. The owner sets a route's prices, sees each rider's and sorter's month, adds
// adjustments and marks it paid; riders and sorters see their own pay; admin sees every owner. All API calls are mocked.
const { test, expect } = require('@playwright/test');

const OWNER = { id: 2, name: 'Leena Owner', role: 'route_owner', roles: ['route_owner'] };
const MONTHS = [{ year: 2027, month: 1, key: '2027-01' }, { year: 2026, month: 12, key: '2026-12' }];
const line = (o) => ({ kind: 'delivery', ref_id: 1, route_id: 4, route_name: 'Kortela [28-28401]', iso_year: 2026, iso_week: 49, at: '2026-12-01T19:00:00Z', price: 45, price_now: false, ...o });
const person = (o) => {
  const p = { user_id: 5, name: 'Aino Rider', lines: [line(), line({ ref_id: 2, iso_week: 50, at: '2026-12-08T19:00:00Z' })], adjustments: [], paid: null, missing_prices: 0, ...o };
  const sum = a => a.reduce((s, x) => s + (x.price ?? x.amount ?? 0), 0);
  return { ...p, deliveries: p.lines.filter(l => l.kind === 'delivery').length, sortings: p.lines.filter(l => l.kind === 'sorting').length,
    total: p.paid ? p.paid.total : sum(p.lines) + sum(p.adjustments) };
};

async function signIn(page, user) {
  await page.addInitScript((u) => { localStorage.setItem('kp_token', 'test-token'); localStorage.setItem('kp_user', JSON.stringify(u)); }, user);
}
const euros = s => s.replace(/\s/g, ' ');   // fi-FI uses a no-break space before €

test('owner sets a route\'s delivery and sorting prices', async ({ page }) => {
  const puts = [];
  await signIn(page, OWNER);
  await page.route('**/api/**', async (r) => {
    const path = new URL(r.request().url()).pathname, method = r.request().method();
    if (path === '/api/routes/4/prices') { const b = r.request().postDataJSON(); puts.push(b); return r.fulfill({ json: { id: 4, delivery_price: 45.5, sorting_price: 15 } }); }
    if (path === '/api/routes/4' && method === 'GET') return r.fulfill({ json: { id: 4, name: 'Kortela [28-28401]', owner_id: 2, status: 'not_started', stops: [], road_path: null, sorter_ids: [], delivery_price: null, sorting_price: null } });
    if (path === '/api/sorting/route/4') return r.fulfill({ json: { has_sorter: false, sorting: null } });
    return r.fulfill({ json: [] });
  });
  await page.goto('/owner/routes/4');
  const box = page.getByTestId('route-prices');
  await box.getByRole('textbox', { name: 'Delivery price' }).fill('45,50');
  await box.getByRole('textbox', { name: 'Sorting price' }).fill('15');
  await box.getByRole('button', { name: 'Save prices' }).click();
  await expect(box).toContainText('Saved. Weeks already delivered or sorted keep their price.');
  expect(puts).toEqual([{ delivery_price: '45,50', sorting_price: '15' }]);
});

test('owner sees a rider\'s month, adds a bonus and marks it paid', async ({ page }) => {
  const calls = { adjust: [], paid: [] };
  let people = [person()];
  await signIn(page, OWNER);
  page.on('dialog', d => d.accept());
  await page.route('**/api/**', async (r) => {
    const url = new URL(r.request().url()), path = url.pathname, method = r.request().method();
    const reply = () => r.fulfill({ json: { month: { year: 2027, month: 1 }, people } });
    if (path === '/api/payouts/months') return r.fulfill({ json: MONTHS });
    if (path === '/api/payouts' && method === 'GET') { expect(url.searchParams.get('month')).toBe('2027-01'); return reply(); }
    if (path === '/api/payouts/adjustments') {
      const b = r.request().postDataJSON(); calls.adjust.push(b);
      people = [person({ adjustments: [{ id: 1, amount: 20, note: b.note, created_at: '2027-01-05T10:00:00Z' }] })]; return reply();
    }
    if (path === '/api/payouts/paid') {
      calls.paid.push(r.request().postDataJSON());
      people = [person({ adjustments: people[0].adjustments, paid: { paid_at: '2027-01-31T10:00:00Z', paid_by_name: 'Leena', total: 110 } })]; return reply();
    }
    return r.fulfill({ json: [] });
  });
  await page.goto('/owner/reports/payouts');
  await expect(page.getByRole('tab', { name: 'Payouts' })).toHaveAttribute('aria-selected', 'true');
  const card = page.getByTestId('payout-person');
  await expect(card).toContainText('Aino Rider');
  await expect(card).toContainText('2 delivered · 0 sorted');
  expect(euros(await card.getByTestId('payout-total').innerText())).toBe('90,00 €');

  await card.getByRole('button', { name: /Aino Rider/ }).click();
  await expect(card.getByTestId('payout-line')).toHaveCount(2);
  await card.getByRole('textbox', { name: 'Adjustment amount' }).fill('20');
  await card.getByRole('textbox', { name: 'Adjustment note' }).fill('Christmas bonus');
  await card.getByRole('button', { name: 'Add' }).click();
  await expect(card.getByTestId('payout-adjustment')).toContainText('Christmas bonus');
  expect(calls.adjust).toEqual([{ month: '2027-01', user_id: 5, amount: '20', note: 'Christmas bonus' }]);
  expect(euros(await card.getByTestId('payout-total').innerText())).toBe('110,00 €');

  await card.getByRole('button', { name: /Mark as paid/ }).click();
  await expect(card).toContainText('Paid 31.1.');
  expect(calls.paid).toEqual([{ month: '2027-01', user_id: 5 }]);
  await expect(card.getByRole('button', { name: /Mark as paid/ })).toHaveCount(0);
  await expect(card.getByRole('textbox', { name: 'Adjustment amount' })).toHaveCount(0);
});

test('a route without a price is flagged', async ({ page }) => {
  await signIn(page, OWNER);
  await page.route('**/api/**', async (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === '/api/payouts/months') return r.fulfill({ json: MONTHS });
    if (path === '/api/payouts') return r.fulfill({ json: { month: { year: 2027, month: 1 }, people: [person({ lines: [line({ price: null, price_now: true })], missing_prices: 1 })] } });
    return r.fulfill({ json: [] });
  });
  await page.goto('/owner/reports/payouts');
  await expect(page.getByTestId('payout-person')).toContainText('1 route has no price set');
});

test('a rider sees only their own pay under My pay', async ({ page }) => {
  await signIn(page, { id: 5, name: 'Aino Rider', role: 'rider' });
  await page.route('**/api/**', async (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === '/api/payouts/months') return r.fulfill({ json: MONTHS });
    if (path === '/api/payouts/mine') return r.fulfill({ json: { month: { year: 2027, month: 1 }, owners: [{ owner_id: 2, owner_name: 'Leena Owner', pay: person() }] } });
    return r.fulfill({ json: [] });
  });
  await page.goto('/rider');
  await page.getByRole('button', { name: 'My pay' }).click();
  await expect(page).toHaveURL(/\/rider\/pay$/);
  const card = page.getByTestId('payout-person');
  await expect(card).toContainText('January 2027');
  await expect(card.getByTestId('payout-line')).toHaveCount(2);
  await expect(card.getByRole('button', { name: /Mark as paid/ })).toHaveCount(0);
});

test('admin sees every owner\'s payouts in Reports and can unlock a paid month', async ({ page }) => {
  const unlocks = [];
  await signIn(page, { id: 1, name: 'Admin', role: 'admin' });
  page.on('dialog', d => d.accept());
  await page.route('**/api/**', async (r) => {
    const url = new URL(r.request().url()), path = url.pathname, method = r.request().method();
    if (path === '/api/payouts/months') return r.fulfill({ json: MONTHS });
    if (path === '/api/payouts' && method === 'GET' && !url.searchParams.get('owner_id'))
      return r.fulfill({ json: { month: { year: 2027, month: 1 }, owners: [{ owner_id: 2, owner_name: 'Leena Owner', people: 1, paid: 1, total: 90, missing_prices: 0 }, { owner_id: 6, owner_name: 'Matti Owner', people: 2, paid: 0, total: 130, missing_prices: 0 }] } });
    if (path === '/api/payouts' && method === 'GET') return r.fulfill({ json: { month: { year: 2027, month: 1 }, people: [person({ paid: { paid_at: '2027-01-31T10:00:00Z', total: 90 } })] } });
    if (path === '/api/payouts/paid' && method === 'DELETE') { unlocks.push(Object.fromEntries(url.searchParams)); return r.fulfill({ json: { people: [person()] } }); }
    return r.fulfill({ json: [] });
  });
  await page.goto('/admin/reports/payouts');
  expect(euros(await page.getByTestId('payouts-all-total').innerText())).toBe('220,00 €');
  await expect(page.getByTestId('payout-owner')).toHaveCount(2);
  await page.getByTestId('payout-owner').first().click();
  const card = page.getByTestId('payout-person');
  await card.getByRole('button', { name: /Aino Rider/ }).click();
  await card.getByRole('button', { name: /Unlock/ }).click();
  await expect.poll(() => unlocks).toEqual([{ month: '2027-01', owner_id: '2', user_id: '5' }]);
  await expect(card.getByRole('button', { name: /Mark as paid/ })).toHaveCount(0);   // admin can't mark paid
});

// KAN-70: PDF export. The owner downloads the month or one person; a rider downloads their own pay.
const PDF = { status: 200, contentType: 'application/pdf', body: Buffer.from('%PDF-1.3\n%%EOF\n') };

test('owner downloads the month and one person as PDF', async ({ page }) => {
  const exports = [];
  await signIn(page, OWNER);
  await page.route('**/api/**', async (r) => {
    const url = new URL(r.request().url()), path = url.pathname;
    if (path === '/api/payouts/months') return r.fulfill({ json: MONTHS });
    if (path === '/api/payouts/export') { exports.push(Object.fromEntries(url.searchParams)); return r.fulfill(PDF); }
    if (path === '/api/payouts') return r.fulfill({ json: { month: { year: 2027, month: 1 }, people: [person()] } });
    return r.fulfill({ json: [] });
  });
  await page.goto('/owner/reports/payouts');
  let download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download PDF' }).click();
  expect((await download).suggestedFilename()).toBe('payouts-2027-01.pdf');
  expect(exports).toEqual([{ month: '2027-01', format: 'pdf' }]);

  const card = page.getByTestId('payout-person');
  await card.getByRole('button', { name: /Aino Rider/ }).click();
  download = page.waitForEvent('download');
  await card.getByRole('button', { name: 'PDF for Aino Rider' }).click();
  expect((await download).suggestedFilename()).toBe('payouts-2027-01-aino-rider.pdf');
  expect(exports[1]).toEqual({ month: '2027-01', format: 'pdf', user_id: '5' });
});

test('a rider downloads their own pay as PDF', async ({ page }) => {
  let asked = null;
  await signIn(page, { id: 5, name: 'Aino Rider', role: 'rider' });
  await page.route('**/api/**', async (r) => {
    const url = new URL(r.request().url()), path = url.pathname;
    if (path === '/api/payouts/months') return r.fulfill({ json: MONTHS });
    if (path === '/api/payouts/mine/export') { asked = url.searchParams.get('month'); return r.fulfill(PDF); }
    if (path === '/api/payouts/mine') return r.fulfill({ json: { month: { year: 2027, month: 1 }, owners: [{ owner_id: 2, owner_name: 'Leena Owner', pay: person() }] } });
    return r.fulfill({ json: [] });
  });
  await page.goto('/rider/pay');
  await expect(page.getByTestId('payout-person')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download CSV' })).toHaveCount(0);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download PDF' }).click();
  expect((await download).suggestedFilename()).toBe('my-pay-2027-01.pdf');
  expect(asked).toBe('2027-01');
});

test('admin downloads one owner\'s person as PDF', async ({ page }) => {
  const exports = [];
  await signIn(page, { id: 1, name: 'Admin', role: 'admin' });
  await page.route('**/api/**', async (r) => {
    const url = new URL(r.request().url()), path = url.pathname;
    if (path === '/api/payouts/months') return r.fulfill({ json: MONTHS });
    if (path === '/api/payouts/export') { exports.push(Object.fromEntries(url.searchParams)); return r.fulfill(PDF); }
    if (path === '/api/payouts' && !url.searchParams.get('owner_id'))
      return r.fulfill({ json: { month: { year: 2027, month: 1 }, owners: [{ owner_id: 2, owner_name: 'Leena Owner', people: 1, paid: 0, total: 90, missing_prices: 0 }] } });
    if (path === '/api/payouts') return r.fulfill({ json: { month: { year: 2027, month: 1 }, people: [person()] } });
    return r.fulfill({ json: [] });
  });
  await page.goto('/admin/reports/payouts');
  await page.getByTestId('payout-owner').click();
  const card = page.getByTestId('payout-person');
  await card.getByRole('button', { name: /Aino Rider/ }).click();
  const download = page.waitForEvent('download');
  await card.getByRole('button', { name: 'PDF for Aino Rider' }).click();
  await download;
  expect(exports).toEqual([{ month: '2027-01', format: 'pdf', owner_id: '2', user_id: '5' }]);
});
