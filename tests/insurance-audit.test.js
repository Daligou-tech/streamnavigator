// The checks that make Insurance Navigator a comparison rather than an
// opinion.
//
// docs/INSURANCE-AUDIT.md is the reason this engine exists: the product ran
// on a single model call asked to judge whether a renewal "looks typical",
// with no rate data anywhere in this codebase to back that judgement — the
// same unverifiable claim this codebase's own audits had already found and
// banned on Home Savings and Government Money. Every test below pins a known
// answer computed by hand from the fixture, the same discipline
// rental-audit.test.js and landlord's tests already apply.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  runInsuranceAudit, Category, EvidenceKind, Actionability, MATERIAL_CHANGE_THRESHOLD,
} = require('../api/_lib/insurance-audit');

const {
  homeCoverageCutBehindTheRise,
  autoMoreCoverageBehindTheRise,
  premiumRoseUnexplained,
  premiumFlat,
  renewalOnlyNoBaseline,
  renewalOnlyWithStatedPriorPremium,
} = require('./fixtures/insurance-fixtures');

const find = (result, id) => result.findings.filter((f) => f.checkId === id);
const one = (result, id) => {
  const hits = find(result, id);
  assert.equal(hits.length, 1, `expected exactly one ${id}, got ${hits.length}`);
  return hits[0];
};

// --- no ungrounded "typical" claim exists anywhere in the vocabulary --------

test('the engine has no market or "typical" evidence kind to reach for', () => {
  const values = Object.values(EvidenceKind);
  assert.ok(!values.some((v) => /typical|market/i.test(v)),
    `EvidenceKind must never carry a market-comparison kind, found: ${values.join(', ')}`);
});

// --- coverage cut behind a premium rise: every coverage-gap path fires -----

test('a reduced dwelling limit behind a premium rise is the coverage-gap headline, not a savings finding', () => {
  const result = runInsuranceAudit(homeCoverageCutBehindTheRise());
  const headline = one(result, 'PREMIUM_ROSE_COVERAGE_DECREASED');
  assert.equal(headline.category, Category.WORTH_CHALLENGING);
  assert.equal(headline.dollarImpact, 300, '$2,300 renewal minus $2,000 prior');

  const reduced = one(result, 'COVERAGE_LIMIT_REDUCED');
  assert.equal(reduced.category, Category.COVERAGE_GAP);
  assert.equal(reduced.dollarImpact, -30000, '$310,000 minus $340,000');
  assert.equal(reduced.evidence, EvidenceKind.INTERNAL_ARITHMETIC);

  // Coverage gaps rank ahead of the premium finding, however large the dollar
  // figure on the premium finding is — a lapsed limit is a protection risk,
  // not a savings opportunity, and the ranking has to say so.
  assert.equal(result.findings[0].checkId, 'COVERAGE_LIMIT_REDUCED');
});

test('a deductible that rose with no offsetting premium drop is worth challenging on its own', () => {
  const result = runInsuranceAudit(homeCoverageCutBehindTheRise());
  const f = one(result, 'DEDUCTIBLE_INCREASED');
  assert.equal(f.category, Category.WORTH_CHALLENGING);
  assert.equal(f.dollarImpact, 1000, '$2,500 minus $1,500');
  assert.equal(f.actionability, Actionability.ASK_INSURER);
});

test('a discount present last term and absent this term is named, not silently dropped', () => {
  const result = runInsuranceAudit(homeCoverageCutBehindTheRise());
  const f = one(result, 'DISCOUNT_DROPPED');
  assert.equal(f.category, Category.WORTH_CHALLENGING);
  assert.match(f.basis, /Multi-Policy Discount/);
  // The discount that survived on both documents must not be reported as
  // dropped.
  assert.doesNotMatch(f.basis, /Autopay Discount/);
});

test('a new exclusion on the renewal is a coverage gap regardless of which way the premium moved', () => {
  const result = runInsuranceAudit(homeCoverageCutBehindTheRise());
  const f = one(result, 'NEW_EXCLUSION_ADDED');
  assert.equal(f.category, Category.COVERAGE_GAP);
  assert.match(f.title, /Water Backup/);
  // An endorsement present on both documents must never be reported dropped.
  assert.equal(find(result, 'ENDORSEMENT_DROPPED').length, 0);
});

// --- a premium rise the documents actually explain is likely justified -----

test('a premium rise behind genuinely more coverage is likely justified, never worth-challenging', () => {
  const result = runInsuranceAudit(autoMoreCoverageBehindTheRise());
  const f = one(result, 'PREMIUM_ROSE_COVERAGE_INCREASED');
  assert.equal(f.category, Category.LIKELY_JUSTIFIED);
  assert.equal(f.dollarImpact, 240, '$1,380 minus $1,140');
  assert.match(f.basis, /100,000.*250,000|250,000.*100,000/,
    'the raised bodily injury limit must be cited by figure');
  // No coverage-gap or worth-challenging finding should appear alongside it —
  // this scenario has nothing to challenge.
  assert.equal(result.findings.filter((x) => x.category === Category.COVERAGE_GAP).length, 0);
  assert.equal(result.findings.filter((x) => x.category === Category.WORTH_CHALLENGING).length, 0);
});

