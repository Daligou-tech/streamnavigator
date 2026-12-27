// The one place money leaves the account by itself.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.CRON_SECRET = 'cron';
process.env.STRIPE_SECRET_KEY = 'sk_test_x';

let world;
require('stripe');
require.cache[require.resolve('stripe')].exports = function FakeStripe() {
  return {
    checkout: { sessions: { retrieve: async () => ({ payment_intent: world.paymentIntent }) } },
    refunds: { create: async (params, options) => {
      if (world.refundError) throw world.refundError;
      world.refunds.push({ ...params, ...options });
      return { id: 're_1', amount: 7900 };
    } },
  };
};

// Applies the filters it is given, so a row the job has finished with is not
// found again on the next run.
function table(name) {
  const filters = [];
  let patch = null;
  let counting = false;
  const q = {
    select: (_c, opts) => { counting = !!(opts && opts.head); return q; },
    update: (p) => { patch = p; return q; },
    eq: (col, v) => { filters.push((r) => r[col] === v); return q; },
    not: (col) => { filters.push((r) => r[col] != null); return q; },
    order: () => q,
    limit: () => q,
    then: (resolve) => {
      const rows = (world.tables[name] || []).filter((r) => filters.every((f) => f(r)));
      if (patch) rows.forEach((r) => Object.assign(r, patch));
      resolve(counting ? { count: rows.length, error: world.countError || null } : { data: rows.map((r) => ({ ...r })), error: null });
    },
  };
  return q;
}
require('../api/_lib/supabaseAdmin').getSupabaseAdmin = () => ({ from: table });
require('../api/_lib/alerts').sendFailureAlert = async (a) => { world.alerts.push(a); };
const handler = require('../api/process-refunds');

function setUp({ row = {}, reports = [], ...rest } = {}) {
  world = {
    paymentIntent: 'pi_1', refunds: [], alerts: [],
    tables: {
      navigator_submissions: [{ id: 's1', product: 'hoa', status: 'failed', refund_state: 'due', stripe_checkout_session_id: 'cs_1', ...row }],
      navigator_reports: reports,
    },
    ...rest,
  };
}
async function run(authorization = 'Bearer cron') {
  let code;
  await handler({ headers: { authorization } }, { status(c) { code = c; return this; }, json() {} });
  return code;
}
const state = () => world.tables.navigator_submissions[0].refund_state;

test('a failed report is refunded once, however often the job runs', async () => {
  setUp();
  await run();
  await run();
  assert.equal(world.refunds.length, 1);
  assert.equal(world.refunds[0].payment_intent, 'pi_1');
  assert.equal(world.refunds[0].idempotencyKey, 'refund-s1');
  assert.equal(state(), 'refunded');
  assert.equal(world.alerts.length, 0);
});

test('nothing is refunded when a report exists, or when that cannot be checked', async () => {
  setUp({ reports: [{ id: 'r1', submission_id: 's1' }] });
  await run();
  assert.equal(world.refunds.length, 0);
  setUp({ countError: { message: 'down' } });
  await run();
  assert.equal(world.refunds.length, 0);
});

test('nothing is refunded unless the row is due, failed and paid', async () => {
  for (const row of [{ refund_state: null }, { status: 'processing' }, { stripe_checkout_session_id: null }]) {
    setUp({ row });
    await run();
    assert.equal(world.refunds.length, 0, JSON.stringify(row));
  }
});

test('a thin report is refunded and kept', async () => {
  setUp({ row: { status: 'complete', refund_state: 'due_thin_result' }, reports: [{ id: 'r1', submission_id: 's1' }] });
  await run();
  assert.equal(world.refunds.length, 1);
});

test('a payment already refunded by hand is recorded, not reported', async () => {
  setUp({ refundError: new Error('Charge ch_1 has already been refunded.') });
  await run();
  assert.equal(state(), 'refunded');
  assert.equal(world.alerts.length, 0);
});

test('a refund that cannot be made reaches a person', async () => {
  setUp({ refundError: new Error('Insufficient funds') });
  await run();
  assert.equal(state(), 'failed');
  assert.match(world.alerts[0].error, /Insufficient funds/);
  setUp({ paymentIntent: null });
  await run();
  assert.equal(state(), 'failed');
  assert.equal(world.alerts.length, 1);
});

test('Stripe being unreachable only delays the refund', async () => {
  setUp({ refundError: Object.assign(new Error('timeout'), { type: 'StripeConnectionError' }) });
  await run();
  assert.equal(state(), 'due');
  world.refundError = null;
  await run();
  assert.equal(world.refunds.length, 1);
});

test('only the scheduler can run it', async () => {
  setUp();
  assert.equal(await run('Bearer wrong'), 401);
  assert.equal(world.refunds.length, 0);
});
