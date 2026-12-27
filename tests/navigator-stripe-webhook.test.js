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

process.env.RESEND_API_KEY = 're_x';
process.env.RESEND_FROM_EMAIL = 'from@example.com';
let sent;
let mailWorks = true;
global.fetch = async (url, init) => {
  assert.equal(String(url), 'https://api.resend.com/emails');
  sent.push(JSON.parse(init.body));
  return { ok: mailWorks, status: mailWorks ? 200 : 500, text: async () => '' };
};

async function deliver(session, state) {
  sent = [];
  db = { row: null, readError: null, writeError: null, writes: [], ...state };
  alerted = [];
  const payload = JSON.stringify({
    id: 'evt_1', object: 'event', type: 'checkout.session.completed',
    data: { object: { id: 'cs_1', mode: 'payment', payment_status: 'paid', amount_total: 7900, currency: 'usd', created: 1798340000, ...session } },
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

const ORDER = { id: 'x', product: 'hoa', email: 'buyer@example.com', access_token: 'secret' };

test('the buyer is told what they paid, when, and how to get back to the order', async () => {
  await deliver({ client_reference_id: 'x' }, { row: ORDER });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'buyer@example.com');
  for (const re of [/HOA Navigator/, /\$79\.00/, /December 26, 2026/, /navigator-status\?id=x&t=secret/, /hello@streamnavigator\.ai/]) {
    assert.match(sent[0].text, re);
  }
});

test('one confirmation, and none where Stripe sends its own receipt', async () => {
  await deliver({ client_reference_id: 'x' }, { row: { ...ORDER, stripe_checkout_session_id: 'cs_1' } });
  assert.equal(sent.length, 0, 'the same event twice');
  await deliver({ client_reference_id: 'x', managed_payments: { enabled: true } }, { row: ORDER });
  assert.equal(sent.length, 0);
  await deliver({ client_reference_id: 'x' }, { row: ORDER, writeError: { message: 'down' } });
  assert.equal(sent.length, 0, 'not before the payment is saved');
});

test('a confirmation that cannot be sent does not undo the payment', async () => {
  mailWorks = false;
  const code = await deliver({ client_reference_id: 'x' }, { row: ORDER });
  mailWorks = true;
  assert.equal(code, 200);
  assert.equal(db.writes[0].status, 'paid');
});
