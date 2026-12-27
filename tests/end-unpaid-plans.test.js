// A plan nobody has paid for in two months ends, and only that one.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.CRON_SECRET = 'cron';
process.env.STRIPE_SECRET_KEY = 'sk_test_x';

const daysAgo = (n) => Date.now() / 1000 - n * 86400;
let rows;
let invoices;
require('stripe');
require.cache[require.resolve('stripe')].exports = function FakeStripe() {
  return { invoices: { list: async ({ subscription, status }) => {
    assert.equal(status, 'open');
    if (invoices[subscription] instanceof Error) throw invoices[subscription];
    return { data: invoices[subscription].map((created) => ({ created })) };
  } } };
};
require('../api/_lib/supabaseAdmin').getSupabaseAdmin = () => ({ from: () => {
  const filters = [];
  let patch = null;
  const q = {
    select: () => q,
    update: (p) => { patch = p; return q; },
    eq: (col, v) => { filters.push((r) => r[col] === v); return q; },
    neq: (col, v) => { filters.push((r) => r[col] !== v); return q; },
    then: (resolve) => {
      const found = rows.filter((r) => filters.every((f) => f(r)));
      if (patch) found.forEach((r) => Object.assign(r, patch));
      resolve({ data: found.map((r) => ({ ...r })), error: null });
    },
  };
  return q;
} });
const handler = require('../api/end-unpaid-plans');

async function run(authorization = 'Bearer cron') {
  let code;
  await handler({ headers: { authorization } }, { status(c) { code = c; return this; }, json() {} });
  return code;
}
const row = (id, status) => ({ user_id: id, stripe_subscription_id: id, stripe_status: status, plan: 'family' });

test('only a plan unpaid for two months ends', async () => {
  rows = [row('long', 'past_due'), row('recent', 'past_due'), row('paying', 'active')];
  invoices = { long: [daysAgo(5), daysAgo(70)], recent: [daysAgo(50)] };
  assert.equal(await run(), 200);
  assert.deepEqual(rows.map((r) => r.plan), ['free', 'family', 'family']);
  assert.equal(rows[0].stripe_status, 'past_due', 'still past due, so the page can ask for a new card');
});

test('one failure does not stop the rest, and shows as an error', async () => {
  rows = [row('broken', 'past_due'), row('long', 'past_due')];
  invoices = { broken: new Error('Stripe is down'), long: [daysAgo(70)] };
  assert.equal(await run(), 500);
  assert.deepEqual(rows.map((r) => r.plan), ['family', 'free']);
});

test('only the scheduler can run it', async () => {
  assert.equal(await run('Bearer wrong'), 401);
});
