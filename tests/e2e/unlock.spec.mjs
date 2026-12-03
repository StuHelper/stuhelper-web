import fs from 'node:fs';
import { expect, memberTest as test } from '../session-fixture.mjs';
import { fixture, routes } from './resource-fixture.mjs';

const base = 'http://127.0.0.1:18787';
const catalogue = (info) => JSON.parse(fs.readFileSync(`src/locales/${info.project.metadata.locale}.json`, 'utf8'));
const fill = (text, values) => Object.entries(values).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, value), text);
const wallet = { points: 120, permanent_points: 120, expiring_points: 0, expiring_soon_points: 0, ivory_minor: 500, frozen_ivory_minor: 0, debt_points: 0, frozen: false };
const order = (state, extra = {}) => ({ id: 'order-1', kind: 'resource_unlock', state, amount_minor: 0, points: 80, reference: '', channel: '', reason: '', created_at: '2026-11-10T00:00:00Z', allocations: [], original_points: 80, original_amount_minor: 0, receipt_reference: '', failure_code: '', account: 'points', resource_id: 'resource', ...extra });

// A restricted resource the member can buy, and a billing server following billing 0.3.0.
// `states` lists what successive order reads return after the payment.
async function setup(page, info, options = {}) {
  const s = fixture();
  Object.assign(s.resource, { owned: false, download_allowed: false, access_reason: 'requirements_missing', available_methods: ['purchase'], unlock_reason: 'eligible', ...options.resource });
  await routes(page, s);
  const billing = { unlocks: [], priceReads: 0, reads: 0, price: 80, points: (options.wallet ?? wallet).points };
  await page.route('**/api/v1/billing/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/billing/resource-prices/resource') {
      billing.priceReads++;
      return route.fulfill({ json: { resource_id: 'resource', points: billing.price, ivory_minor: options.ivory ?? null } });
    }
    if (path === '/api/v1/billing/wallet') return route.fulfill({ json: { ...(options.wallet ?? wallet), points: billing.points, permanent_points: billing.points } });
    if (path === '/api/v1/billing/resource-unlocks') {
      billing.unlocks.push({ body: request.postDataJSON(), key: request.headers()['idempotency-key'] });
      if (options.unlockStatus) return route.fulfill({ status: options.unlockStatus, json: { code: options.unlockCode } });
      if (options.purchaseResponse) await options.purchaseResponse;
      const body = billing.unlocks.at(-1).body;
      const charge = body.account === 'points' ? billing.price : options.ivory;
      if (body.expected_amount < charge) return route.fulfill({ status: 409, json: { code: 'billing_conflict', reason: 'price_changed' } });
      if (body.account === 'points') billing.points -= charge;
      return route.fulfill({ json: order('paid', { amount_minor: charge, account: body.account }) });
    }
    if (path === '/api/v1/billing/orders/order-1') {
      const states = options.states ?? ['fulfilled'];
      const state = states[Math.min(billing.reads++, states.length - 1)];
      if (state === 'fulfilled') Object.assign(s.resource, { download_allowed: true, access_reason: 'allowed', available_methods: ['download'] });
      return route.fulfill({ json: order(state) });
    }
    return route.fallback();
  });
  await page.goto(`${base}/resources/items/resource?lang=${info.project.metadata.locale}`);
  return { all: catalogue(info), billing };
}

test('buying access waits for the grant before offering the download', async ({ page }, info) => {
  const { all, billing } = await setup(page, info, { states: ['paid', 'fulfilled'] });
  const u = all.resources.unlock;
  const price = fill(all.wallet.pointsAmount, { amount: new Intl.NumberFormat(info.project.metadata.locale).format(80) });
  await page.getByRole('button', { name: fill(u.buy, { price }), exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: all.common.confirm, exact: true }).click();
  await expect(page.getByText(u.done, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: all.resources.detail.download, exact: true })).toBeVisible();
  expect(billing.unlocks).toEqual([{ body: { resource_id: 'resource', account: 'points', expected_amount: 80 }, key: expect.any(String) }]);
});

test('leaving a resource while a purchase is pending ignores the late receipt', async ({ page }, info) => {
  let releasePurchase;
  const purchaseResponse = new Promise(resolve => { releasePurchase = resolve; });
  const { all, billing } = await setup(page, info, { purchaseResponse });
  const u = all.resources.unlock;
  await page.getByRole('button', { name: new RegExp(u.buy.replace('{price}', '.+')) }).click();
  await page.getByRole('dialog').getByRole('button', { name: all.common.confirm, exact: true }).click();
  await expect.poll(() => billing.unlocks.length).toBe(1);

  await page.getByRole('main').getByRole('link', { name: all.resources.detail.back, exact: true }).click();
  await expect(page).toHaveURL(url => url.pathname === '/resources');
  await expect(page.getByRole('heading', { name: u.title, exact: true })).toHaveCount(0);
  const unexpectedRead = page.waitForRequest('**/api/v1/billing/orders/order-1', { timeout: 2500 })
    .then(request => new URL(request.url()).pathname, error => {
      if (error.name !== 'TimeoutError') throw error;
      return null;
    });
  const receipt = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/billing/resource-unlocks');
  releasePurchase();
  expect(await (await receipt).finished()).toBeNull();

  expect(await unexpectedRead).toBeNull();
  expect(billing.reads).toBe(0);
  expect(billing.unlocks).toHaveLength(1);
  await expect(page.getByText(u.done, { exact: true })).toHaveCount(0);
});

