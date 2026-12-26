// The condo guides quote rules with dates on them, and the calculator puts a
// number beside a lending rule. This keeps the arithmetic right and keeps the
// pages from promising a loan outcome or a check the product does not run.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const { parseAmount, reserveShare, message } = require('../condo-reserve-requirement');

const GUIDES = ['condo-reserve-requirement', 'florida-condo-documents', 'reserve-study-guide'];

test('reads amounts the way people type them, and rejects the rest', () => {
  assert.strictEqual(parseAmount('$60,000'), 60000);
  assert.strictEqual(parseAmount('0'), 0);
  for (const bad of ['', 'abc', '-5', '1.2.3']) assert.strictEqual(parseAmount(bad), null);
});

test('works out the share and the shortfall to 15%', () => {
  assert.deepStrictEqual(reserveShare(60000, 480000), { percent: 12.5, shortfall: 12000 });
  assert.deepStrictEqual(reserveShare(72000, 480000), { percent: 15, shortfall: 0 });
  assert.deepStrictEqual(reserveShare(0, 480000), { percent: 0, shortfall: 72000 });
  assert.strictEqual(reserveShare(60000, 0), null);
  assert.strictEqual(reserveShare(null, 480000), null);
});

test('a budget just under 15% never displays as 15%', () => {
  const share = reserveShare(14999, 100000);
  assert.strictEqual(share.percent, 14.9);
  assert.strictEqual(share.shortfall, 1);
});

test('the message says which side of 10% and 15% the budget falls on', () => {
  assert.match(message(reserveShare(60000, 480000)), /\$12,000 a year short of 15%, but at or above/);
  assert.match(message(reserveShare(40000, 480000)), /below the earlier 10% minimum too/);
  assert.match(message(reserveShare(80000, 480000)), /^At or above 15%/);
});

for (const slug of GUIDES) {
  test(`/${slug} is in the sitemap, cites sources and leads to the free check`, () => {
    const page = read(`${slug}.html`);
    assert.ok(read('sitemap.xml').includes(`https://streamnavigator.ai/${slug}<`));
    assert.ok(page.includes(`rel="canonical" href="https://streamnavigator.ai/${slug}"`));
    assert.match(page, /<h2>Sources<\/h2>/);
    assert.match(page, /href="\/hoa-scorecard"/);
    assert.match(page, /not legal, lending or financial advice/);
  });
}

test('the 15% page covers the exceptions and does not oversell the free check', () => {
  const page = read('condo-reserve-requirement.html');
  assert.match(page, /reserve study can be used instead/);
  assert.match(page, /The date could move/);
  assert.match(page, /It does not test the 15% rule/);
});
