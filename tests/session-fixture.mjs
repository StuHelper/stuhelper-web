import { test as playwright, expect } from 'playwright/test';
import contributions from './fixtures/contribution.example.json' with { type: 'json' };
import { member } from './e2e/demo-fixture.mjs';

const verifiedSummary = { campus_eligibility: true, teacher_verified: false, identity_verified: false, evaluated_at: '2026-10-28T00:00:00Z', revision: 1, next_evaluation_at: null };

const capabilities = { api_version: 1, capabilities: ['catalog.read', 'guard.read', 'reviews.read', 'reviews.write', 'resources.read', 'resources.write', 'favorites.manage', 'groups.read', 'groups.manage', 'groups.configure', 'billing.manage', 'billing.membership', 'billing.wallet', 'billing.resource-unlock', 'notifications.inbox', 'open-platform.data', 'open-platform.manage', 'qq-binding.manage', 'qq-binding.connect', 'qq-binding.onebot', 'qq-binding.bot', 'search.query', 'information-query.query', 'storage.custody'] };
const acceptedDocument = slug => ({
  version: 'v1', digest: 'a'.repeat(64), url: '/legal/' + slug, required: false,
  receipt: { accepted_at: '2026-11-01T08:00:00Z', source: 'registration', request_id: '0'.repeat(32) },
});

// Defaults for secondary panels. The page's own routes take precedence.
function backgroundRead({ pathname, searchParams }) {
  switch (pathname) {
    case '/api/v1/system/capabilities': return { json: capabilities };
    case '/api/v1/catalog/objects':
      if (searchParams.get('kind') !== 'school') return;
      return { json: { items: [{ id: 'school', school_id: 'school', kind: 'school', name: 'Test University',
        credits: null, aliases: [], revision: 1, updated_at: '2026-10-27T00:00:00Z' }], next: '' } };
    case '/api/v1/catalog/objects/lookup':
      return { json: { items: [], missing_ids: (searchParams.get('ids') ?? '').split(',').filter(Boolean) } };
    case '/api/v1/verification/me/school-data': return { json: { state: 'inactive' } };
    case '/api/v1/verification/applications':
    case '/api/v1/verification/requests':
    case '/api/v1/verification/credentials':
    case '/api/v1/verification/teacher-credentials':
    case '/api/v1/verification/schools': return { json: [] };
    case '/api/v1/storage-contributions': return { json: { ...contributions.page, items: [], next_cursor: '' } };
    case '/api/v1/storage-contributions/policy': return { json: contributions.policy };
    case '/api/v1/storage-contributions/statistics': return { json: contributions.statistics };
    case '/api/v1/storage-contributions/options': return { json: contributions.options };
    case '/api/v1/profiles/me/closure': return { status: 404, json: { code: 'closure_not_found' } };
    case '/api/v1/qq-binding/me': return { json: { complete: false, onebot: { bound: false, revision: 0 },
      connect: { bound: false, revision: 0 }, qq_number: '', connect_login: false, number_mode: 'code', qq_number_verified: false } };
    case '/api/v1/auth/consent': return { json: { required: false, documents: { terms: acceptedDocument('terms'), privacy: acceptedDocument('privacy') } } };
    case '/api/v1/reviews/me/overview': return { json: { review_count: 0, draft_count: 0, pending_courses: { state: 'available', count: 0, items: [] } } };
    case '/api/v1/reviews/me/votes':
    case '/api/v1/favorites/folders':
    case '/api/v1/favorites/items': return { json: { items: [], next: '' } };
    case '/api/v1/resources/me/summary': return { json: { resource_count: 0 } };
    case '/api/v1/notifications':
    case '/api/v1/moderation/tasks/page': return { json: { items: [], next_cursor: '' } };
    case '/api/v1/reviews/presentation': return { json: { effective: { school_id: 'school', revision: 0, rating_texts: {} }, configured: null, source: 'default' } };
    case '/api/v1/billing/wallet': return { json: { points: 0, permanent_points: 0, expiring_points: 0, expiring_soon_points: 0, ivory_minor: 0, frozen_ivory_minor: 0, debt_points: 0, frozen: false } };
    case '/api/v1/resources/capabilities': return { status: 403, json: { code: 'forbidden' } };
  }
}

const base = playwright.extend({
  context: async ({ context }, use) => {
    const missing = new Set();
    await context.route('**/api/**', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === 'GET') {
        const response = backgroundRead(url);
        if (response) return route.fulfill(response);
      }
      const key = request.method() + ' ' + url.pathname;
      missing.add(key);
      await route.fulfill({ status: 501, json: { code: 'unmocked_fixture_route' } });
    });
    await use(context);
    expect([...missing], 'Unmocked API calls').toEqual([]);
  },
});

// These suites isolate business-page behavior with HTTP fixtures. The formal
// backend suite exercises actual login, current sessions and revocation.
export const test = base.extend({
  page: async ({ page }, use) => {
    await page.route('**/api/v1/auth/session', route => route.fulfill({
      status: 401, json: { code: 'unauthenticated' },
    }));
    await use(page);
  },
});

// Personal pages render for a signed-in session; the server still authorizes every request.
export const memberTest = base.extend({
  page: async ({ page }, use) => {
    await page.route('**/api/v1/auth/session', route => route.fulfill({ json: member }));
    await page.route('**/api/v1/auth/sessions', route => route.fulfill({ json: { items: [{
      id: 'a'.repeat(64), current: true, created_at: '2026-01-01T00:00:00Z', confirmed_at: '2026-01-01T00:00:00Z', expires_at: '2030-01-01T00:00:00Z',
    }] } }));
    await page.route('**/api/v1/auth/phone', route => route.fulfill({ json: { bound: true, masked_phone: '138****1234' } }));
    await page.route('**/api/v1/verification/summary{,?*}', route => route.fulfill({ json: verifiedSummary }));
    await page.route('**/api/v1/verification/email-transfer-consent', route => route.fulfill({ json: {
      document: { document_id: 'email-transfer', version: 'v1', digest: 'a'.repeat(64), url: 'https://example.invalid/legal/email-transfer/v1' },
      accepted: false,
    } }));
    // The navigation bell reads the unread count on every page. Suites about notifications register their own answer later, which wins.
    await page.route('**/api/v1/notifications/unread-count', route => route.fulfill({ json: {
      count: 0,
      by_box: { interaction: 0, review: 0, verification: 0, system: 0 },
      by_type: { interaction: 0, business: 0, security: 0, account: 0 },
    } }));
    await use(page);
  },
});
export { expect };
