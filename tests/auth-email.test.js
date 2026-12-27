// A new customer cannot pay without the confirmation email, and the link in it
// signs its holder in, so it may only ever reach the inbox.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  SUPABASE_URL: 'https://db.invalid', SUPABASE_SERVICE_ROLE_KEY: 'service',
  RESEND_API_KEY: 're_x', RESEND_FROM_EMAIL: 'from@example.com',
});

const LINK = 'https://db.invalid/auth/v1/verify?token=secret-token';
let state;
function builder() {
  const filters = {};
  let op = 'count';
  const q = {
    select: () => q,
    insert: (row) => { op = 'insert'; state.rows.push({ ...row, at: Date.now() }); return q; },
    delete: () => { op = 'delete'; return q; },
    eq: (k, v) => { filters[k] = v; return q; },
    gte: () => q,
    lt: () => q,
    then: (done) => done({
      error: state.dbError || null,
      count: op === 'count' ? state.rows.filter((r) => Object.entries(filters).every(([k, v]) => r[k] === v)).length : null,
    }),
  };
  return q;
}
const generateLink = async (params) => {
  state.links.push(params);
  const user = state.users[params.email];
  const fail = (code) => ({ data: { properties: null }, error: Object.assign(new Error(code), { code }) });
  if (params.type === 'recovery' && !user) return fail('user_not_found');
  if (params.type === 'invite' && user === 'confirmed') return fail('email_exists');
  if (params.type === 'signup' && state.weak) return fail('weak_password');
  return { data: { properties: { action_link: `${LINK}&type=${params.type}` } }, error: null };
};
const admin = {
  auth: { admin: { generateLink }, getUser: async () => ({ data: { user: { id: 'u1', email: 'owner@example.com' } }, error: null }) },
  from: builder,
};
require('../api/_lib/supabaseAdmin').getSupabaseAdmin = () => admin;
const handler = require('../api/auth-email');

async function call(body, { ip = '1.2.3.4', method = 'POST' } = {}) {
  const res = { status(c) { this.code = c; return this; }, json(b) { this.body = b; } };
  await handler({ method, body, headers: { 'x-forwarded-for': ip } }, res);
  return res;
}
const signup = (email = 'new@example.com', extra) => call({ action: 'signup', email, password: 'correct horse', ...extra });

test.beforeEach(() => {
  state = { rows: [], links: [], sent: [], users: {}, emailStatus: 200 };
  global.fetch = async (url, options) => {
    assert.equal(url, 'https://api.resend.com/emails');
    state.sent.push(JSON.parse(options.body));
    return { ok: state.emailStatus === 200, status: state.emailStatus };
  };
});

test('a new customer gets a confirmation link that returns to the live dashboard', async () => {
  const res = await signup('New@Example.com ', { first_name: 'Sam' });
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  const made = state.links.at(-1);
  assert.equal(made.type, 'signup');
  assert.equal(made.email, 'new@example.com');
  assert.deepEqual(made.options, { redirectTo: 'https://www.streamnavigator.ai/dashboard', data: { first_name: 'Sam' } });
  assert.equal(state.sent.length, 1);
  assert.equal(state.sent[0].to, 'new@example.com');
  assert.ok(state.sent[0].text.includes(`${LINK}&type=signup`));
});

test('the answer never shows whether an address has an account, and never holds the link', async () => {
  state.users = { 'has@example.com': 'confirmed', 'half@example.com': 'unconfirmed' };
  for (const action of ['signup', 'recovery']) {
    for (const email of ['has@example.com', 'half@example.com', 'nobody@example.com']) {
      const res = await call({ action, email, password: 'correct horse' });
      assert.deepEqual([res.code, res.body], [200, { ok: true }], `${action} ${email}`);
    }
  }
});

test('signing up again never saves the new password: the inbox owner picks one', async () => {
  for (const kind of ['confirmed', 'unconfirmed']) {
    state.users = { 'has@example.com': kind };
    state.links = [];
    await signup('has@example.com');
    assert.deepEqual(state.links.map((l) => l.type), ['recovery']);
    assert.ok(!JSON.stringify(state.links).includes('correct horse'));
  }
});

test('a reset for an address with no account sends nothing and creates nothing', async () => {
  await call({ action: 'recovery', email: 'nobody@example.com' });
  assert.equal(state.sent.length, 0);
  assert.deepEqual(state.links.map((l) => l.type), ['recovery']);
});

