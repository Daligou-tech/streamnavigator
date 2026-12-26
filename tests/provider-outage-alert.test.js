'use strict';
// The owner hears about an outage once when it starts and once when it ends,
// and nobody can start a check or an order while it lasts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const store = new Map();
let storageDown = false;
const down = { message: 'storage unavailable' };
const bucket = {
  list: async (folder, { search }) => (storageDown ? { data: null, error: down }
    : { data: [...store.keys()].filter((k) => k === `${folder}/${search}`).map(() => ({ name: search })), error: null }),
  download: async (p) => ({ data: { text: async () => store.get(p) }, error: null }),
  upload: async (p, body) => { store.set(p, body); return { error: null }; },
  remove: async (paths) => { paths.forEach((p) => store.delete(p)); return { error: null }; },
};
const adminPath = require.resolve('../api/_lib/supabaseAdmin');
let dbTouched = false;
const real = require(adminPath);
require.cache[adminPath].exports = {
  ...real,
  getSupabaseAdmin: () => ({ storage: { from: () => bucket }, from: () => { dbTouched = true; throw new Error('database touched'); } }),
};

const health = require('../api/_lib/provider-health');
const cron = require('../api/check-provider-health');

Object.assign(process.env, {
  CRON_SECRET: 's', ANTHROPIC_API_KEY: 'k', RESEND_API_KEY: 'r', RESEND_FROM_EMAIL: 'a@example.com', ALERT_EMAIL_TO: 'b@example.com',
});

let emails = [];
let resendOk = true;
global.fetch = async (url, init) => {
  assert.equal(url, 'https://api.resend.com/emails');
  if (resendOk) emails.push(JSON.parse(init.body));
  return { ok: resendOk, status: resendOk ? 200 : 500, text: async () => '' };
};

const provider = {
  up: [200, '{}'],
  noCredit: [400, 'Your credit balance is too low to access the Anthropic API.'],
  badKey: [401, '{"error":{"type":"authentication_error","message":"invalid x-api-key"}}'],
  overloaded: [529, 'overloaded_error'],
};
function set(name) {
  const [status, body] = provider[name];
  health._setFetch(async () => ({ ok: status < 300, status, text: async () => body }));
}

function call(handler, req) {
  return new Promise((resolve, reject) => {
    const res = {
      setHeader() {},
      status(code) { this.code = code; return this; },
      json(body) { resolve({ code: this.code, body }); },
    };
    Promise.resolve(handler({ headers: {}, socket: {}, ...req }, res)).catch(reject);
  });
}
const tick = (name) => { set(name); return call(cron, { headers: { authorization: 'Bearer s' } }); };

test.beforeEach(() => { store.clear(); emails = []; resendOk = true; storageDown = false; dbTouched = false; });

test('a healthy provider sends nothing', async () => {
  await tick('up');
  assert.equal(emails.length, 0);
});

test('one email per outage, one on recovery, and a later outage alerts again', async () => {
  for (const s of ['badKey', 'badKey', 'badKey', 'up', 'up']) await tick(s);
  assert.deepEqual(emails.map((e) => /DOWN/.test(e.subject)), [true, false]);
  assert.match(emails[0].text, /settings\/keys/);
  await tick('noCredit');
  assert.equal(emails.length, 3);
  assert.match(emails[2].text, /settings\/billing/);
});

test('an inconclusive probe neither opens nor closes an outage', async () => {
  await tick('overloaded');
  assert.equal(emails.length, 0);
  for (const s of ['badKey', 'overloaded', 'badKey']) await tick(s);
  assert.equal(emails.length, 1);
});

test('a new cause is emailed, and keeps the original start time', async () => {
  await tick('noCredit');
  const { since } = JSON.parse([...store.values()][0]);
  await tick('badKey');
  assert.equal(emails.length, 2);
  assert.match(emails[1].text, /settings\/keys/);
  assert.ok(emails[1].text.includes(since));
});

test('an email that was not accepted is retried on the next run', async () => {
  resendOk = false;
  await tick('badKey');
  assert.equal(store.size, 0);
  resendOk = true;
  await tick('badKey');
  assert.equal(emails.length, 1);
  resendOk = false;
  await tick('up');
  assert.equal(store.size, 1);
  resendOk = true;
  await tick('up');
  assert.equal(emails.length, 2);
});

test('storage not answering is an error, not a second alert', async () => {
  await tick('badKey');
  storageDown = true;
  assert.equal((await tick('badKey')).code, 500);
  assert.equal(emails.length, 1);
});

test('only the scheduler can run it, and it is scheduled', async () => {
  set('badKey');
  assert.equal((await call(cron, {})).code, 401);
  assert.equal(emails.length, 0);
  const { crons } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
  assert.ok(crons.some((c) => c.path === '/api/check-provider-health'));
});

const staged = 'staging/0123456789abcdef0123456789abcdef/00000000-0000-4000-8000-000000000000__study.pdf';
for (const [name, body] of [
  ['navigator-intake', { product: 'property-tax' }],
  ['hoa-scorecard', { uploadedPaths: [staged] }],
  ['closing-scorecard', { files: [{ name: 'cd.pdf', dataBase64: 'AAAA' }] }],
]) {
  test(`${name} refuses before storing anything while the key is rejected`, async () => {
    set('badKey');
    const { code, body: reply } = await call(require(`../api/${name}`), { method: 'POST', body });
    assert.equal(code, 503, JSON.stringify(reply));
    assert.match(reply.error, /temporarily unavailable/);
    assert.equal(dbTouched, false);
  });
}

test('the scorecard pages can ask whether a report can be bought', async () => {
  const availability = require('../api/report-availability');
  set('badKey');
  assert.equal((await call(availability, {})).body.available, false);
  set('up');
  assert.equal((await call(availability, {})).body.available, true);
});
