// Closed products: off the site, with their files kept.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

for (const slug of ['home-maintenance', 'government-money']) {
  test(`/${slug} is linked from nowhere and goes to the home page`, () => {
    const redirect = JSON.parse(read('vercel.json')).redirects.find((r) => r.source === `/${slug}`);
    assert.equal(redirect.destination, '/');
    const linking = fs.readdirSync(ROOT)
      .filter((f) => /\.(html|xml)$/.test(f) && f !== `${slug}.html` && !['home-maintenance.html', 'government-money.html'].includes(f))
      .filter((f) => new RegExp(`["'./a-z]/${slug}["'<]`).test(read(f)));
    assert.deepEqual(linking, []);
  });

  test(`a ${slug} report that was already sold can still be written and opened`, () => {
    assert.ok(require('../api/_lib/supabaseAdmin').ALLOWED_PRODUCTS.includes(slug));
    assert.ok(read('api/generate-paid-navigator.js').includes(`'${slug}'`));
  });
}

// The files stay, the pages redirect.
const CLOSED = ['contractor', 'property-tax', 'rental', 'landlord', 'insurance', 'buying', 'hoa', 'hoa-scorecard', 'closing', 'closing-scorecard',
  'streaming', 'subscriptions', 'home-savings', 'dashboard', 'contractor-report', 'navigator-status'];

test('no public page links to a closed product', () => {
  const { redirects } = JSON.parse(read('vercel.json'));
  const { PUBLISHED } = require('../scripts/build-site');
  const visible = PUBLISHED.filter((f) => /\.(html|xml)$/.test(f));
  for (const slug of CLOSED) {
    assert.ok(redirects.some((r) => r.source === `/${slug}` && r.permanent), slug);
    const linking = visible.filter((f) => new RegExp(`(["']|streamnavigator\\.ai)/${slug}["'<#?]`).test(read(f)));
    assert.deepEqual(linking, [], slug);
  }
});

test('no job of a closed product is scheduled', () => {
  assert.equal(JSON.parse(read('vercel.json')).crons, undefined);
});

// Vercel's redirects match the exact path, so /contractor/ served the old page.
test('a slash on the end does not bring a closed page back', () => {
  assert.equal(JSON.parse(read('vercel.json')).trailingSlash, false);
});

test('the home page says nothing is for sale', () => {
  assert.match(read('index.html'), /Nothing is for sale\./);
});

test('the two free scorecards keep the report form out of sight', () => {
  for (const f of ['subscriptions.html', 'home-savings.html']) {
    const html = read(f);
    const before = html.slice(0, html.indexOf('<div hidden>')).replace(/<!--[\s\S]*?-->/g, '');
    for (const id of ['pay-btn', 'intake-email', 'upload-zone', 'gate']) {
      assert.ok(html.includes(`id="${id}"`) && !before.includes(`id="${id}"`), `${f} ${id}`);
    }
    assert.doesNotMatch(before, /price-amount|buy the report|Sample report/);
  }
});