// --- a rise with nothing on the documents to explain it ---------------------

test('a material premium rise with no coverage or deductible change is the plain "ask why" case', () => {
  const result = runInsuranceAudit(premiumRoseUnexplained());
  const f = one(result, 'PREMIUM_ROSE_NO_COVERAGE_CHANGE');
  assert.equal(f.category, Category.WORTH_CHALLENGING);
  assert.equal(f.dollarImpact, 150, '$1,650 minus $1,500');
  assert.equal(result.findings.length, 1, 'nothing else changed, so nothing else should be reported');
});

// --- materiality floor is a disclosed threshold, not a market claim --------

test('a premium change under the materiality floor is reported, not treated as a finding worth acting on', () => {
  const result = runInsuranceAudit(premiumFlat());
  const f = one(result, 'PREMIUM_CHANGE_IMMATERIAL');
  assert.equal(f.category, Category.WITHIN_NORMS);
  assert.equal(f.dollarImpact, 20);
  assert.match(f.basis, new RegExp(`${MATERIAL_CHANGE_THRESHOLD * 100}%`));
  assert.equal(f.actionability, Actionability.NONE);
});

// --- no baseline, no comparison — the core promise cannot run ---------------

test('with no prior policy and no stated prior premium, the comparison is refused rather than guessed at', () => {
  const result = runInsuranceAudit(renewalOnlyNoBaseline());
  assert.equal(result.comparisonAvailable, false);
  const f = one(result, 'COMPARISON_NOT_POSSIBLE');
  assert.equal(f.category, Category.REQUIRES_DOCUMENTATION);
  assert.equal(result.checksRun, 0);
  assert.equal(result.skipped.length, 5, 'every check is named as skipped, not silently omitted');
  assert.equal(result.findings.length, 1, 'no other finding may be produced without a baseline');
});

test('a renewal notice that states its own prior premium lets the premium check run alone', () => {
  const result = runInsuranceAudit(renewalOnlyWithStatedPriorPremium());
  assert.equal(result.comparisonAvailable, true);
  assert.equal(result.priorPremiumSource, 'renewal_notice_stated');
  assert.equal(result.checksRun, 1, 'only the premium comparison could run without a prior-policy document');

  const f = one(result, 'PREMIUM_ROSE_NO_COVERAGE_CHANGE');
  assert.equal(f.dollarImpact, 322, '$1,932 minus $1,610');
  assert.match(f.basis, /renewal notice itself states/,
    'the customer must be told this baseline came from the renewal notice, not a second document');

  // Coverage, deductible, discount and exclusion checks could not run and
  // must say so by name rather than being silently absent.
  assert.ok(result.skipped.some((s) => /no prior policy was provided/.test(s)));
  assert.equal(result.findings.length, 1);
});

// --- no finding, in any scenario, ever reaches for an outside figure -------
//
// The general form of the first test in this file, run the way
// closing-restraint.test.js runs its equivalent ("no finding anywhere rests
// on an outside figure"): across every fixture this suite has, not just the
// ones written to provoke it. A single passing assertion on one crafted
// scenario would not have caught a market claim that only shows up on a
// different combination of inputs.

test('across every fixture, no finding title, basis or recommended action claims a premium is typical or matches the market', () => {
  const scenarios = [
    homeCoverageCutBehindTheRise(), autoMoreCoverageBehindTheRise(),
    premiumRoseUnexplained(), premiumFlat(),
    renewalOnlyNoBaseline(), renewalOnlyWithStatedPriorPremium(),
  ];
  const banned = /typical|market(?!ed)|benchmark|average premium|in line with/i;
  const offenders = [];
  for (const scenario of scenarios) {
    const { findings } = runInsuranceAudit(scenario);
    for (const f of findings) {
      const text = [f.title, f.basis, f.recommendedAction].filter(Boolean).join(' ');
      if (banned.test(text)) offenders.push(`${f.checkId}: "${text}"`);
    }
  }
  assert.deepEqual(offenders, []);
});

// --- ranking puts protection risk ahead of everything else -----------------

test('rankFindings via runInsuranceAudit already orders coverage gaps before worth-challenging before within-norms', () => {
  const { rankFindings } = require('../api/_lib/insurance-audit');
  const result = runInsuranceAudit(homeCoverageCutBehindTheRise());
  const ranked = rankFindings(result.findings);
  const categories = ranked.map((f) => f.category);
  const firstWorthChallenging = categories.indexOf(Category.WORTH_CHALLENGING);
  const firstCoverageGap = categories.indexOf(Category.COVERAGE_GAP);
  assert.ok(firstCoverageGap < firstWorthChallenging,
    'coverage-gap findings must sort ahead of worth-challenging findings');
});

// --- the renewal a chatbot tied with, December 2026 --------------------------

