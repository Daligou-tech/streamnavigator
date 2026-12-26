// The funnel numbers decide where money is spent, and the privacy policy makes
// promises about what they contain. Both are checked here.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { toRow, overLimit, MAX_PER_MINUTE } = require('../api/funnel');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const ID = '3f2b8c1a-1111-4222-8333-444455556666';

test('a tagged visit keeps its four tags and its landing path', () => {
  const row = toRow({
    event: 'checkout', path: '/hoa-scorecard', landing_path: '/condo-reserve-requirement',
    utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'hoa_test_jan27', utm_content: 'ad-1',
    submission_id: ID,
  });
  assert.equal(row.product, 'hoa');
  assert.equal(row.landing_path, '/condo-reserve-requirement');
  assert.deepEqual([row.utm_source, row.utm_medium, row.utm_campaign, row.utm_content],
    ['google', 'cpc', 'hoa_test_jan27', 'ad-1']);
  assert.equal(row.submission_id, ID);
});

test('scorecards and the dashboard count toward the product they sell', () => {
  const productOf = (p) => toRow({ event: 'view', path: p }).product;
  assert.equal(productOf('/closing-scorecard'), 'closing');
  assert.equal(productOf('/dashboard'), 'streaming');
  assert.equal(productOf('/'), null);
});

test('a browser cannot claim a payment or a delivery', () => {
  assert.equal(toRow({ event: 'paid', path: '/hoa' }), null);
  assert.equal(toRow({ event: 'delivered', path: '/hoa' }), null);
});

test('personal details never reach the table', () => {
  const row = toRow({
    event: 'view', path: '/hoa', utm_source: 'jane@example.com', utm_content: 'Jane Doe, 12 Main St',
    referrer_host: 'mail.example.com/inbox?user=jane', email: 'jane@example.com', submission_id: ID,
  });
  assert.equal(JSON.stringify(row).includes('jane'), false);
  assert.equal(JSON.stringify(row).includes('Main St'), false);
  assert.equal(row.submission_id, null, 'only a checkout carries a submission');
  assert.equal(toRow({ event: 'view', path: '/hoa?token=secret' }), null);
});

test('one caller is limited, and only for a minute', () => {
  const t = 1e12;
  for (let i = 0; i < MAX_PER_MINUTE; i++) assert.equal(overLimit('a', t), false);
  assert.equal(overLimit('a', t), true);
  assert.equal(overLimit('b', t), false);
  assert.equal(overLimit('a', t + 61000), false);
});

test('every page a customer can land on is measured', () => {
  for (const f of fs.readdirSync(ROOT).filter((n) => n.endsWith('.html') && n !== 'unsubscribe.html')) {
    assert.ok(read(f).includes('<script src="/navigator-funnel.js" defer></script>'), `${f} is not measured`);
  }
});

test('the measuring script sets no cookie, and the policy describes it', () => {
  assert.equal(/document\.cookie/.test(read('navigator-funnel.js')), false);
  assert.match(read('privacy-policy.html'), /How we count visits/);
});
