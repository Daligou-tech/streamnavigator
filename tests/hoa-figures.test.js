// The arithmetic and the building checks in api/_lib/hoa-figures.js, and the
// score that rests on them. Every association here is invented.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  pct, reservePosition, reserveTest, applyHoaFigures, untracedFigures,
} = require('../api/_lib/hoa-figures');
const { scoreRisk, applyComputedRiskScore } = require('../api/_lib/hoa-engine');
const view = require('../hoa-report-view');

const pool = (name, balance, fully, extra) => ({
  name, reserve_balance: balance, fully_funded_balance: fully, stated_percent_funded: -1, components: [], ...extra,
});
const NOW = new Date('2027-02-01T00:00:00Z');

// Two pools: 44% structural, 3% other, 27% together.
function report({ pools, building, signals, reserves } = {}) {
  return {
    headline: 'Reserves are {{percent_funded}} funded',
    summary: 'Short by {{reserve_shortfall_per_unit}} a unit.',
    risk_signals: {
      unit_count: 100, delinquency_rate_pct: -1, monthly_dues_per_unit: -1, special_assessment_announced: false,
      association_borrowing: false, material_litigation: false, insurance_red_flag: false,
      largest_component_due_months: -1, largest_component_cost: 900000, reserve_study_year: 2026,
      building: {
        in_florida: 'Yes', association_type: 'Condominium', habitable_stories: 18, year_built: 1981,
        structural_reserve_study: { status: 'Completed', date: 'May 2025', detail: '', citations: [{ document_title: 'SIRS', page_start: 2, page_end: 2, cited_text: 'Structural integrity reserve study' }] },
        inspection: { status: 'No further work required', date: '2024', detail: '', repair_deadline: '', citations: [] },
        ...building,
      },
      ...signals,
    },
    short_term_risk: { likelihood: 'Unlikely', cost_low: -1, cost_high: -1, funds_available: -1, stated_per_unit: -1, basis: 'Nothing is planned.' },
    mid_term_risk: { likelihood: 'Possible', cost_low: 900000, cost_high: 1100000, funds_available: 400000, stated_per_unit: -1, basis: 'The roof.' },
    reserve_health: {
      pools: pools || [pool('Structural (SIRS)', 4400000, 10000000), pool('Other', 210000, 7000000)],
      stated_percent_funded: -1,
      annual_contributions: [500000, 100000], recommended_contributions: [900000],
      budget: { year: '2027', assessment_income: 5000000, excludable_income: [], citations: [] },
      assessment: '',
      ...reserves,
    },
    findings: [],
  };
}
const entry = (r, re) => r.checks.entries.find((e) => re.test(e.title));

test('two pools are added up, shown apart, and the weak one raises the score', () => {
  const r = report();
  applyHoaFigures(r, NOW);
  assert.equal(r.reserve_health.percent_funded, '27%');
  assert.equal(r.reserve_health.reserve_balance, '$4,610,000');
  assert.deepEqual(r.reserve_health.pool_rows, [
    ['Structural (SIRS)', '44% funded: $4,400,000 of $10,000,000'], ['Other', '3% funded: $210,000 of $7,000,000']]);
  const { score, basis } = scoreRisk(r, NOW);
  assert.equal(score, 'High', 'the total decides Critical, not the thinnest pool');
  assert.match(basis, /27% funded/);
  assert.match(basis, /the Other reserve pool is 3% funded on its own/);
});

test('a healthy total does not hide an empty pool', () => {
  const r = report({ pools: [pool('Structural', 9000000, 10000000), pool('Other', 100000, 1000000)], reserves: { recommended_contributions: [600000] } });
  applyHoaFigures(r, NOW);
  assert.equal(r.reserve_health.percent_funded, '83%');
  assert.equal(scoreRisk(r, NOW).score, 'High');
});

test('one pool missing a figure means no total, not a total of the rest', () => {
  const pos = reservePosition({ pools: [pool('Structural', 4400000, 10000000), pool('Other', -1, 7000000)] });
  assert.equal(pos.percent, null);
  assert.equal(pos.balance, null);
});

