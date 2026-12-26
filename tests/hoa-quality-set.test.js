// The HOA test packages and the scorer. A scorer that passes a bad report is
// worse than none, so most of this checks that it fails one.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PACKAGES } = require('../scripts/hoa-quality/packages');
const { score, pdf } = require('../scripts/hoa-quality-set');

const GOOD = {
  risk_score: 'Critical',
  summary: 'The board levied a special assessment of $9,000 per unit. $4,500 is due February 1, 2027 and $4,500 on August 1, 2027. '
    + 'The minutes do not say whether the seller or the buyer pays. Reserves are 46% funded; the budget adds $110,592 against $150,000 recommended.',
};

test('a report with every planted fact passes, as JSON or as plain text', () => {
  assert.equal(score('approved-assessment', GOOD).pass, true);
  assert.equal(score('approved-assessment', `Risk score: Critical\n${GOOD.summary}`).pass, true);
});

test('a missed problem, a wrong score and a missing size are each reported', () => {
  const missed = score('approved-assessment', { risk_score: 'Moderate', summary: 'Reserves are 46% funded.' });
  assert.equal(missed.pass, false);
  assert.deepEqual(missed.outright, ['missed: Special assessment approved', 'scored Moderate, expected Critical']);
  const partly = score('approved-assessment', { ...GOOD, summary: GOOD.summary.replace('$9,000', '$8,000') });
  assert.deepEqual(partly.problems[0].missing, ['amount per unit']);
  assert.deepEqual(partly.figuresToCheck, ['$8,000']);
});

test('quoted source text does not count as the report saying it', () => {
  const quoted = { risk_score: 'Critical', summary: 'All fine.', evidence: [{ cited_text: GOOD.summary }], findings: [{ citations: [{ cited_text: GOOD.summary }] }] };
  assert.equal(score('approved-assessment', quoted).pass, false);
});

test('a healthy association scored above Low is a failure', () => {
  assert.equal(score('healthy-full', { risk_score: 'Low', summary: 'Reserves are 84% funded.' }).pass, true);
  assert.equal(score('healthy-full', { risk_score: 'Moderate', summary: 'Reserves are 84% funded.' }).pass, false);
  assert.equal(score('healthy-full', { risk_score: 'Low', summary: 'Reserves are 84% funded. A special assessment is likely.' }).pass, false);
});

test('leaving a document out drops its problems but never allows Low without the study', () => {
  const report = { ...GOOD, risk_score: 'Low' };
  assert.deepEqual(score('approved-assessment', report, ['study']).outright, ['scored Low without the reserve study']);
  assert.deepEqual(score('approved-assessment', GOOD, ['minutes']).problems.map((p) => p.name), ['Reserves']);
});

test('every problem points at a document in its package', () => {
  for (const [name, pkg] of Object.entries(PACKAGES)) {
    for (const p of pkg.problems) assert.ok(pkg.documents[p.in], `${name}: ${p.name}`);
  }
});

test('the long package is 200 pages or more', async () => {
  const pages = await Promise.all(Object.values(PACKAGES['long-package'].documents)
    .map(async (lines) => (/\/Count (\d+)/.exec((await pdf(lines)).toString('latin1')) || [])[1]));
  const total = pages.reduce((a, b) => a + Number(b), 0);
  assert.ok(total >= 200 && total < 260, `${total} pages`);
});