const forms = (...labels) => labels.map((label) => ({ label, kind: /Actual Cash/.test(label) ? 'exclusion' : 'endorsement' }));
const priced = (lines) => Object.entries(lines).map(([label, amount]) => ({ label, amount }));
function hailCountry() {
  const deductibles = (wind) => [
    { label: 'All perils except as noted below', applies_to: 'dwelling', amount: 2500 },
    { label: 'Windstorm or Hail', applies_to: 'dwelling', ...wind },
  ];
  return {
    prior_policy: {
      premium_total: 2684, policy_period_start: '02/01/2026', roof_installed_year: 2019,
      coverages: [{ label: 'A. Dwelling', category: 'dwelling', limit: 412000 }],
      deductibles: deductibles({ amount: 2500 }),
      discounts_applied: ['Claim-free 5 year credit'],
      premium_lines: priced({
        'Basic premium': 2918, 'HO 04 20 Additional amount, Coverage A': 61, 'HO 04 90 Personal property': 171,
        'HO 04 95 Water back-up': 65, 'Protective device credit': -96, 'Impact-resistant roof credit': -224,
        'Claim-free 5 year credit': -211,
      }),
      exclusions_endorsements: forms('HO 00 03 05 11 Homeowners 3 - Special Form'),
    },
    renewal: {
      premium_total: 3291, policy_period_start: '02/01/2027', roof_installed_year: 2019,
      coverages: [{ label: 'A. Dwelling', category: 'dwelling', limit: 432600 }],
      deductibles: deductibles({ amount: 2, is_percentage: true }),
      discounts_applied: [],
      premium_lines: priced({
        'Basic premium': 3406, 'HO 04 90 Personal property': 186, 'HO 04 95 Water back-up': 42,
        'Protective device credit': -103, 'Impact-resistant roof credit': -240,
      }),
      exclusions_endorsements: forms('HO 00 03 03 22 Homeowners 3 - Special Form',
        'HO 04 93 05 11 Actual Cash Value Loss Settlement Windstorm Or Hail Losses To Roof Surfacing'),
    },
  };
}

test('the premium increase is broken down to the dollar', () => {
  const f = one(runInsuranceAudit(hailCountry()), 'PREMIUM_ROSE_MORE_THAN_COVERAGE');
  assert.match(f.basis, /\+\$488 Basic premium; \+\$211 Claim-free 5 year credit \(no longer on the renewal\); -\$61 HO 04 20/);
  assert.equal(f.detail.premiumLines.reduce((t, l) => t + l.change, 0), 607);
  assert.match(f.recommendedAction, /"Basic premium" added \$488/);
});

test('a line missed on either document stops the breakdown', () => {
  const x = hailCountry();
  x.renewal.premium_lines.pop();
  assert.doesNotMatch(one(runInsuranceAudit(x), 'PREMIUM_ROSE_MORE_THAN_COVERAGE').basis, /Line by line/);
});

test('a dropped discount carries what it was worth', () => {
  const f = one(runInsuranceAudit(hailCountry()), 'DISCOUNT_DROPPED');
  assert.equal(f.dollarImpact, 211);
});

test('a percentage deductible is compared in dollars, apart from the ordinary one', () => {
  const f = one(runInsuranceAudit(hailCountry()), 'DEDUCTIBLE_INCREASED');
  assert.match(f.title, /^Wind and hail/);
  assert.equal(f.detail.renewalAmount, 8652, '2% of $432,600');
  assert.equal(f.dollarImpact, 6152);
});

test('a hail claim is worked through on last year\'s terms and this year\'s', () => {
  const f = one(runInsuranceAudit(hailCountry()), 'ROOF_CLAIM_EXAMPLE');
  // By hand: 20,000 - 2,500. Then an 8-year-old roof over 20 and 30 years:
  // 12,000 - 8,652 = 3,348 and 14,666.67 - 8,652 = 6,015.
  assert.match(f.title, /about \$17,500 last year, about \$3,348 to \$6,015 on the renewal/);
  assert.match(f.basis, /round example, not an estimate/);
  assert.match(f.basis, /Your documents do not say what it uses/);
  assert.match(f.basis, /\$240 "Impact-resistant roof credit"/);
  assert.equal(f.category, Category.COVERAGE_GAP);
});

test('without the roof\'s age only the deductible is worked out, and the report says so', () => {
  const x = hailCountry();
  delete x.renewal.roof_installed_year;
  delete x.prior_policy.roof_installed_year;
  const f = one(runInsuranceAudit(x), 'ROOF_CLAIM_EXAMPLE');
  assert.match(f.title, /about \$11,348 on the renewal/);
  assert.match(f.basis, /lower still/);
});

test('no hail example when the terms did not get worse', () => {
  const x = hailCountry();
  x.renewal.deductibles = x.prior_policy.deductibles;
  x.renewal.exclusions_endorsements = x.prior_policy.exclusions_endorsements;
  assert.equal(find(runInsuranceAudit(x), 'ROOF_CLAIM_EXAMPLE').length, 0);
});

test('a new edition of the same form is a question, not a dropped or added form', () => {
  const result = runInsuranceAudit(hailCountry());
  assert.match(one(result, 'FORM_EDITION_CHANGED').basis, /HO 00 03 went from edition 05 11 to 03 22/);
  assert.equal(find(result, 'ENDORSEMENT_DROPPED').length, 0);
});
