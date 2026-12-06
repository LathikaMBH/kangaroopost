// KAN-66: in any order mode, a box the rider stops at is marked whichever side it is on, and a box reached along a
// crossing road is marked whatever its side. The rider's position is moved with setGeolocation; all API calls are
// mocked, so no DB or real accounts are used.
//
// The street runs east along latitude 61.128. Box 1 and box 2 are 5 m south of it, on the right when driving east.
// Box 3 is on a road crossing this one: its side bearing (90) points along the street.
const { test, expect } = require('@playwright/test');

const ROUTE_ID = 7;
const LAT = 61.128, M = 1 / 110540;                          // one metre of latitude
const at = (lng, north = 0) => ({ latitude: LAT + north * M, longitude: lng });
const STOPS = [
  { id: 1, route_id: ROUTE_ID, order_num: 1, address: '1 Koulukatu', lat: LAT - 5 * M, lng: 21.5110, type: 'mailbox', side_bearing: 180 },
  { id: 2, route_id: ROUTE_ID, order_num: 2, address: '7 Koulukatu', lat: LAT - 5 * M, lng: 21.5130, type: 'mailbox', side_bearing: 180 },
  { id: 3, route_id: ROUTE_ID, order_num: 3, address: '2 Kulmatie', lat: LAT, lng: 21.5150, type: 'mailbox', side_bearing: 90 },
];

async function open(page, context) {
  const calls = { deliver: [] };
  const delivered = new Set();
  let status = 'not_started';
  await context.setGeolocation(at(21.5100));
  await page.addInitScript(() => {
    localStorage.setItem('kp_token', 'test-token');
    localStorage.setItem('kp_user', JSON.stringify({ id: 1, name: 'Test Rider', role: 'rider' }));
  });
  await page.route('**/api/**', async (r) => {
    const path = new URL(r.request().url()).pathname, body = r.request().postDataJSON?.() || null;
    if (path === `/api/routes/${ROUTE_ID}` && r.request().method() === 'GET') {
      return r.fulfill({ json: { id: ROUTE_ID, name: 'Koulukatu', status, order_mode: null, road_path: null,
        stops: STOPS.map(s => ({ ...s, delivered: delivered.has(s.id) })) } });
    }
    if (path === `/api/delivery/start/${ROUTE_ID}`) { status = 'ongoing'; return r.fulfill({ json: {} }); }
    const del = path.match(/^\/api\/delivery\/stop\/(\d+)$/);
    if (del) {
      calls.deliver.push(Number(del[1])); delivered.add(Number(del[1]));
      return r.fulfill({ json: { stop: {}, routeCompleted: delivered.size === STOPS.length } });
    }
    return r.fulfill({ json: {} });
  });
  await page.goto(`/rider/navigate/${ROUTE_ID}`);
  await page.getByRole('button', { name: /Start Route/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('switch', { name: 'Deliver in any order' }).check();
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByTestId('any-order-card')).toBeVisible();
  return calls;
}

// move the rider through these positions, one GPS update each
async function drive(page, context, points) {
  for (const p of points) { await context.setGeolocation(p); await page.waitForTimeout(350); }
}

test('KAN-66 a box on the right is marked when the rider stops at it', async ({ page, context }) => {
  const calls = await open(page, context);
  await drive(page, context, [at(21.5105), at(21.5110)]);     // heading east, box 1 on the right, still moving
  expect(calls.deliver).toEqual([]);
  await drive(page, context, [at(21.5110, 0.3), at(21.5110)]); // stopped there
  await expect.poll(() => calls.deliver).toEqual([1]);
});

test('KAN-66 a box on the right is not marked when the rider drives past it', async ({ page, context }) => {
  const calls = await open(page, context);
  await drive(page, context, [at(21.5121), at(21.5124), at(21.5127), at(21.5130), at(21.5133), at(21.5136)]);
  await page.waitForTimeout(500);
  expect(calls.deliver).toEqual([]);
});

test('KAN-66 a box on a crossing road is marked whatever its side', async ({ page, context }) => {
  const calls = await open(page, context);
  await drive(page, context, [at(21.5140), at(21.5144), at(21.5148), at(21.5149)]);   // heading east, towards box 3
  await expect.poll(() => calls.deliver).toEqual([3]);
});
