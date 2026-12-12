import fs from 'node:fs';
import { expect, memberTest as test } from '../session-fixture.mjs';

const base = 'http://127.0.0.1:18787';
const catalogue = (info) => JSON.parse(fs.readFileSync(`src/locales/${info.project.metadata.locale}.json`, 'utf8'));
const fill = (text, values) => Object.entries(values).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, value), text);
const ivory = (info, minor) => new Intl.NumberFormat(info.project.metadata.locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minor / 100);
const number = (info, value) => new Intl.NumberFormat(info.project.metadata.locale).format(value);
const cny = (info, minor) => new Intl.NumberFormat(info.project.metadata.locale, { style: 'currency', currency: 'CNY' }).format(minor / 100);
const order = (values) => ({ points: 0, reference: '', channel: '', reason: '', created_at: '2026-11-01T00:00:00Z', allocations: [], original_points: 0, original_amount_minor: 0, receipt_reference: '', failure_code: '', ...values });

// Billing server following the billing contract. Writes are recorded with their idempotency keys.
async function billing(page, options = {}) {
  await page.route('**/api/v1/system/capabilities', route => route.fulfill({ json: { api_version: 1, capabilities: ['billing.wallet', options.ledgerOnly ? 'billing.ledger-only' : 'billing.commerce'] } }));
  const state = {
    wallet: { points: 133, permanent_points: 125, expiring_points: 8, expiring_soon_points: 0, ivory_minor: 2000, frozen_ivory_minor: 0, debt_points: 0, frozen: false, ...options.wallet },
    channels: options.channels ?? [{ id: 'demo-pay', enabled: true, amounts_minor: [1000, 3000], original_refunds: true }],
    offers: options.offers ?? [{ id: 'points-120', enabled: true, amount_minor: 1000, points: 120, valid_seconds: 30 * 86400, version: 3 }, { id: 'points-400', enabled: true, amount_minor: 3000, points: 400, valid_seconds: 0, version: 1 }],
    orders: options.orders ?? [order({ id: 'paid', kind: 'topup', state: 'succeeded', amount_minor: 3000, refundable_amount_minor: 3000, channel: 'demo-pay' })],
    reads: [],
    writes: [],
    topupFailures: options.topupFailures ?? 0,
  };
  const cancellationReceipts = new Map();
  await page.route('**/api/v1/billing/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/v1/billing', '');
    if (request.method() === 'GET') {
      state.reads.push(path);
      if (path === '/wallet') return route.fulfill({ json: state.wallet });
      if (path === '/lots') return route.fulfill({ json: { items: [{ id: 'lot', asset: 'points', original: 8, remaining: 8, held: 0, expired: 0, consumed: 0, expires_at: '2026-11-20T00:00:00Z', created_at: '2026-11-01T00:00:00Z' }], next: '' } });
      if (path === '/ledger') return route.fulfill({ json: { items: [{ id: 'e1', asset: 'points', kind: 'reward', amount: 8, reference: 'r', created_at: '2026-11-02T00:00:00Z' }, { id: 'e2', asset: 'ivory', kind: 'topup', amount: 3000, reference: 'paid', created_at: '2026-11-01T00:00:00Z' }], next: '' } });
      if (path === '/orders') return route.fulfill({ json: { items: state.orders, next: '' } });
      if (path === '/channels') return route.fulfill({ json: { items: state.channels } });
      if (path === '/offers') return route.fulfill({ json: { items: state.offers } });
      if (path === '/rewards') return route.fulfill({ json: options.rewards ?? { items: [], next: '' } });
      if (path === '/reward-rules') return route.fulfill({ json: options.rewardRules ?? { items: [], next: '' } });
    }
    const body = request.postData() ? request.postDataJSON() : undefined;
    state.writes.push({ path, body, key: request.headers()['idempotency-key'] });
    if (path === '/topups') {
      if (state.topupFailures-- > 0) return route.abort('failed');
      const created = order({ id: 'new-topup', kind: 'topup', state: 'awaiting_payment', amount_minor: body.amount_minor, channel: body.channel, payment_instruction: { type: 'qr_code', content: 'https://pay.example.invalid/new-topup', expires_at: '2030-01-01T00:00:00Z' } });
      state.orders = [created, ...state.orders];
      return route.fulfill({ json: created });
    }
    if (path === '/orders/new-topup/refresh') {
      state.wallet = { ...state.wallet, ivory_minor: state.wallet.ivory_minor + 3000 };
      return route.fulfill({ json: order({ ...state.orders[0], state: 'succeeded' }) });
    }
    if (path === '/purchases') {
      const offer = state.offers.find((item) => item.id === body.offer_id);
      state.wallet = { ...state.wallet, ivory_minor: state.wallet.ivory_minor - offer.amount_minor, points: state.wallet.points + offer.points, permanent_points: state.wallet.permanent_points + (offer.valid_seconds ? 0 : offer.points), expiring_points: state.wallet.expiring_points + (offer.valid_seconds ? offer.points : 0) };
      return route.fulfill({ json: order({ id: 'purchase', kind: 'purchase', state: 'succeeded', amount_minor: offer.amount_minor, points: offer.points, reference: offer.id }) });
    }
    if (path === '/refunds') {
      const created = order({ id: 'refund', kind: 'refund', state: 'awaiting_details', amount_minor: body.amount_minor, reference: body.topup_id, reason: body.reason });
      state.orders = [created, ...state.orders];
      return route.fulfill({ json: created });
    }
    if (path === '/refunds/refund/receipt') {
      state.orders = state.orders.map((item) => (item.id === 'refund' ? { ...item, state: 'awaiting_manual', receipt_reference: body.receipt_reference } : item));
      return route.fulfill({ json: state.orders[0] });
    }
    const cancelling = state.orders.find((row) => path === `/refunds/${row.id}/cancel`);
    if (cancelling) {
      const key = request.headers()['idempotency-key'];
      if (cancellationReceipts.has(key)) return route.fulfill({ json: cancellationReceipts.get(key) });
      if (!['submitted', 'awaiting_details'].includes(cancelling.state)) return route.fulfill({ status: 409, json: { code: 'billing_conflict', reason: 'invalid_state' } });
      cancelling.state = 'cancelled';
      state.wallet.ivory_minor += cancelling.amount_minor;
      state.wallet.frozen_ivory_minor -= cancelling.amount_minor;
      cancellationReceipts.set(key, { ...cancelling });
      if (options.dropFirstCancellation) return route.abort('failed');
      return route.fulfill({ json: cancelling });
    }
    return route.fulfill({ status: 404, json: { code: 'billing_not_found' } });
  });
  return state;
}

