// The yearly plan has to run without a person: each case here is a customer who
// paid and was locked out, or one who stopped paying and was not.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const RealStripe = require('stripe');

const SECRET = 'whsec_test';
Object.assign(process.env, {
  STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: SECRET,
  SUPABASE_URL: 'https://db.invalid', SUPABASE_SERVICE_ROLE_KEY: 'service',
  RESEND_API_KEY: 're_x', RESEND_FROM_EMAIL: 'from@example.com',
});

let stripeData;
function FakeStripe() {
  return {
    webhooks: RealStripe.webhooks,
    subscriptions: {
      retrieve: async () => stripeData.subscription,
      list: async ({ customer }) => ({ data: stripeData.subscriptions[customer] || [] }),
    },
    customers: {
      list: async ({ email }) => ({ data: stripeData.customers.filter((c) => c.email === email) }),
      search: async ({ query }) => {
        const email = /^email:"(.*)"$/.exec(query)[1].toLowerCase();
        return { data: stripeData.customers.filter((c) => c.email.toLowerCase() === email) };
      },
    },
  };
}
require.cache[require.resolve('stripe')].exports = FakeStripe;

const adminModule = require('../api/_lib/supabaseAdmin');
let db;
adminModule.getSupabaseAdmin = () => ({
  auth: { getUser: async () => ({ data: { user: db.user }, error: null }) },
  from: () => ({
    select: () => ({ eq: (col) => ({
      maybeSingle: async () => ({ data: db.own, error: null }),
      neq: () => ({ limit: async () => { assert.equal(col, 'stripe_customer_id'); return { data: db.taken, error: null }; } }),
    }) }),
    upsert: async (row) => { db.writes.push(row); return { error: null }; },
  }),
});
const webhook = require('../api/stripe-webhook');
const claim = require('../api/claim-subscription');

const PERIOD_END = 1830000000;
const subscription = (status = 'active') => ({
  id: 'sub_1', customer: 'cus_1', status,
  items: { data: [{ current_period_end: PERIOD_END, price: { unit_amount: 1999 } }] },
});

// ---------- the webhook ----------
async function deliver(type, object, { dbStatus = 201, emailOk = true } = {}) {
  stripeData = { subscription: subscription() };
  const writes = [];
  const emails = [];
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (String(url).includes('resend.com')) {
      emails.push(body);
      const ok = emailOk || body.to === 'hello@streamnavigator.ai';
      return { ok, status: ok ? 200 : 500, text: async () => '' };
    }
    writes.push({ url: String(url), body });
    return { ok: dbStatus < 300, status: dbStatus };
  };
  const payload = JSON.stringify({ id: 'evt_1', object: 'event', type, data: { object } });
  const req = Readable.from([Buffer.from(payload)]);
  req.method = 'POST';
  req.headers = { 'stripe-signature': RealStripe.webhooks.generateTestHeaderString({ payload, secret: SECRET }) };
  let code;
  try {
    await webhook(req, { status(c) { code = c; return this; }, json() {} });
  } finally { global.fetch = realFetch; }
  return { code, writes, emails };
}
const checkout = (extra) => ({
  id: 'cs_1', mode: 'subscription', subscription: 'sub_1', customer: 'cus_1',
  customer_details: { email: 'buyer@example.com' }, ...extra,
});

test('a signed-in buyer is unlocked, with the date the plan renews', async () => {
  const { code, writes, emails } = await deliver('checkout.session.completed', checkout({ client_reference_id: 'user-1' }));
  assert.equal(code, 200);
  assert.equal(writes[0].body[0].user_id, 'user-1');
  assert.equal(writes[0].body[0].plan, 'family');
  assert.equal(writes[0].body[0].current_period_end, new Date(PERIOD_END * 1000).toISOString());
  assert.equal(emails.length, 0);
});

test('a buyer who was not signed in is told how to turn the plan on', async () => {
  const { code, writes, emails } = await deliver('checkout.session.completed', checkout());
  assert.equal(code, 200);
  assert.equal(writes.length, 0, 'nothing may be unlocked on the strength of a typed email');
  assert.deepEqual(emails.map((e) => e.to), ['buyer@example.com']);
  assert.match(emails[0].text, /dashboard/);
});