test('a printed percentage is used when the balances are missing, and questioned when they disagree', () => {
  assert.equal(reservePosition({ pools: [pool('Reserves', -1, -1, { stated_percent_funded: 41 })] }).percent, 41);
  const r = report({ reserves: { stated_percent_funded: 35 } });
  applyHoaFigures(r, NOW);
  assert.equal(r.reserve_health.percent_funded, '27%');
  assert.match(r.reserve_health.notes.join(' '), /print 35% funded.*work out to 27%/);
});

test('a fully funded balance is worked out from components only when none is printed', () => {
  const components = [{ cost: 200000, useful_life_years: 20, remaining_life_years: 5 }, { cost: 100000, useful_life_years: 10, remaining_life_years: 10 }];
  const pos = reservePosition({ pools: [pool('Reserves', 75000, -1, { components })] });
  assert.equal(pos.fully, 150000);
  assert.equal(pos.percent, 50);
  assert.equal(pos.derived, true);
  components[1].cost = -1;
  assert.equal(reservePosition({ pools: [pool('Reserves', 75000, -1, { components })] }).percent, null);
});

test('rounding never carries a figure over a line it has not reached', () => {
  assert.equal(pct(29.6), '29.6%');
  assert.equal(pct(14.96), '14.9%');
  assert.equal(pct(22.5), '23%');
  assert.equal(pct(30), '30%');
});

