// With every paid plan ended, the site runs without a Stripe key.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

delete process.env.STRIPE_SECRET_KEY;
Object.assign(process.env, { CRON_SECRET: 'cron', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'x' });
let subscriber;
let pastDue;
globalThis.fetch = async (input) => {
  const url = new URL(input.url || input);
  assert.equal(url.host, 'db.test');
  if (url.pathname === '/auth/v1/user') {
    return Response.json({ id: 'u', email: 'a@example.test', email_confirmed_at: '2026-01-01' });
  }
  return Response.json(url.searchParams.get('stripe_status') ? pastDue : subscriber);
};

async function call(name, authorization) {
  const out = {};
  const res = { status(c) { out.code = c; return this; }, json(b) { out.body = b; } };
  await require(`../api/${name}`)({ method: 'POST', headers: { authorization, host: 'x' }, body: {} }, res);
  return out;
}

test('the daily unpaid-plan check succeeds when nobody is behind, and fails when somebody is', async () => {
  pastDue = [];
  assert.equal((await call('end-unpaid-plans', 'Bearer cron')).code, 200);
  pastDue = [{ user_id: 'u', stripe_subscription_id: 'sub' }];
  await assert.rejects(call('end-unpaid-plans', 'Bearer cron'));
});

test('a signed-in free account finds nothing to claim', async () => {
  subscriber = [{ plan: 'free', stripe_subscription_id: 'sub' }];
  assert.deepEqual(await call('claim-subscription', 'Bearer t'), { code: 200, body: { ok: true, claimed: false } });
});

test('the billing button gives a message a customer can use', async () => {
  subscriber = [{ stripe_customer_id: 'cus' }];
  const { code, body } = await call('create-portal-session', 'Bearer t');
  assert.equal(code, 503);
  assert.match(body.error, /hello@streamnavigator\.ai/);
  assert.equal((await call('create-portal-session', '')).code, 401);
});
