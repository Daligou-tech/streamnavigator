'use strict';

// The live check only helps if it fails on a broken page and stays quiet on a
// good one. This feeds it both.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { linksIn, priceProblems, scorecardProblems } = require('../scripts/quality-check');

const page = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const GOOD = {
  percent_funded: '25%',
  band: 'Weak',
  reserve_balance: '$412,500',
  annual_contribution: '$96,000',
  recommended_contribution: '$198,000 per year',
  funding_gap: 'The budget funds $96,000 of the recommended $198,000, a shortfall of $102,000 a year.',
  largest_project: { name: 'Roof replacement', year: '2028', cost: '$940,000', per_unit: '$10,682' },
};

test('every page as committed passes', () => {
  for (const f of fs.readdirSync(path.join(__dirname, '..')).filter((x) => x.endsWith('.html'))) {
    assert.deepEqual(priceProblems(`/${f.replace('.html', '')}`, page(f)), [], f);
  }
});

test('a wrong price, a lost button and an unknown payment link are each reported', () => {
  const hoa = page('hoa.html');
  assert.match(priceProblems('/hoa', hoa.replace(/(class="price-amount"\s*>\s*)\$79/, '$1$99')).join(), /shows \$99, expected \$79/);
  assert.match(priceProblems('/hoa', hoa.replaceAll('cNi00jaos92s60cfskabK0d', 'someOldLink')).join(), /unknown payment link.*lost its checkout link/);
  const free = page('hoa-scorecard.html');
  assert.match(priceProblems('/hoa-scorecard', free.replaceAll('$79', '$59')).join(), /does not show \$79/);
});

test('links are read from tags, not from comments, scripts or other sites', () => {
  const { local } = linksIn('<!-- <a href="/old"> --><a href="/hoa#faq">x</a><a href="https://example.com/x">x</a>'
    + '<script src="navigator-shared.js"></script><script>var a = \'<a href="/built">\';</script>', '/');
  assert.deepEqual(local, ['/hoa', '/navigator-shared.js']);
});

test('a correct scorecard passes', () => assert.deepEqual(scorecardProblems(GOOD), []));

test('wrong or missing figures are reported', () => {
  assert.match(scorecardProblems({ ...GOOD, percent_funded: '32%' }).join(), /25%, got "32%"/);
  assert.match(scorecardProblems({ ...GOOD, funding_gap: '' }).join(), /\$102,000, got "nothing"/);
  assert.equal(scorecardProblems({}).length, 8);
});