test('top-up shows the price before paying, retries an unknown result once and credits after confirmation', async ({ page }, info) => {
  const all = catalogue(info), w = all.wallet, state = await billing(page, { topupFailures: 1 });
  await page.goto(`${base}/me/wallet?lang=${info.project.metadata.locale}`);
  await expect(page.getByText(ivory(info, 2000), { exact: true })).toBeVisible();
  await expect(page.getByText(number(info, 133), { exact: true })).toBeVisible();
  await expect(page.getByText(fill(w.entryKind.reward, {}), { exact: true })).toBeVisible();
  await page.getByRole('button', { name: w.topup.action, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText(cny(info, 3000), { exact: true }).click();
  await expect(dialog.getByText(fill(w.topup.confirm, { price: cny(info, 3000), amount: ivory(info, 3000), channel: 'demo-pay' }), { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: fill(w.topup.pay, { price: cny(info, 3000) }), exact: true }).click();
  await expect(dialog.getByText(all.common.uncertain, { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: all.common.retryOriginal, exact: true }).click();
  await expect(dialog.getByRole('img', { name: fill(w.topup.qrAlt, { channel: 'demo-pay' }) })).toBeVisible();
  const topups = state.writes.filter((write) => write.path === '/topups');
  expect(topups).toHaveLength(2);
  expect(topups[1]).toEqual(topups[0]);
  expect(topups[0].body).toEqual({ channel: 'demo-pay', amount_minor: 3000 });
  await dialog.getByRole('button', { name: w.topup.check, exact: true }).click();
  await expect(page.getByText(fill(w.topup.credited, { amount: ivory(info, 3000) }), { exact: true })).toBeVisible();
  await expect(page.getByText(ivory(info, 5000), { exact: true })).toBeVisible();
});

test('points redemption confirms Ivory, points and validity, and offers beyond the balance stay unavailable', async ({ page }, info) => {
  const w = catalogue(info).wallet, state = await billing(page);
  await page.goto(`${base}/me/wallet?lang=${info.project.metadata.locale}`);
  await page.getByRole('button', { name: w.buy.action, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('radio', { name: new RegExp(number(info, 400)) })).toBeDisabled();
  await expect(dialog.getByText(new RegExp(fill(w.buy.validUntil, { date: '.+' })))).toBeVisible();
  await dialog.getByRole('button', { name: w.buy.submit, exact: true }).click();
  await expect(page.getByText(fill(w.buy.done, { points: number(info, 120) }), { exact: true })).toBeVisible();
  expect(state.writes).toEqual([{ path: '/purchases', body: { offer_id: 'points-120', version: 3 }, key: expect.any(String) }]);
});

test('without an enabled channel the page offers no top-up', async ({ page }, info) => {
  const w = catalogue(info).wallet;
  await billing(page, { channels: [{ id: 'demo-pay', enabled: false, amounts_minor: [1000], original_refunds: true }], orders: [] });
  await page.goto(`${base}/me/wallet?lang=${info.project.metadata.locale}`);
  await expect(page.getByText(w.topup.unavailable, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: w.topup.action, exact: true })).toHaveCount(0);
  await page.getByRole('tab', { name: w.tabs.orders, exact: true }).click();
  await expect(page.getByText(w.emptyOrders, { exact: true })).toBeVisible();
});

test('refund checks the amount, then asks for payout details when review requires them', async ({ page }, info) => {
  const all = catalogue(info), w = all.wallet;
  const state = await billing(page, { channels: [{ id: 'demo-pay', enabled: false, amounts_minor: [1000], original_refunds: true }] });
  await page.goto(`${base}/me/wallet?lang=${info.project.metadata.locale}`);
  await expect(page.getByText(w.topup.unavailable, { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: w.tabs.orders, exact: true }).click();
  await page.getByRole('button', { name: w.refund.action, exact: true }).click();
  const dialog = page.getByRole('dialog');
  const amount = dialog.getByLabel(w.refund.amount, { exact: true });
  await amount.fill('31');
  await expect(dialog.getByText(fill(w.refund.tooMuch, { amount: ivory(info, 3000) }), { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: w.refund.submit, exact: true })).toBeDisabled();
  await amount.fill('12.5');
  await dialog.getByLabel(w.refund.reason, { exact: true }).fill('Charged for the wrong amount.');
  await dialog.getByRole('button', { name: w.refund.submit, exact: true }).click();
  await expect(page.getByText(w.refund.submitted, { exact: true })).toBeVisible();
  expect(state.writes.at(-1)).toMatchObject({ path: '/refunds', body: { topup_id: 'paid', amount_minor: 1250, reason: 'Charged for the wrong amount.' } });
  await expect(page.getByText(w.state.awaiting_details, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: w.receipt.action, exact: true }).click();
  await page.getByRole('dialog').getByLabel(w.receipt.label, { exact: true }).fill('Synthetic account 01');
  await page.getByRole('dialog').getByRole('button', { name: all.common.submit, exact: true }).click();
  await expect(page.getByText(w.state.awaiting_manual, { exact: true })).toBeVisible();
  expect(state.writes.at(-1)).toMatchObject({ path: '/refunds/refund/receipt', body: { receipt_reference: 'Synthetic account 01' } });
});

test('a refund stores and replaces payout details without showing the stored account', async ({ page }, info) => {
  const all = catalogue(info), w = all.wallet, state = await billing(page);
  let record, writes = 0, reads = 0;
  await page.route('**/api/v1/billing/refunds/refund/payee', route => {
    if (route.request().method() === 'PUT') {
      record = route.request().postDataJSON();
      writes++;
      state.orders = state.orders.map(row => row.id === 'refund' ? { ...row, state: 'awaiting_manual' } : row);
    } else reads++;
    return route.fulfill({ json: { method: '***', name: '***', account: '***' } });
  });
  await page.goto(`${base}/me/wallet?lang=${info.project.metadata.locale}`);
  await page.getByRole('tab', { name: w.tabs.orders, exact: true }).click();
  await page.getByRole('button', { name: w.refund.action, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(w.refund.amount, { exact: true }).fill('1.00');
  await dialog.getByLabel(w.refund.reason, { exact: true }).fill('Fixture refund');
  await dialog.getByRole('checkbox', { name: w.payee.title, exact: true }).check();
  const payee = { method: 'test method', name: 'Fixture recipient', account: 'sample-01' };
  for (const [field, value] of Object.entries(payee)) await dialog.getByLabel(w.payee[field], { exact: true }).fill(value);
  await dialog.getByRole('button', { name: w.refund.submit, exact: true }).click();
  await expect.poll(() => state.writes.find(row => row.path === '/refunds')?.body.payee).toEqual(payee);
  await page.getByRole('button', { name: w.payee.title, exact: true }).click();
  await expect(dialog.getByText(w.payee.onFile, { exact: true })).toBeVisible();
  await expect(dialog.getByLabel(w.payee.account, { exact: true })).toHaveValue('');
  for (const [field, value] of Object.entries({ ...payee, account: 'sample-02' })) await dialog.getByLabel(w.payee[field], { exact: true }).fill(value);
  await dialog.getByRole('button', { name: all.common.submit, exact: true }).click();
  await expect(page.getByText(w.state.awaiting_manual, { exact: true })).toBeVisible();
  expect({ reads, writes, record }).toEqual({ reads: 1, writes: 1, record: { ...payee, account: 'sample-02' } });
});

test('ledger-only wallet shows history without making commerce requests', async ({ page }, info) => {
  const w = catalogue(info).wallet;
  const state = await billing(page, { ledgerOnly: true, orders: [
    order({ id: 'pending-topup', kind: 'topup', state: 'awaiting_payment', amount_minor: 3100, channel: 'demo-pay' }),
    order({ id: 'historical-refund', kind: 'refund', state: 'awaiting_details', amount_minor: 500 }),
    order({ id: 'refundable-topup', kind: 'topup', state: 'succeeded', amount_minor: 1000, refundable_amount_minor: 1000, channel: 'demo-pay' }),
  ] });
  await page.goto(`${base}/me/wallet?lang=${info.project.metadata.locale}`);
  await expect(page.getByText(w.entryKind.reward, { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: w.tabs.orders, exact: true }).click();
  await expect(page.getByText(w.state.awaiting_payment, { exact: true })).toBeVisible();
  await expect(page.getByText(w.state.awaiting_details, { exact: true })).toBeVisible();
  for (const name of [w.topup.action, w.buy.action, w.topup.resume, w.payee.title, w.refund.action, w.receipt.action, w.refund.withdraw].filter(Boolean)) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  }
  expect(state.reads).not.toContain('/channels');
  expect(state.reads).not.toContain('/offers');
  expect(state.writes).toEqual([]);
});

test('closing an order check keeps the next payment sheet on its own order', async ({ page }, info) => {
  const all = catalogue(info), w = all.wallet;
  await billing(page, { orders: [
    order({ id: 'first', kind: 'topup', state: 'awaiting_payment', amount_minor: 3100, channel: 'first-channel' }),
    order({ id: 'second', kind: 'topup', state: 'awaiting_payment', amount_minor: 4200, channel: 'second-channel' }),
  ] });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/billing/orders/first/refresh', async route => {
    await gate;
    await route.fulfill({ json: order({ id: 'first', kind: 'topup', state: 'succeeded', amount_minor: 3100, channel: 'first-channel' }) }).catch(() => {});
  });
  await page.goto(`${base}/me/wallet?lang=${info.project.metadata.locale}`);
  await page.getByRole('tab', { name: w.tabs.orders, exact: true }).click();
  const resume = page.getByRole('button', { name: w.topup.resume, exact: true });
  const dialog = page.getByRole('dialog');
  const check = dialog.getByRole('button', { name: w.topup.check, exact: true });
  await resume.first().click();
  const started = page.waitForRequest('**/billing/orders/first/refresh');
  await check.click();
  await started;
  try {
    await dialog.getByRole('button', { name: all.common.close, exact: true }).first().click();
    await resume.last().click();
    await expect(dialog.getByText(fill(w.topup.orderAmount, { price: cny(info, 4200), amount: ivory(info, 4200) }), { exact: true })).toBeVisible();
    // B may start its own check while A is still waiting for its response.
    await expect(check).toBeEnabled({ timeout: 1500 });
  } finally {
    release();
  }
  await expect(dialog.getByText(fill(w.topup.orderAmount, { price: cny(info, 4200), amount: ivory(info, 4200) }), { exact: true })).toBeVisible();
});

test('a manual-only or retired channel can be refunded up to the available balance', async ({ page }, info) => {
  const w = catalogue(info).wallet;
  const state = await billing(page, { channels: [{ id: 'other', enabled: true, amounts_minor: [1000], original_refunds: false }], orders: [
    order({ id: 'retired-topup', kind: 'topup', state: 'succeeded', amount_minor: 3100, refundable_amount_minor: 850, channel: 'retired' }),
    order({ id: 'manual-topup', kind: 'topup', state: 'succeeded', amount_minor: 2200, refundable_amount_minor: 600, channel: 'other' }),
    order({ id: 'spent-topup', kind: 'topup', state: 'succeeded', amount_minor: 2100, channel: 'other' }),
  ] });
  await page.goto(`${base}/me/wallet?lang=${info.project.metadata.locale}`);
  await page.getByRole('tab', { name: w.tabs.orders, exact: true }).click();
  const refund = page.getByRole('button', { name: w.refund.action, exact: true });
  await expect(refund).toHaveCount(2);
  await refund.first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel(w.refund.amount, { exact: true })).toHaveValue('8.50');
  await dialog.getByLabel(w.refund.amount, { exact: true }).fill('8.51');
  await expect(dialog.getByText(fill(w.refund.tooMuch, { amount: ivory(info, 850) }), { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: w.refund.submit, exact: true })).toBeDisabled();
  await dialog.getByLabel(w.refund.amount, { exact: true }).fill('8.50');
  await dialog.getByLabel(w.refund.reason, { exact: true }).fill('Synthetic payout');
  await dialog.getByRole('button', { name: w.refund.submit, exact: true }).click();
  await expect.poll(() => state.writes.at(-1)?.body).toEqual({ topup_id: 'retired-topup', amount_minor: 850, reason: 'Synthetic payout' });
});

test('withdrawing a pending refund retries the same request and releases the held balance', async ({ page }, info) => {
  const all = catalogue(info), w = all.wallet;
  const state = await billing(page, { dropFirstCancellation: true, wallet: { frozen_ivory_minor: 500, ivory_minor: 1500 }, orders: [
    order({ id: 'pending', kind: 'refund', state: 'submitted', amount_minor: 500 }),
    order({ id: 'being-paid', kind: 'refund', state: 'awaiting_manual', amount_minor: 300 }),
  ] });
  await page.goto(`${base}/me/wallet?lang=${info.project.metadata.locale}`);
  await page.getByRole('tab', { name: w.tabs.orders, exact: true }).click();
  const withdrawal = page.getByRole('button', { name: w.refund.withdraw, exact: true });
  await expect(withdrawal).toHaveCount(1);
  await withdrawal.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: all.common.confirm, exact: true }).click();
  await dialog.getByRole('button', { name: all.common.retryOriginal, exact: true }).click();
  await expect(page.getByText(w.state.cancelled, { exact: true })).toBeVisible();
  await expect(page.getByText(ivory(info, 2000), { exact: true })).toBeVisible();
  expect(state.writes).toEqual(Array(2).fill({ path: '/refunds/pending/cancel', body: undefined, key: state.writes[0].key }));
  expect(state.wallet.frozen_ivory_minor).toBe(0);
});

test('a refund entering payout during confirmation shows the refreshed state and keeps funds held', async ({ page }, info) => {
  const all = catalogue(info), w = all.wallet;
  const state = await billing(page, { wallet: { frozen_ivory_minor: 500, ivory_minor: 1500 }, orders: [
    order({ id: 'pending', kind: 'refund', state: 'awaiting_details', amount_minor: 500 }),
  ] });
  await page.goto(`${base}/me/wallet?lang=${info.project.metadata.locale}`);
  await page.getByRole('tab', { name: w.tabs.orders, exact: true }).click();
  const withdrawal = page.getByRole('button', { name: w.refund.withdraw, exact: true });
  await withdrawal.click();
  state.orders[0].state = 'awaiting_manual';
  await page.getByRole('dialog').getByRole('button', { name: all.common.confirm, exact: true }).click();
  await expect(page.getByText(w.refund.withdrawConflict, { exact: true })).toBeVisible();
  await expect(page.getByText(w.state.awaiting_manual, { exact: true })).toBeVisible();
  await expect(withdrawal).toHaveCount(0);
  expect(state.wallet.frozen_ivory_minor).toBe(500);
});

test('wallet uses the nearest expiry and seven-day amount from the authoritative balance', async ({ page }, info) => {
  const w = catalogue(info).wallet;
  const state = await billing(page, { ledgerOnly: true, wallet: { nearest_expires_at: '2031-06-03T00:00:00Z', expiring_soon_points: 8 } });
  await page.goto(`${base}/me/wallet?lang=${info.project.metadata.locale}`);
  const details = page.getByRole('list', { name: w.expiringTitle, exact: true });
  await expect(details).toContainText(fill(w.expiringSoon, { points: number(info, 8) }));
  await expect(details).toContainText(number(info, 2031).replace(/[^\p{N}]/gu, ''));
  expect(state.reads).not.toContain('/lots');
});

test('a ledger-only wallet shows past rewards and current rules without enabling trade', async ({ page }, info) => {
  const w = catalogue(info).wallet;
  const generatedId = 'rule-6c97a780-935d-4d9e-93e1-602f8b79f583';
  const legacyReward = { event_id: 'sample-event', rule_id: 'course-review', version: 2, points: 5, state: 'granted', occurred_at: '2026-11-10T00:00:00Z', lot_id: 'lot1', revoked: true, revoked_points: 3, debt_points: 2 };
  const legacyRule = { id: 'upload', points: 10, valid_seconds: 172800, period_seconds: 86400, limit: 3, object_scoped: false, granted_count: 1, remaining_count: 2 };
  const state = await billing(page, {
    ledgerOnly: true,
    rewards: { items: [legacyReward, { ...legacyReward, event_id: 'generated-rule-event', rule_id: generatedId, revoked: false }], next: '' },
    rewardRules: { items: [legacyRule, { ...legacyRule, id: generatedId, points: 7, granted_count: 2, remaining_count: 1 }], next: '' },
  });
  await page.goto(`${base}/me/wallet?lang=${info.project.metadata.locale}`);
  await expect(page.locator('html')).toHaveAttribute('dir', info.project.metadata.locale === 'ar-EG' ? 'rtl' : 'ltr');
  await page.getByRole('tab', { name: w.tabs.rewards, exact: true }).click();
  const history = page.getByRole('region', { name: w.rewards.history });
  const rules = page.getByRole('region', { name: w.rewards.rules });
  await expect(history.getByText('course-review', { exact: true })).toBeVisible();
  await expect(history.getByText(w.rewards.state.revoked, { exact: true })).toBeVisible();
  await expect(rules.getByText('upload', { exact: true })).toBeVisible();
  await expect(rules.getByText(fill(w.rewards.progress, { granted: number(info, 1), remaining: number(info, 2) }))).toBeVisible();
  await expect(page.getByText(generatedId, { exact: true })).toHaveCount(0);
  await expect(history.getByText(w.rewards.platformReward, { exact: true })).toBeVisible();
  await expect(rules.getByText(w.rewards.platformReward, { exact: true })).toBeVisible();
  expect(state.reads.filter(path => path === '/rewards' || path === '/reward-rules').sort()).toEqual(['/reward-rules', '/rewards']);
  expect(state.writes).toEqual([]);
});

test('order history shows the actual points charged for memberships and resource unlocks', async ({ page }, info) => {
  const w = catalogue(info).wallet;
  await billing(page, { ledgerOnly: true, orders: [
    order({ id: 'membership', kind: 'membership', state: 'fulfilled', amount_minor: 350, account: 'points' }),
    order({ id: 'unlock', kind: 'resource_unlock', state: 'fulfilled', amount_minor: 90, account: 'points' }),
  ] });
  await page.goto(`${base}/me/wallet?lang=${info.project.metadata.locale}`);
  await page.getByRole('tab', { name: w.tabs.orders, exact: true }).click();
  await expect(page.getByText(fill(w.orderTitle.membership, { price: fill(w.pointsAmount, { amount: number(info, 350) }) }), { exact: true })).toBeVisible();
  await expect(page.getByText(fill(w.orderTitle.resource_unlock, { price: fill(w.pointsAmount, { amount: number(info, 90) }) }), { exact: true })).toBeVisible();
});

test('a failed offers read keeps top-ups available and retries only the failed source', async ({ page }, info) => {
  const all = catalogue(info), state = await billing(page);
  await page.route('**/api/v1/billing/offers', route => route.fulfill({ status: 503, json: { code: 'unavailable' } }), { times: 1 });
  await page.goto('/me/wallet?lang=' + info.project.metadata.locale);
  await expect(page.getByRole('button', { name: all.wallet.topup.action, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: all.wallet.buy.action, exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: all.common.retry, exact: true }).click();
  await expect(page.getByRole('button', { name: all.wallet.buy.action, exact: true })).toBeVisible();
  expect(state.reads.filter(path => path === '/channels')).toHaveLength(1);
});

test('the payment sheet pauses automatic checks in a hidden tab and stops after settlement', async ({ page }, info) => {
  const w = catalogue(info).wallet;
  const state = await billing(page);
  await page.clock.install({ time: new Date('2026-11-01T01:00:00Z') });
  await page.goto('/me/wallet?lang=' + info.project.metadata.locale);
  await page.getByRole('button', { name: w.topup.action, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: fill(w.topup.pay, { price: cny(info, 1000) }), exact: true }).click();
  await expect(dialog.getByRole('img')).toBeVisible();
  const setVisibility = status => page.evaluate(value => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, status);
  const checks = () => state.writes.filter(entry => entry.path.endsWith('/refresh'));
  await setVisibility('hidden');
  await page.clock.fastForward(9000);
  await expect(dialog.getByRole('img')).toBeVisible();
  expect(checks()).toHaveLength(0);
  await setVisibility('visible');
  await page.clock.fastForward(5000);
  await expect(dialog.getByText(w.state.succeeded, { exact: true })).toBeVisible();
  await page.clock.fastForward(9000);
  expect(checks()).toHaveLength(1);
});

test('wallet tabs restore from the URL and fetch only the selected list', async ({ page }, info) => {
  const w = catalogue(info).wallet;
  const state = await billing(page);
  await page.goto('/me/wallet?tab=orders&lang=' + info.project.metadata.locale);
  await expect(page.getByRole('tab', { name: w.tabs.orders, exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText(w.state.succeeded, { exact: true })).toBeVisible();
  expect(state.reads).not.toContain('/ledger');
  await page.getByRole('tab', { name: w.tabs.rewards, exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe('rewards');
  await page.reload();
  await expect(page.getByRole('tab', { name: w.tabs.rewards, exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: w.tabs.ledger, exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.has('tab')).toBe(false);
});