test('one address is stopped after 5 requests an hour', async () => {
  for (let i = 0; i < 5; i += 1) assert.equal((await call({ action: 'recovery', email: 'a@example.com' }, { ip: `9.9.9.${i}` })).code, 200);
  assert.equal((await call({ action: 'recovery', email: 'a@example.com' }, { ip: '9.9.9.9' })).code, 429);
  assert.equal((await signup('b@example.com')).code, 200);
});

test('one connection is stopped after 15 requests an hour, whatever the address', async () => {
  for (let i = 0; i < 15; i += 1) assert.equal((await signup(`p${i}@example.com`)).code, 200);
  assert.equal((await signup('p99@example.com')).code, 429);
  assert.equal(state.sent.length, 15);
});

test('the whole site stops at the daily limit', async () => {
  state.rows = Array.from({ length: 300 }, (_, i) => ({ email_hash: `e${i}`, ip_hash: `i${i}` }));
  assert.equal((await signup()).code, 429);
  assert.equal(state.sent.length, 0);
});

test('only hashes are stored', async () => {
  await signup();
  assert.ok(!/new@example|1\.2\.3\.4/.test(JSON.stringify(state.rows)));
});

test('a customer is told when the email could not be sent, and the log has no link', async () => {
  state.emailStatus = 500;
  const logged = [];
  const real = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  try {
    assert.equal((await signup()).code, 502);
    state.dbError = { message: 'down' };
    assert.equal((await signup()).code, 502);
  } finally { console.error = real; }
  assert.ok(logged.length === 2 && !logged.join().includes('secret-token'));
});

test('bad input is refused before anything is counted or created', async () => {
  assert.equal((await call({}, { method: 'GET' })).code, 405);
  assert.equal((await call(undefined)).code, 400);
  assert.equal((await call({ action: 'magiclink', email: 'a@example.com' })).code, 400);
  assert.equal((await signup('not-an-email')).code, 400);
  assert.equal((await call({ action: 'signup', email: 'a@example.com', password: '12345' })).code, 400);
  assert.equal((await call({ action: 'signup', email: 'a@example.com', password: 'x'.repeat(73) })).code, 400);
  assert.equal(state.rows.length + state.links.length, 0);
  state.weak = true;
  assert.equal((await signup()).code, 400);
});

// ---------- household invites use the same mailer ----------
async function invite(email) {
  const chain = (table) => {
    const q = {
      select: () => q, eq: () => q, upsert: () => q,
      insert: async (row) => { state.members.push(row); return { error: null }; },
      maybeSingle: async () => ({ data: { plan: 'family' }, error: null }),
      single: async () => ({ data: { id: 'h1' }, error: null }),
      then: (done) => done({ data: [], error: null }),
    };
    assert.ok(['subscribers', 'households', 'household_members'].includes(table));
    return q;
  };
  state.members = [];
  const supabase = require.cache[require.resolve('@supabase/supabase-js')];
  const real = supabase.exports;
  supabase.exports = { createClient: () => ({ ...admin, from: chain }) };
  delete require.cache[require.resolve('../api/invite-household-member')];
  try {
    const res = { status(c) { this.code = c; return this; }, json(b) { this.body = b; } };
    await require('../api/invite-household-member')({ method: 'POST', headers: { authorization: 'Bearer t' }, body: { email } }, res);
    return res;
  } finally { supabase.exports = real; }
}

test('an invited person gets a link, or a log-in note if they have an account', async () => {
  state.users = { 'has@example.com': 'confirmed' };
  const fresh = await invite('new@example.com');
  assert.deepEqual([fresh.code, fresh.body, state.members.length], [200, { ok: true }, 1]);
  assert.ok(state.sent[0].text.includes(LINK));
  const known = await invite('has@example.com');
  assert.deepEqual([known.code, known.body, state.members.length], [200, { ok: true }, 1]);
  assert.ok(!state.sent[1].text.includes(LINK) && state.sent[1].text.includes('https://www.streamnavigator.ai/dashboard'));
});

test('nobody is listed as invited when the invite email failed', async () => {
  state.emailStatus = 500;
  const real = console.error;
  console.error = () => {};
  try { assert.equal((await invite('new@example.com')).code, 502); } finally { console.error = real; }
  assert.equal(state.members.length, 0);
});
