// Each case here is a customer who paid and was forgotten, or was served twice.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const Stripe = require('stripe');

const SECRET = 'whsec_test';
process.env.STRIPE_SECRET_KEY = 'sk_test_x';
process.env.NAVIGATOR_STRIPE_WEBHOOK_SECRET = SECRET;

const adminModule = require('../api/_lib/supabaseAdmin');
const alerts = require('../api/_lib/alerts');
let db;
let alerted;
adminModule.getSupabaseAdmin = () => ({
  from: () => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: db.row, error: db.readError }) }) }),
    update: (patch) => ({ eq: async () => { db.writes.push(patch); return { error: db.writeError }; } }),
  }),
});
alerts.sendFailureAlert = async (a) => { alerted.push(a); };
const handler = require('../api/navigator-stripe-webhook');

async function deliver(session, state) {
  db = { row: null, readError: null, writeError: null, writes: [], ...state };
  alerted = [];
  const payload = JSON.stringify({
    id: 'evt_1', object: 'event', type: 'checkout.session.completed',
    data: { object: { id: 'cs_1', mode: 'payment', payment_status: 'paid', amount_total: 7900, ...session } },
  });
  const req = Readable.from([Buffer.from(payload)]);
  req.method = 'POST';
  req.headers = { 'stripe-signature': Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET }) };
  let code;
  await handler(req, { status(c) { code = c; return this; }, json() {} });
  return code;
}

test('a normal payment is recorded', async () => {
  const code = await deliver({ client_reference_id: 'x' }, { row: { id: 'x', product: 'hoa' } });
  assert.equal(code, 200);
  assert.equal(db.writes[0].status, 'paid');
});

test('a payment that could not be saved is retried by Stripe', async () => {
  const row = { id: 'x', product: 'hoa' };
  assert.equal(await deliver({ client_reference_id: 'x' }, { row, writeError: { message: 'down' } }), 500);
  assert.equal(await deliver({ client_reference_id: 'x' }, { readError: { message: 'down' } }), 500);
});

test('the same event twice does not regenerate a finished report', async () => {
  const code = await deliver({ client_reference_id: 'x' },
    { row: { id: 'x', product: 'hoa', stripe_checkout_session_id: 'cs_1' } });
  assert.equal(code, 200);
  assert.equal(db.writes.length, 0);
});

test('a payment with no submission reaches a person', async () => {
  assert.equal(await deliver({}, {}), 200);
  assert.equal(alerted.length, 1);
  assert.match(alerted[0].error, /cs_1/);
});

test('a yearly subscription checkout does not raise that alert', async () => {
  await deliver({ mode: 'subscription' }, {});
  assert.equal(alerted.length, 0);
});