test('a person is alerted when that buyer cannot be emailed', async () => {
  for (const [session, options] of [[checkout(), { emailOk: false }], [checkout({ customer_details: null }), {}]]) {
    const { emails } = await deliver('checkout.session.completed', session, options);
    const alert = emails.find((e) => e.to === 'hello@streamnavigator.ai');
    assert.match(alert.text, /cs_1/);
  }
});

test('a reference that is no account of ours is treated the same way', async () => {
  for (const dbStatus of [400, 409]) {
    const { code, emails } = await deliver('checkout.session.completed', checkout({ client_reference_id: 'gone' }), { dbStatus });
    assert.equal(code, 200);
    assert.equal(emails[0].to, 'buyer@example.com');
  }
});

test('a payment that could not be saved is sent again by Stripe', async () => {
  const { code, emails } = await deliver('checkout.session.completed', checkout({ client_reference_id: 'user-1' }), { dbStatus: 503 });
  assert.equal(code, 500);
  assert.equal(emails.length, 0);
});

test('a one-time report payment is left to the other webhook', async () => {
  const { writes, emails } = await deliver('checkout.session.completed', checkout({ mode: 'payment', subscription: null }));
  assert.equal(writes.length + emails.length, 0);
});

test('renewal, a failed card, recovery and the end of the plan', async () => {
  const steps = [
    ['customer.subscription.updated', 'active', 'family'],
    ['customer.subscription.updated', 'past_due', 'family'],
    ['customer.subscription.updated', 'active', 'family'],
    ['customer.subscription.updated', 'unpaid', 'free'],
    ['customer.subscription.deleted', 'canceled', 'free'],
  ];
  for (const [type, status, plan] of steps) {
    const { code, writes } = await deliver(type, subscription(status));
    assert.equal(code, 200);
    assert.match(writes[0].url, /stripe_customer_id=eq\.cus_1$/);
    assert.equal(writes[0].body.plan, plan, status);
    assert.equal(writes[0].body.stripe_status, status);
    assert.equal(writes[0].body.current_period_end, new Date(PERIOD_END * 1000).toISOString());
  }
});

// ---------- claiming a payment made without signing in ----------
async function claimAs(state = {}) {
  db = {
    user: { id: 'user-1', email: 'buyer@example.com', email_confirmed_at: '2026-12-27' },
    own: null, taken: [], writes: [], ...state,
  };
  stripeData = {
    customers: state.customers || [{ id: 'cus_1', email: 'buyer@example.com' }],
    subscriptions: { cus_1: [subscription(state.status)] },
  };
  let body;
  await claim({ method: 'POST', headers: { authorization: 'Bearer t' } }, { status() { return this; }, json(b) { body = b; } });
  return body;
}

test('the owner of the confirmed email gets the plan', async () => {
  assert.equal((await claimAs()).claimed, true);
  assert.equal(db.writes[0].user_id, 'user-1');
  assert.equal(db.writes[0].stripe_customer_id, 'cus_1');
  assert.equal(db.writes[0].plan, 'family');
});

test('capitals typed at checkout do not matter', async () => {
  assert.equal((await claimAs({ customers: [{ id: 'cus_1', email: 'Buyer@Example.com' }] })).claimed, true);
});

test('nothing is given away', async () => {
  const cases = {
    'an unconfirmed email': { user: { id: 'user-1', email: 'buyer@example.com', email_confirmed_at: null } },
    'a different email': { customers: [{ id: 'cus_1', email: 'other@example.com' }] },
    'a subscription that ended': { status: 'canceled' },
    'one that unlocks another account': { taken: [{ user_id: 'user-2' }] },
    'a plan this account lost for not paying': { status: 'past_due', own: { plan: 'free', stripe_subscription_id: 'sub_1' } },
    'an account that already has a plan': { own: { plan: 'pro' } },
  };
  for (const [name, state] of Object.entries(cases)) {
    assert.equal((await claimAs(state)).claimed, false, name);
    assert.equal(db.writes.length, 0, name);
  }
});
