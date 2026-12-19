import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStudentDashboardLink } from './studentDashboardLink.js';

test('missing tab falls back to Home without a warning', () => {
  assert.deepEqual(parseStudentDashboardLink('/dashboard'), {
    tab: 'home',
    section: null,
    itemId: null,
  });
});

test('unknown tabs and sections fall back to Home', () => {
  assert.deepEqual(parseStudentDashboardLink('/dashboard?tab=unknown'), {
    tab: 'home',
    section: null,
    itemId: null,
  });
  assert.deepEqual(parseStudentDashboardLink('/dashboard?tab=seller&section=private'), {
    tab: 'home',
    section: null,
    itemId: null,
  });
});

test('seller moderation deep links resolve the report ID and section', () => {
  assert.deepEqual(
    parseStudentDashboardLink('/dashboard?tab=seller&section=warnings&item=report-16'),
    { tab: 'seller', section: 'warnings', itemId: 16 },
  );
  assert.deepEqual(
    parseStudentDashboardLink('/dashboard?tab=seller&section=account-notices&item=report-16'),
    { tab: 'seller', section: 'account-notices', itemId: 16 },
  );
});

test('mode-based buyer and seller links map to dashboard sections', () => {
  assert.deepEqual(
    parseStudentDashboardLink('/dashboard?mode=buyer&tab=browse'),
    { tab: 'buyer', section: 'browse', itemId: null, mode: 'buyer' },
  );
  assert.deepEqual(
    parseStudentDashboardLink('/dashboard?mode=buyer&tab=marketplace'),
    { tab: 'buyer', section: 'search', itemId: null, mode: 'buyer' },
  );
  assert.deepEqual(
    parseStudentDashboardLink('/dashboard?mode=buyer&tab=payments'),
    { tab: 'buyer', section: 'payments', itemId: null, mode: 'buyer' },
  );
  assert.deepEqual(
    parseStudentDashboardLink('/dashboard?mode=buyer&tab=reports-support'),
    { tab: 'buyer', section: 'reports-support', itemId: null, mode: 'buyer' },
  );
  assert.deepEqual(
    parseStudentDashboardLink('/dashboard?mode=seller&tab=add_product'),
    { tab: 'seller', section: null, itemId: null, mode: 'seller', sellerDestination: 'add_product' },
  );
  assert.deepEqual(
    parseStudentDashboardLink('/dashboard?mode=seller&tab=customer_orders'),
    { tab: 'seller', section: null, itemId: null, mode: 'seller', sellerDestination: 'orders' },
  );
});

test('account path routes map to their dashboard sections', () => {
  assert.deepEqual(parseStudentDashboardLink('/dashboard/orders'), {
    tab: 'buyer',
    section: 'orders',
    itemId: null,
    mode: 'buyer',
  });
  assert.deepEqual(parseStudentDashboardLink('/dashboard/payments'), {
    tab: 'buyer',
    section: 'payments',
    itemId: null,
    mode: 'buyer',
  });
  assert.deepEqual(parseStudentDashboardLink('/dashboard/settings'), {
    tab: 'settings',
    section: null,
    itemId: null,
  });
  assert.deepEqual(parseStudentDashboardLink('/dashboard/support'), {
    tab: 'buyer',
    section: 'reports-support',
    itemId: null,
    mode: 'buyer',
  });
});

test('malformed notice IDs fall back safely', () => {
  assert.equal(
    parseStudentDashboardLink('/dashboard?tab=seller&section=warnings&item=SUP-0016').tab,
    'home',
  );
});

test('report and support deep links require numeric IDs', () => {
  assert.deepEqual(
    parseStudentDashboardLink('/dashboard?tab=buyer&section=reports-support&item=report-25'),
    { tab: 'buyer', section: 'reports-support', itemId: 25 },
  );
  assert.equal(
    parseStudentDashboardLink('/dashboard?tab=buyer&section=reports-support&item=SUP-0025').tab,
    'home',
  );
});