test('the 15% test has four answers', () => {
  const budget = (assessment_income, ...amounts) => ({ assessment_income, excludable_income: amounts.map((amount) => ({ label: 'Utilities', amount })) });
  assert.equal(reserveTest(150, budget(1000)).result, 'Meets 15%');
  assert.match(reserveTest(140, budget(1000, 100)).result, /only after leaving out/);
  assert.equal(reserveTest(100, budget(1000, 100)).result, 'Below 15%');
  for (const unknown of [reserveTest(null, budget(1000)), reserveTest(100, budget(-1)), reserveTest(100, undefined), reserveTest(100, budget(1000, -1))]) {
    assert.match(unknown.result, /Can't tell/);
  }
});

test('estimates per unit are worked out here, with the sum shown', () => {
  const r = report();
  applyHoaFigures(r, NOW);
  assert.equal(r.mid_term_risk.estimated_per_unit_low, '$5,000');
  assert.equal(r.mid_term_risk.estimated_per_unit_high, '$7,000');
  assert.match(r.mid_term_risk.estimate_basis, /\$900,000 to \$1,100,000, less \$400,000 already available, divided equally among 100 units\./);
  assert.equal(r.short_term_risk.estimated_per_unit_low, '');
  const unknownUnits = report({ signals: { unit_count: -1 } });
  applyHoaFigures(unknownUnits, NOW);
  assert.equal(unknownUnits.mid_term_risk.estimated_per_unit_low, '');
});

test('a bill reserves might part-pay is a range, unless it is already announced', () => {
  const repairs = (extra) => {
    const r = report({ pools: [pool('Reserves', 780000, 1950000)], signals: { unit_count: 60 } });
    Object.assign(r.short_term_risk, { likelihood: 'Likely', cost_low: 1440000, cost_high: 1440000, funds_available: -1 }, extra);
    Object.assign(r.mid_term_risk, { same_bill_as_short_term: true });
    applyHoaFigures(r, NOW);
    return r;
  };
  const r = repairs();
  assert.equal(r.short_term_risk.estimated_per_unit_low, '$11,000');
  assert.equal(r.short_term_risk.estimated_per_unit_high, '$24,000');
  assert.match(r.short_term_risk.estimate_basis, /low end assumes all \$780,000 in reserves/);
  assert.match(view.answer(r).bill[1][1], /the same bill as above/);
  assert.equal(repairs({ funds_available: 0 }).short_term_risk.estimated_per_unit_low, '$24,000');
  assert.equal(repairs({ likelihood: 'Already announced' }).short_term_risk.estimated_per_unit_low, '$24,000');
});

test('a deadline given in days is shown as a date, only when the report date is exact', () => {
  const deadline = (date) => {
    const r = report({ building: { inspection: { status: 'Repairs required', date, detail: '', repair_deadline: 'within 365 days of the report', repair_within_days: 365 } } });
    applyHoaFigures(r, NOW);
    return entry(r, /inspection/).rows.find(([label]) => label === 'Repair deadline')[1];
  };
  assert.equal(deadline('September 15, 2026'), 'September 15, 2027 (within 365 days of the report)');
  assert.equal(deadline('September 2026'), 'within 365 days of the report');
});

test('placeholders are filled, and never reach the customer unfilled', () => {
  const r = report();
  applyHoaFigures(r, NOW);
  assert.equal(r.headline, 'Reserves are 27% funded');
  assert.equal(r.summary, 'Short by $123,900 a unit.');
  const none = report({ pools: [] });
  applyHoaFigures(none, NOW);
  assert.ok(!JSON.stringify(none).includes('{{'));
  assert.match(none.headline, /these documents do not establish/);
});

test('the Florida page comes first, with every check, its page and its rule', () => {
  const r = report();
  applyHoaFigures(r, NOW);
  const block = view.blocks(r)[0];
  assert.equal(block.id, 'checks');
  assert.equal(block.title, 'Florida building checks');
  assert.deepEqual(block.entries.map((e) => e.title), [
    'The 15% reserve test: Below 15%', 'Structural integrity reserve study: Completed',
    'Milestone inspection: No further work required', 'Reserves and cost per unit', 'What a Florida condo seller owes you']);
  assert.equal(view.pageRef(block.entries[1].citations[0]), 'SIRS, p. 2');
  assert.ok(block.entries[1].sources[0].url.startsWith('https://www.flsenate.gov/'));
  assert.match(entry(r, /15%/).rows.join(' '), /12%/);
  assert.match(entry(r, /cost per unit/).rows.join('|'), /Reserve shortfall per unit,\$123,900\|.*Largest job ahead, per unit,\$9,000/);
  assert.doesNotMatch(JSON.stringify(r.checks), /can't get a loan/);
});

test('what the documents leave out is named, with what to ask for', () => {
  const missing = { status: 'Not in the documents', date: '', detail: '', citations: [] };
  const r = report({
    building: { structural_reserve_study: missing, inspection: { ...missing, repair_deadline: '' } },
    signals: { unit_count: -1 },
    reserves: { annual_contributions: [], budget: { year: '', assessment_income: -1, excludable_income: [] } },
  });
  applyHoaFigures(r, NOW);
  for (const re of [/15%/, /Structural integrity/, /Milestone/, /cost per unit/]) {
    assert.ok(entry(r, re).rows.some(([label]) => label === 'Ask for'), `${re} says what to ask for`);
  }
  assert.match(entry(r, /15%/).title, /Can't tell/);
  assert.doesNotMatch(scoreRisk(r, NOW).basis, /inspection|structural reserve study/, 'missing is not overdue');
});

test('a failed inspection names the lender rule, and one done late says so', () => {
  const text = (over) => {
    const r = report({ building: { year_built: 1994, ...over } });
    applyHoaFigures(r, NOW);
    return entry(r, /inspection/);
  };
  const failed = text({ inspection: { status: 'Repairs required', date: 'September 15, 2026', detail: '', repair_deadline: '' } });
  assert.match(failed.text.join(' '), /no later than the end of 2025 under state law\. A county or city can set an earlier date/);
  assert.match(failed.text.join(' '), /dated after that/);
  assert.match(failed.text.join(' '), /Fannie Mae.*\$10,000 a unit/);
  assert.equal(failed.sources.length, 2);
  const passed = text({ inspection: { status: 'No further work required', date: '2024', detail: '', repair_deadline: '' } });
  assert.doesNotMatch(passed.text.join(' '), /dated after that|Fannie Mae/);
});

test('a failed or overdue inspection scores High, in any state for a failed one', () => {
  const strong = { pools: [pool('Reserves', 900000, 1000000)], reserves: { recommended_contributions: [600000] } };
  const scored = (building, now = NOW) => {
    const r = report({ ...strong, building });
    applyHoaFigures(r, now);
    return { ...scoreRisk(r, now), titles: r.checks.entries.map((e) => e.title).join('|') };
  };
  const inspection = (status) => ({ inspection: { status, date: '', detail: '', repair_deadline: '' } });
  assert.equal(scored({}).score, 'Low');
  assert.equal(scored(inspection('Repairs required')).score, 'High');
  assert.equal(scored({ in_florida: 'No', ...inspection('Phase two required') }).score, 'High');
  assert.match(scored({ in_florida: 'No', ...inspection('Phase two required') }).titles, /Structural inspection: Phase two required/);

  const late = scored(inspection('Stated as not done'));
  assert.equal(late.score, 'High');
  assert.match(late.titles, /Milestone inspection: Overdue/);
  assert.equal(scored({ year_built: 2005, ...inspection('Stated as not done') }).score, 'Low', 'not due until 2035');
  assert.equal(scored({ habitable_stories: 2, ...inspection('Stated as not done') }).score, 'Low', 'two stories are not covered');
  assert.equal(scored({ habitable_stories: -1, ...inspection('Stated as not done') }).score, 'Low', 'stories unknown, so not called overdue');

  const noStudy = { structural_reserve_study: { status: 'Stated as not done', date: '', detail: '' } };
  assert.equal(scored(noStudy).score, 'High');
  assert.equal(scored(noStudy, new Date('2026-12-26T00:00:00Z')).score, 'Low', 'the last possible date has not passed');
});

test('outside Florida there is no Florida law on the page', () => {
  const r = report({ building: { in_florida: 'No', inspection: { status: 'Not in the documents' } } });
  applyHoaFigures(r, NOW);
  assert.deepEqual(r.checks.entries.map((e) => e.title.split(':')[0]), ['The 15% reserve test', 'Reserves and cost per unit']);
  assert.doesNotMatch(JSON.stringify(r.checks), /Florida/);
});

test('a dollar figure from nowhere is caught, and ours and the documents\' are not', () => {
  const r = report();
  applyHoaFigures(r, NOW);
  r.findings = [{ detail: 'The roof is $900,000, short $123,900 a unit, and $77,777 more.' }];
  assert.deepEqual(untracedFigures(r, 'Roof replacement: $900,000.'), [77777]);
});

test('a report written before pools existed is left alone', () => {
  const old = { reserve_health: { percent_funded: '23%', reserve_balance: '$1' } };
  assert.equal(applyHoaFigures(old, NOW), null);
  assert.deepEqual(old, { reserve_health: { percent_funded: '23%', reserve_balance: '$1' } });
});

test('the free check gives the same figures under the names its page reads', () => {
  const { scorecardFigures } = require('../api/hoa-scorecard').__internal;
  const { reserve_health: rh } = report();
  const sc = scorecardFigures({ ...rh, unit_count: 100, largest_project: { name: 'Roof', year: '2029', cost: 900000 } });
  assert.match(sc.headline, /^The reserves are 27% funded\. .*Roof at \$900,000, planned for 2029/);
  assert.match(sc.headline, /haven't seen a structural inspection or the board minutes/, 'two documents never say no work is due');
  assert.equal(sc.band, 'Weak');
  assert.equal(sc.largest_project.per_unit, '$9,000');
  assert.match(sc.funding_gap, /\$600,000 a year and the study recommends \$900,000: \$300,000 a year short/);
  assert.deepEqual(sc.reserve_test, { result: 'Below 15%', share: '12%' });
  const blank = scorecardFigures({ pools: [], annual_contributions: [], recommended_contributions: [], budget: {}, unit_count: -1 });
  assert.equal(blank.band, 'Cannot assess');
  assert.equal(blank.percent_funded, '');
});

test('a decision is set against the cancellation date', () => {
  const when = (w, date) => view.answer({ upcoming_decisions: [{ decision: 'The treasurer presents options', when: w }] }, { cancellationDate: date }).decisions[0].join(' | ');
  assert.equal(when('January 2027', '2026-12-30'), 'January 2027 | The treasurer presents options: after your cancellation date, December 30, 2026.');
  assert.match(when('January 2027', '2027-01-08'), /may fall on or after your cancellation date/);
  assert.match(when('January 14, 2027', '2027-01-08'), /: after your/);
  assert.match(when('January 5, 2027', '2027-01-08'), /: before your/);
  assert.match(when('', '2027-01-08'), /No date given \| .*may come after/);
  assert.match(when('January 2027', ''), /check this against your cancellation date/);
});

test('the message asks for what is missing once, with pages, and gives no notice', () => {
  const cite = [{ document_title: 'Minutes', page_start: 2, page_end: 2, cited_text: 'x' }];
  const r = report({ building: { structural_reserve_study: { status: 'Not in the documents' }, inspection: { status: 'Not in the documents' } } });
  r.documents_missing = [{ document: 'The latest inspection report', citations: cite }];
  r.questions_for_hoa = [{ question: 'Has the board voted?', citations: cite }];
  applyHoaFigures(r, NOW);
  const { copy } = view.blocks(r, { cancellationDate: '2027-02-10' }).find((b) => b.id === 'message');
  assert.match(copy, /before February 10\./);
  assert.match(copy, /- The latest inspection report \(see Minutes, p\. 2\)/);
  assert.match(copy, /- Has the board voted\? \(see Minutes, p\. 2\)/);
  assert.match(copy, /structural integrity reserve study, or a written statement/);
  assert.equal(copy.match(/inspection report/g).length, 1, 'our own ask is dropped when the report already lists it');
  assert.doesNotMatch(copy, /cancel/i);
});

test('a percentage deductible is worked out, in total and per unit, as a cost after a loss', () => {
  const insurance = { peril: 'Named storm', deductible_percent: 5, insured_value: 78000000, deductible_amount: -1, previous_deductible: 50000 };
  const r = report({ signals: { unit_count: 300, insurance } });
  r.summary = 'Up to {{deductible_per_unit}} a unit after a storm.';
  applyHoaFigures(r, NOW);
  const e = entry(r, /Insurance deductible: Named storm/);
  assert.deepEqual(e.rows, [['Deductible', '5% of $78,000,000'], ['In dollars', '$3,900,000'], ['Per unit', '$13,000'], ['Deductible before', '$50,000']]);
  assert.match(e.text[0], /only after a loss/);
  assert.equal(r.summary, 'Up to $13,000 a unit after a storm.');
  const unknown = report({ signals: { insurance: { ...insurance, insured_value: -1 } } });
  applyHoaFigures(unknown, NOW);
  assert.ok(entry(unknown, /Insurance/).rows.some(([label]) => label === 'Ask for'));
});

test('a closing fee set in months of dues is shown in dollars', () => {
  const r = report({ signals: { monthly_dues_per_unit: 410 } });
  r.restrictions = { fees_at_closing: [{ label: 'Contribution', amount: 'two months of the regular assessment', months_of_dues: 2, payer: 'Buyer' }] };
  applyHoaFigures(r, NOW);
  assert.equal(r.restrictions.fees_at_closing[0].amount, '$820 (two months of the regular assessment, at $410 a month)');
  assert.deepEqual(untracedFigures(r, 'Monthly assessment per unit: $410'), []);
});

test('our own sum in the score is not reported as untraced', () => {
  const r = report({
    pools: [pool('Reserves', 640000, 800000)],
    signals: { largest_component_due_months: 18, largest_component_cost: 1500000 },
    reserves: { annual_contributions: [120000], recommended_contributions: [120000] },
  });
  applyHoaFigures(r, NOW);
  applyComputedRiskScore(r);
  assert.match(r.risk_score_basis, /\$820,000/);
  assert.deepEqual(untracedFigures(r, 'Roof $1,500,000'), []);
});