test('a resource that cannot be delivered after payment reports the refund, not success', async ({ page }, info) => {
  const { all } = await setup(page, info, { states: ['refunded'] });
  const u = all.resources.unlock;
  await page.getByRole('button', { name: new RegExp(u.buy.replace('{price}', '.+')) }).click();
  await page.getByRole('dialog').getByRole('button', { name: all.common.confirm, exact: true }).click();
  await expect(page.getByText(u.refunded, { exact: true })).toBeVisible();
  await expect(page.getByText(u.done, { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: all.resources.detail.download, exact: true })).toHaveCount(0);
});

test('an insufficient balance names the missing amount and links to the wallet', async ({ page }, info) => {
  const { all } = await setup(page, info, { unlockStatus: 409, unlockCode: 'billing_insufficient_funds', wallet: { ...wallet, points: 50, permanent_points: 50 } });
  const u = all.resources.unlock;
  await page.getByRole('button', { name: new RegExp(u.buy.replace('{price}', '.+')) }).click();
  await page.getByRole('dialog').getByRole('button', { name: all.common.confirm, exact: true }).click();
  const missing = fill(all.wallet.pointsAmount, { amount: new Intl.NumberFormat(info.project.metadata.locale).format(30) });
  await expect(page.getByText(fill(u.short, { amount: missing }), { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: u.toWallet, exact: true })).toHaveAttribute('href', '/me/wallet');
});

test('either account can be chosen when both prices are set', async ({ page }, info) => {
  const { all, billing } = await setup(page, info, { ivory: 250 });
  await page.getByRole('radio', { name: '2.50 Ivory', exact: true }).check();
  await page.getByRole('button', { name: /2\.50 Ivory/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: all.common.confirm, exact: true }).click();
  await expect.poll(() => billing.unlocks.length).toBe(1);
  expect(billing.unlocks[0].body).toEqual({ resource_id: 'resource', account: 'ivory', expected_amount: 250 });
});

test('unlock panel displays current balance up front and cancels without charging', async ({ page }, info) => {
  const { all, billing } = await setup(page, info, { ivory: 250 });
  const u = all.resources.unlock;
  const available = fill(all.wallet.pointsAmount, { amount: new Intl.NumberFormat(info.project.metadata.locale).format(120) });
  await expect(page.getByText(fill(u.currentBalance, { balance: available }), { exact: true })).toBeVisible();
  await page.getByRole('button', { name: new RegExp(u.buy.replace('{price}', '.+')) }).click();
  await expect(page.getByRole('dialog')).toContainText(available);
  await page.getByRole('dialog').getByRole('button', { name: all.common.cancel, exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(billing.unlocks).toHaveLength(0);
});

test('resource price increases require a fresh confirmation and decreases charge the lower price', async ({ page }, info) => {
  const { all, billing } = await setup(page, info);
  const u = all.resources.unlock;
  const pointPrice = (amount) => fill(all.wallet.pointsAmount, { amount: new Intl.NumberFormat(info.project.metadata.locale).format(amount) });
  const buy = (amount) => page.getByRole('button', { name: fill(u.buy, { price: pointPrice(amount) }), exact: true });
  const dialog = page.getByRole('dialog');
  await buy(80).click();
  billing.price = 100;
  await dialog.getByRole('button', { name: all.common.confirm, exact: true }).click();
  await expect.poll(() => billing.unlocks[0]?.body).toEqual({ resource_id: 'resource', account: 'points', expected_amount: 80 });
  await expect(buy(100)).toBeVisible();
  expect(billing.unlocks).toHaveLength(1);
  expect(billing.points).toBe(120);
  await buy(100).click();
  billing.price = 90;
  await dialog.getByRole('button', { name: all.common.confirm, exact: true }).click();
  await expect(page.getByText(u.done, { exact: true })).toBeVisible();
  expect(billing.unlocks[1].body).toEqual({ resource_id: 'resource', account: 'points', expected_amount: 100 });
  expect(billing.unlocks[0].key).not.toBe(billing.unlocks[1].key);
  expect(billing.points).toBe(30);
});

test('an existing resource entitlement cannot be bought again when download qualification is unavailable', async ({ page }, info) => {
  const { all, billing } = await setup(page, info, { resource: { access_reason: 'service_unavailable', available_methods: [], unlock_reason: 'purchase_unavailable' } });
  await expect(page.getByRole('heading', { name: 'Fixture notes' }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: all.resources.unlock.title, exact: true })).toHaveCount(0);
  expect(billing.priceReads).toBe(0);
  expect(billing.unlocks).toEqual([]);
});
