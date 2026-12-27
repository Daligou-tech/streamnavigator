// Unit tests for the deterministic Closing Disclosure audit checks. Every
// expected value here is hand-computed and stated in the comment above it, so a
// failure means the code moved, not that the fixture drifted.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  Severity, EvidenceKind, Actionability, Bucket,
  rankFindings, daysToMonthEndInclusive, perDiem, checkPrepaidInterest,
  checkEscrowCushion, checkProration, checkSectionArithmetic, checkCashToClose,
  detectDuplicates, assignBucket, businessDaysBetween,
  selectBaseline, analyzeTolerances, cureDeadlineNote, reconcileContract,
  gateExtraction, matchCharges, nameSimilarity,
} = require('../api/_lib/closing-audit');

// --- prepaid interest -------------------------------------------------------

test('day count runs from the closing date through month end, inclusive', () => {
  assert.equal(daysToMonthEndInclusive('2026-03-18'), 14); // 18..31 March
  assert.equal(daysToMonthEndInclusive('2026-02-01'), 28);
});

test('per-diem on a 365-day basis', () => {
  // 400,000 * 6.5% = 26,000 / 365 = 71.2328767
  assert.equal(Number(perDiem(400000, 6.5, 365).toFixed(4)), 71.2329);
});

test('a correct prepaid interest charge reconciles', () => {
  // 71.2328767 * 14 days = 997.26
  const f = checkPrepaidInterest({
    loanAmount: 400000, annualRatePct: 6.5, closingDate: '2026-03-18', chargedAmount: 997.26,
  });
  assert.equal(f.severity, Severity.WITHIN_NORMS);
  assert.equal(f.expected, 997.26);
});

test('a 360-day-basis lender also reconciles', () => {
  // 26,000 / 360 = 72.2222 * 14 = 1011.11
  const f = checkPrepaidInterest({
    loanAmount: 400000, annualRatePct: 6.5, closingDate: '2026-03-18', chargedAmount: 1011.11,
  });
  assert.equal(f.severity, Severity.WITHIN_NORMS);
  assert.equal(f.detail.basis, 360);
});

test('a wrong day count is caught and the implied days reverse-solved', () => {
  // billed 30 days instead of 14: 71.2328767 * 30 = 2136.99
  const f = checkPrepaidInterest({
    loanAmount: 400000, annualRatePct: 6.5, closingDate: '2026-03-18', chargedAmount: 2136.99,
  });
  assert.equal(f.severity, Severity.CONFIRMED_MATH_ERROR);
  assert.equal(f.expected, 997.26);          // canonical basis, not the nearest-fitting one
  assert.equal(f.dollarImpact, 1139.73);
  assert.equal(Math.round(f.detail.impliedDays), 30);
  assert.equal(f.askLender, true);
});

// A day count printed on the Section F line is the lender's claim, not a fact.
//
// This check used to take `daysCharged` at face value and only verify the
// multiplication, which meant it could not fail in practice: every real Closing
// Disclosure prints its own day count ("$53.42 per day from 04/15 to 05/07"),
// and lender software multiplies correctly. A 22-day charge on a loan closing
// 15 April reconciled, and the customer was told prepaid interest was correct —
// while the sample report on the marketing page advertised catching exactly
// that. The arithmetic still has to hold; so does the day count.
test('a stated day count longer than the closing date supports is caught', () => {
  // 300,000 at 6.5% = 53.4247/day. Closing 15 April leaves 16 days to month
  // end, but the line bills 22 — and 22 x 53.4247 = 1175.34, so it "reconciles".
  const f = checkPrepaidInterest({
    loanAmount: 300000, annualRatePct: 6.5, closingDate: '2026-04-15',
    chargedAmount: 1175.24, daysCharged: 22,
  });
  assert.equal(f.severity, Severity.POTENTIAL_OVERCHARGE);
  assert.equal(f.actionability, Actionability.CHANGEABLE_BEFORE_CLOSING);
  assert.equal(f.detail.supportedDays, 16);
  assert.equal(f.detail.excessDays, 6);
  assert.equal(f.dollarImpact, 320.45);
  assert.equal(f.askLender, true);
  // A deferred first payment is a real and legitimate reason for a longer
  // period, so this must read as a question, not an accusation.
  assert.match(f.whyItMatters, /not automatically\s+wrong|deferred/);
});

test('a stated day count that matches the closing date still reconciles', () => {
  const f = checkPrepaidInterest({
    loanAmount: 300000, annualRatePct: 6.5, closingDate: '2026-04-15',
    chargedAmount: 53.4247 * 16, daysCharged: 16,
  });
  assert.equal(f.severity, Severity.WITHIN_NORMS);
});

// Lenders differ on whether the disbursement day and the first of the following
// month are counted. One day either way is convention, not an overcharge, and
// flagging it would put a wrong number in a customer's mouth in front of the
// person about to fund their house.
test('one day over the supported count is treated as convention, not overcharge', () => {
  const f = checkPrepaidInterest({
    loanAmount: 300000, annualRatePct: 6.5, closingDate: '2026-04-15',
    chargedAmount: 53.4247 * 17, daysCharged: 17,
  });
  assert.equal(f.severity, Severity.WITHIN_NORMS);
});

test('two days over is flagged', () => {
  const f = checkPrepaidInterest({
    loanAmount: 300000, annualRatePct: 6.5, closingDate: '2026-04-15',
    chargedAmount: 53.4247 * 18, daysCharged: 18,
  });
  assert.equal(f.severity, Severity.POTENTIAL_OVERCHARGE);
  assert.equal(f.detail.excessDays, 2);
});

test('fewer days than supported is in the customer favour and is not nagged about', () => {
  const f = checkPrepaidInterest({
    loanAmount: 300000, annualRatePct: 6.5, closingDate: '2026-04-15',
    chargedAmount: 53.4247 * 10, daysCharged: 10,
  });
  assert.equal(f.severity, Severity.WITHIN_NORMS);
});

// The stated count does not rescue arithmetic that does not work: a line that
// neither multiplies out NOR matches the closing date is still a math error.
test('a stated day count does not excuse a charge that does not multiply out', () => {
  const f = checkPrepaidInterest({
    loanAmount: 300000, annualRatePct: 6.5, closingDate: '2026-04-15',
    chargedAmount: 1500, daysCharged: 22,
  });
  assert.equal(f.severity, Severity.CONFIRMED_MATH_ERROR);
});

// --- escrow -----------------------------------------------------------------

test('escrow cushion exactly at the RESPA cap passes', () => {
  // (6000 + 1800) / 6 = 1300
  const f = checkEscrowCushion({ tax: 6000, hoi: 1800 }, 1300);
  assert.equal(f.severity, Severity.WITHIN_NORMS);
  assert.equal(f.expected, 1300);
  assert.equal(f.evidence, EvidenceKind.HARD_STATUTE);
});

test('escrow cushion over the cap is a potential overcharge', () => {
  const f = checkEscrowCushion({ tax: 6000, hoi: 1800 }, 1950);
  assert.equal(f.severity, Severity.POTENTIAL_OVERCHARGE);
  assert.equal(f.dollarImpact, 650);
});

test('no disbursement data means no conclusion, not a guess', () => {
  const f = checkEscrowCushion({}, 1300);
  assert.equal(f.severity, Severity.REQUIRES_DOCUMENTATION);
  assert.equal(f.evidence, EvidenceKind.NONE);
});

// --- prorations -------------------------------------------------------------

test('a tax line that prints only the days being charged is checked against the yearly bill', () => {
  const line = {
    label: 'County Taxes', annualAmount: 3570, periodStart: '2027-01-01', periodEnd: '2027-01-14',
    prorationDate: '2027-01-15', chargedAmount: 136.93, payer: 'seller',
  };
  const right = checkProration(line);
  assert.equal(right.severity, 'within_norms');
  assert.equal(right.expected, 136.93);
  assert.match(right.basis, /14 days/);
  const wrong = checkProration({ ...line, chargedAmount: 236.93 });
  assert.equal(wrong.severity, Severity.REQUIRES_DOCUMENTATION);
  assert.equal(wrong.askSettlement, true);
});

test("buyer's share of a calendar-year tax proration", () => {
  // 7300 / 365 = 20.00/day; 1..31 Dec = 31 days = 620.00
  const f = checkProration({
    label: 'County taxes', annualAmount: 7300,
    periodStart: '2026-01-01', periodEnd: '2026-12-31',
    prorationDate: '2026-12-01', chargedAmount: 620.0,
  });
  assert.equal(f.severity, Severity.WITHIN_NORMS);
  assert.equal(f.detail.days, 31);
});

test('a proration error is flagged with its dollar impact', () => {
  const f = checkProration({
    label: 'County taxes', annualAmount: 7300,
    periodStart: '2026-01-01', periodEnd: '2026-12-31',
    prorationDate: '2026-12-01', chargedAmount: 820.0,
  });
  assert.equal(f.severity, Severity.CONFIRMED_MATH_ERROR);
  assert.equal(f.dollarImpact, 200);
});

// --- arithmetic -------------------------------------------------------------

const totals = (over = {}) => Object.assign({
  A: 3200, B: 1450, C: 2100, D: 6750,
  E: 1875, F: 2410, G: 1830, H: 500, I: 6615,
  J: 13365, lenderCredits: 0,
}, over);

test('a clean page 2 produces no findings', () => {
  assert.deepEqual(checkSectionArithmetic(totals()), []);
});

test('lender credits reduce J', () => {
  assert.deepEqual(checkSectionArithmetic(totals({ lenderCredits: 1000, J: 12365 })), []);
});

test('a subtotal that does not foot is a confirmed math error', () => {
  const out = checkSectionArithmetic(totals({ D: 6950 }));
  assert.equal(out[0].checkId, 'ARITH_D (Total Loan Costs)');
  assert.equal(out[0].dollarImpact, 200);
  assert.equal(out[0].severity, Severity.CONFIRMED_MATH_ERROR);
});

test('Cash to Close reconciles', () => {
  // 13365 + 80000 - 15000 - 6000 - 1200 = 71165
  const f = checkCashToClose({
    totalClosingCostsJ: 13365, downPaymentFundsFromBorrower: 80000,
    deposit: 15000, sellerCredits: 6000, adjustmentsAndOtherCredits: 1200,
    statedCashToClose: 71165,
  });
  assert.equal(f.severity, Severity.WITHIN_NORMS);
});

test('a Cash to Close mismatch is caught — this is the number they wire', () => {
  const f = checkCashToClose({
    totalClosingCostsJ: 13365, downPaymentFundsFromBorrower: 80000,
    deposit: 15000, sellerCredits: 6000, adjustmentsAndOtherCredits: 1200,
    statedCashToClose: 73665,
  });
  assert.equal(f.severity, Severity.CONFIRMED_MATH_ERROR);
  assert.equal(f.dollarImpact, 2500);
});

// --- duplicates -------------------------------------------------------------

test('settlement fee and closing fee from the same payee is a duplicate candidate', () => {
  const out = detectDuplicates([
    { section: 'B', label: 'Settlement Fee', amount: 695, payee: 'Acme Title LLC' },
    { section: 'C', label: 'Closing Fee', amount: 450, payee: 'Acme Title, LLC' },
  ]).filter((f) => f.checkId === 'DUPLICATE_CANDIDATE');
  assert.equal(out.length, 1);
  assert.equal(out[0].severity, Severity.POTENTIAL_DUPLICATE);
  assert.equal(out[0].dollarImpact, 450);
  assert.equal(out[0].detail.samePayee, true);
});

test('unrelated fees do not produce false positives', () => {
  assert.deepEqual(detectDuplicates([
    { section: 'B', label: 'Appraisal Fee', amount: 650, payee: 'Valuation Co' },
    { section: 'C', label: 'Survey', amount: 475, payee: 'Survey Co' },
  ]), []);
});

test('three or more Section A lender charges surface as stacking', () => {
  const out = detectDuplicates([
    { section: 'A', label: 'Processing Fee', amount: 595, payee: 'Bank' },
    { section: 'A', label: 'Underwriting Fee', amount: 895, payee: 'Bank' },
    { section: 'A', label: 'Administration Fee', amount: 350, payee: 'Bank' },
  ]).filter((f) => f.checkId === 'LENDER_FEE_STACKING');
  assert.equal(out.length, 1);
  assert.equal(out[0].dollarImpact, 1840);
  assert.equal(out[0].severity, Severity.REQUIRES_DOCUMENTATION);
});

// --- benchmarking, and the absence of it ------------------------------------

test('the audit module offers no way to compare a charge against an outside figure', () => {
  // Four tests stood here, all passing: a missing benchmark becoming
  // CANNOT_BENCHMARK, a promulgated rate mismatch, a market range labelled as a
  // norm rather than a limit, and an escalation far above that range. None of
  // them should exist, because the function they exercised should not.
  //
  // Benchmarking was removed in full on 2026-09-13 — market rates and statutory
  // rates alike. A rate corpus has to be maintained, every jurisdiction moves at
  // its own pace, and a rate that goes quietly stale produces a confident
  // accusation with a dollar figure on it, aimed at the settlement agent the
  // customer still has to close with.
  //
  // So this asserts the absence, which is the actual product promise. The page
  // says the product does not judge whether a fee is too expensive; the way to
  // keep that true is for the engine to have no mechanism for saying it.
  const auditModule = require('../api/_lib/closing-audit');
  assert.equal(typeof auditModule.compareToBenchmark, 'undefined',
    'compareToBenchmark is back, and the page promises the opposite');

  const engineSrc = fs.readFileSync(
    path.join(__dirname, '..', 'api', '_lib', 'closing-extract.js'), 'utf8');
  assert.ok(!/getBenchmark/.test(engineSrc),
    'the engine accepts a benchmark supplier again');
});

// --- tolerance buckets ------------------------------------------------------

test('without a written provider list a shoppable service keeps the 10% limit', () => {
  // Comment 19(e)(3)(iii)-2: whoever the consumer chose, unless it is an affiliate.
  const fee = { label: 'Settlement Fee', amount: 695, category: 'settlement_service', shoppable: true };
  assert.equal(assignBucket(fee, false)[0], Bucket.TEN_PCT);
  assert.equal(assignBucket({ ...fee, providerOnLenderList: false }, false)[0], Bucket.TEN_PCT);
  assert.equal(assignBucket({ ...fee, category: 'affiliate_service' }, false)[0], Bucket.ZERO);
});

test('a shoppable service taken from the list is 10% cumulative', () => {
  const [b] = assignBucket(
    { category: 'settlement_service', shoppable: true, providerOnLenderList: true }, true
  );
  assert.equal(b, Bucket.TEN_PCT);
});

test('shopping off-list removes the tolerance', () => {
  const [b] = assignBucket(
    { category: 'settlement_service', shoppable: true, providerOnLenderList: false }, true
  );
  assert.equal(b, Bucket.NO_TOL);
});

test("don't-know keeps the 10% limit", () => {
  const [b] = assignBucket({ category: 'settlement_service', shoppable: true }, null);
  assert.equal(b, Bucket.TEN_PCT);
});

test('transfer tax is zero tolerance; prepaid interest has none', () => {
  assert.equal(assignBucket({ category: 'transfer_tax' }, true)[0], Bucket.ZERO);
  assert.equal(assignBucket({ category: 'prepaid_interest' }, true)[0], Bucket.NO_TOL);
});

// --- baseline selection -----------------------------------------------------

const le = (docId, dateIssued, cc = null, dateReceived = null, charges = {}) =>
  ({ docId, dateIssued, dateReceived, changedCircumstanceDocumented: cc, charges });

test('a timely, documented revision becomes the baseline', () => {
  const { baseline, findings } = selectBaseline(
    [le('LE1', '2026-01-05'), le('LE2', '2026-02-01', true)], '2026-03-01'
  );
  assert.equal(baseline.docId, 'LE2');
  assert.deepEqual(findings, []);
});

test('an undocumented revision does not reset the baseline', () => {
  const { baseline, findings } = selectBaseline(
    [le('LE1', '2026-01-05'), le('LE2', '2026-02-01', false)], '2026-03-01'
  );
  assert.equal(baseline.docId, 'LE1');
  assert.equal(findings[0].checkId, 'TRID_BASELINE_CIRCUMSTANCE');
});

test('a revision delivered too late is flagged as a post-closing issue', () => {
  const { baseline, findings } = selectBaseline(
    [le('LE1', '2026-01-05'), le('LE2', '2026-02-26', true, '2026-02-26')], '2026-03-01'
  );
  assert.equal(baseline.docId, 'LE1');
  assert.equal(findings[0].checkId, 'TRID_BASELINE_TIMING');
  assert.equal(findings[0].actionability, Actionability.POST_CLOSING_REMEDY);
});

test('business day count excludes Sundays', () => {
  // Mon 2026-02-23 -> Sun 2026-03-01 is 6 calendar days, 5 excluding the Sunday
  assert.equal(businessDaysBetween('2026-02-23', '2026-03-01'), 5);
});

// --- tolerance analysis -----------------------------------------------------

test('a zero-tolerance increase produces a cure estimate', () => {
  const base = le('LE1', '2026-01-05', null, null,
    { uw: { label: 'Underwriting Fee', amount: 500, category: 'lender_fee' } });
  const out = analyzeTolerances(base,
    { uw: { label: 'Underwriting Fee', amount: 700, category: 'lender_fee' } }, true);
  assert.equal(out.length, 1);
  assert.equal(out[0].severity, Severity.POTENTIAL_TRID_VIOLATION);
  assert.equal(out[0].dollarImpact, 200);
  assert.match(out[0].basis, /1026\.19\(e\)\(3\)\(i\)/);
});

test('a decrease is not a violation', () => {
  const base = le('LE1', '2026-01-05', null, null,
    { uw: { label: 'Underwriting Fee', amount: 700, category: 'lender_fee' } });
  assert.deepEqual(
    analyzeTolerances(base, { uw: { label: 'Underwriting Fee', amount: 500, category: 'lender_fee' } }, true),
    []
  );
});

test('the 10% bucket is tested in aggregate', () => {
  // baseline 400 + 600 = 1000; allowed 1100; CD 500 + 650 = 1150; cure 50
  const base = le('LE1', '2026-01-05', null, null, {
    rec: { label: 'Recording fees', amount: 400, category: 'recording_fee' },
    ts: { label: 'Settlement fee', amount: 600, category: 'settlement_service', shoppable: true, providerOnLenderList: true },
  });
  const out = analyzeTolerances(base, {
    rec: { label: 'Recording fees', amount: 500, category: 'recording_fee' },
    ts: { label: 'Settlement fee', amount: 650, category: 'settlement_service', shoppable: true, providerOnLenderList: true },
  }, true);
  assert.equal(out.length, 1);
  assert.equal(out[0].checkId, 'TRID_TEN_PERCENT');
  assert.equal(out[0].expected, 1100);
  assert.equal(out[0].dollarImpact, 50);
});

test('an increase inside the 10% band is reported as permitted, never as a problem', () => {
  const base = le('LE1', '2026-01-05', null, null,
    { rec: { label: 'Recording fees', amount: 400, category: 'recording_fee' } });
  const out = analyzeTolerances(base, { rec: { label: 'Recording fees', amount: 430, category: 'recording_fee' } }, true);
  assert.equal(out.length, 1);
  assert.equal(out[0].severity, 'within_norms');
  assert.equal(out[0].dollarImpact, null);
  assert.match(out[0].basis, /\$440\.00/);
});

test('taxes lumped with recording fees on the Loan Estimate do not hide an increase', () => {
  const base = le('LE1', '2026-01-05', null, null, {
    rec: { label: 'Recording Fees and Other Taxes', amount: 2753, category: 'recording_fee' },
    sur: { label: 'Survey Fee', amount: 475, category: 'survey', shoppable: true },
  });
  const out = analyzeTolerances(base, {
    rec: { section: 'E', label: 'Recording Fees', amount: 128, category: 'recording_fee' },
    sur: { section: 'C', label: 'Survey Fee', amount: 700, category: 'survey', shoppable: true },
  }, true);
  const ten = out.find((f) => f.checkId === 'TRID_TEN_PERCENT');
  assert.equal(ten.dollarImpact, 177.5);
});

test('answering "no" to the provider-list question still allows a rise of up to 10%', () => {
  const base = le('LE1', '2026-01-05', null, null,
    { t: { label: 'Settlement fee', amount: 600, category: 'settlement_service', shoppable: true } });
  const out = analyzeTolerances(base,
    { t: { label: 'Settlement fee', amount: 650, category: 'settlement_service', shoppable: true } }, false);
  assert.equal(out[0].checkId, 'TRID_TEN_PERCENT');
  assert.equal(out[0].severity, Severity.WITHIN_NORMS);
});

test('a charge we cannot match is reported as ambiguous, not as an increase', () => {
  // This previously asserted the bug: an unmatched charge was reported as a
  // full-amount tolerance violation. A charge missing from the Loan Estimate may
  // be genuinely new, or may be the same charge under a different name. Claiming
  // the former manufactures a confident accusation out of a naming difference.
  const base = le('LE1', '2026-01-05', null, null, {});
  const out = analyzeTolerances(base,
    { admin: { label: 'Administration Fee', amount: 395, category: 'lender_fee' } }, true);
  assert.equal(out.length, 1);
  assert.equal(out[0].checkId, 'TRID_UNMATCHED_CHARGE');
  assert.equal(out[0].severity, Severity.REQUIRES_DOCUMENTATION);
  assert.equal(out[0].dollarImpact, null);   // never presented as money owed
  assert.equal(out[0].charged, 395);
});

test('the cure deadline is 60 days after consummation', () => {
  assert.match(cureDeadlineNote('2026-03-18'), /2026-05-17/);
});

test('recording fees that did not fall are counted in the 10% group', () => {
  const base = le('LE1', '2026-12-15', null, null, {
    rec: { label: 'Recording Fees and Other Taxes', amount: 90, category: 'recording_fee' },
    sur: { label: 'Survey Fee', amount: 2477, category: 'survey', shoppable: true },
  });
  const ten = analyzeTolerances(base, {
    rec: { section: 'E', label: 'Recording Fees', amount: 90, category: 'recording_fee' },
    sur: { section: 'C', label: 'Survey Fee', amount: 2547, category: 'survey', shoppable: true },
  }, true).find((f) => f.checkId === 'TRID_TEN_PERCENT');
  assert.equal(ten.severity, 'within_norms');
  assert.match(ten.basis, /\$2,567\.00 may rise to \$2,823\.70, and the Closing Disclosure total is \$2,637\.00/);
  assert.match(ten.basis, /not to a provider you chose yourself/);
});

// --- contract ---------------------------------------------------------------

test('a shrunken seller credit is caught', () => {
  const out = reconcileContract(
    [{ label: 'Seller credit', amount: 10000, provision: 'Section 12(b) of the purchase agreement' }],
    { 'Seller credit': 7500 }
  );
  assert.equal(out[0].severity, Severity.POTENTIAL_OVERCHARGE);
  assert.equal(out[0].dollarImpact, 2500);
  assert.equal(out[0].evidence, EvidenceKind.CONTRACT);
});

test('a credit that landed in full passes', () => {
  const out = reconcileContract(
    [{ label: 'Seller credit', amount: 10000, provision: 'Section 12(b)' }],
    { 'Seller credit': 10000 }
  );
  assert.equal(out[0].severity, Severity.WITHIN_NORMS);
});

// --- extraction + ranking ---------------------------------------------------

test('low-confidence fields are excluded rather than guessed', () => {
  const { usable, warnings } = gateExtraction([
    { name: 'Loan amount', page: 1, confidence: 0.99 },
    { name: "Owner's title policy", page: 2, confidence: 0.42 },
  ]);
  assert.deepEqual(usable.map((f) => f.name), ['Loan amount']);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].actionability, Actionability.NEEDS_DOCS);
  assert.match(warnings[0].title, /page 2/);
});

test('ranking orders by severity then dollars, and drops nothing', () => {
  const fs = [
    { checkId: 'a', severity: Severity.INFORMATIONAL, dollarImpact: 0 },
    { checkId: 'b', severity: Severity.CONFIRMED_MATH_ERROR, dollarImpact: 25 },
    { checkId: 'c', severity: Severity.POTENTIAL_TRID_VIOLATION, dollarImpact: 2400 },
    { checkId: 'd', severity: Severity.CONFIRMED_MATH_ERROR, dollarImpact: 900 },
  ];
  assert.deepEqual(rankFindings(fs).map((f) => f.checkId), ['d', 'b', 'c', 'a']);
  assert.equal(rankFindings(fs).length, 4);
});

// --- charge matching between the two documents -------------------------------
// The single largest source of false positives. An exact-key match meant the
// same fee worded differently on each document did not pair, and the full amount
// was reported as a tolerance increase.

test('the same fee worded differently still matches', () => {
  const { pairs, unmatchedCd } = matchCharges(
    { 'settlement_service:settlement_agent_fee': { label: 'Settlement Agent Fee', amount: 500, category: 'settlement_service' } },
    { 'settlement_service:title_settlement_fee': { label: 'Title - Settlement Fee', amount: 500, category: 'settlement_service' } }
  );
  assert.equal(pairs.length, 1);
  assert.equal(unmatchedCd.length, 0);
  assert.equal(pairs[0].matchedBy, 'category+amount');
});

test('no violation is reported when the amount did not change', () => {
  const base = le('LE1', '2026-01-05', null, null, {
    'settlement_service:settlement_agent_fee': { label: 'Settlement Agent Fee', amount: 500, category: 'settlement_service' },
  });
  const out = analyzeTolerances(base, {
    'settlement_service:title_settlement_fee': { label: 'Title - Settlement Fee', amount: 500, category: 'settlement_service' },
  }, false);
  assert.deepEqual(out, []);
});

test('a real increase is still caught through a renamed line', () => {
  const base = le('LE1', '2026-01-05', null, null, {
    'lender_fee:underwriting_fee': { label: 'Underwriting Fee', amount: 500, category: 'lender_fee' },
  });
  const out = analyzeTolerances(base, {
    'lender_fee:underwriting_and_review_fee': { label: 'Underwriting and Review Fee', amount: 700, category: 'lender_fee' },
  }, true);
  assert.equal(out.length, 1);
  assert.equal(out[0].checkId, 'TRID_ZERO_TOLERANCE');
  assert.equal(out[0].dollarImpact, 200);
  assert.match(out[0].basis, /Matched to "Underwriting Fee"/);
});

test('a shared payee matches when names and amounts both differ', () => {
  const { pairs } = matchCharges(
    { 'settlement_service:closing_services': { label: 'Closing Services', amount: 400, category: 'settlement_service', payee: 'Acme Title LLC' } },
    { 'settlement_service:escrow_handling': { label: 'Escrow Handling', amount: 450, category: 'settlement_service', payee: 'Acme Title, LLC' } }
  );
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].matchedBy, 'category+payee');
});

test('one Loan Estimate charge is never consumed by two CD charges', () => {
  const { pairs, unmatchedCd } = matchCharges(
    { 'lender_fee:processing': { label: 'Processing Fee', amount: 500, category: 'lender_fee' } },
    {
      'lender_fee:processing': { label: 'Processing Fee', amount: 500, category: 'lender_fee' },
      'lender_fee:processing_2': { label: 'Processing Fee', amount: 500, category: 'lender_fee' },
    }
  );
  assert.equal(pairs.length, 1);
  assert.equal(unmatchedCd.length, 1);
});

test('unrelated charges do not get force-matched', () => {
  const { pairs, unmatchedCd } = matchCharges(
    { 'appraisal:appraisal_fee': { label: 'Appraisal Fee', amount: 650, category: 'appraisal' } },
    { 'recording_fee:recording_fees': { label: 'Recording Fees', amount: 155, category: 'recording_fee' } }
  );
  assert.equal(pairs.length, 0);
  assert.equal(unmatchedCd.length, 1);
});

// nameSimilarity is shared by charge matching AND duplicate detection, so a
// meaningless token inflating it is a defect in both.
test('a possessive apostrophe does not manufacture a shared token', () => {
  // NOISE strips punctuation, so "Lender's" tokenises to [lender, s]. Counting
  // that bare "s" as evidence took two distinct title products from 0.667 to
  // 0.75 — over the matching threshold — on the strength of the one token that
  // carries no meaning, while the tokens that distinguish them did not change.
  const lenders = "Title - Lender's Title Insurance";
  const owners = "Title - Owner's Title Insurance";
  assert.ok(nameSimilarity(lenders, owners) < 0.75,
    `expected under 0.75, got ${nameSimilarity(lenders, owners)}`);
  assert.equal(Number(nameSimilarity(lenders, owners).toFixed(3)), 0.667);

  // and the genuine rename still scores perfectly
  assert.equal(nameSimilarity('Title - Settlement Agent Fee', 'Settlement Agent Fee'), 1);
});

// A fee that was miscategorised AND went up used to escape matching entirely.
//
// The amount+name pass rescues a miscategorised line only when its amount is
// unchanged — which is exactly the line that does not matter. On a real
// package "Title - Settlement Agent Fee" was read as settlement_service on the
// Loan Estimate and title_insurance_lenders on the Closing Disclosure, and it
// rose $600 -> $650. Every pass missed it, the charge was reported as absent
// from the baseline, and the increase was never measured — on the one document
// the customer supplied specifically so that increases could be measured.
test('a fee miscategorised across the two documents still matches when it changed', () => {
  const { pairs, unmatchedCd } = matchCharges(
    { 'settlement_service:title_settlement_agent_fee':
      { label: 'Title - Settlement Agent Fee', amount: 600, category: 'settlement_service' } },
    { 'title_insurance_lenders:title_settlement_agent_fee':
      { label: 'Title - Settlement Agent Fee', amount: 650, category: 'title_insurance_lenders' } }
  );
  assert.equal(unmatchedCd.length, 0);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].matchedBy, 'family+name');
  assert.equal(pairs[0].le.amount, 600);
  assert.equal(pairs[0].cd.amount, 650);
});

test('a lender fee renamed between the documents matches within its family', () => {
  const { pairs } = matchCharges(
    { 'origination:underwriting_fee': { label: 'Underwriting Fee', amount: 795, category: 'origination' } },
    { 'lender_fee:underwriting_fee': { label: 'Underwriting Fee', amount: 1095, category: 'lender_fee' } }
  );
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].matchedBy, 'family+name');
});

// The guard rails. Each of these would be a wrong number in a customer's mouth.
test("lender's and owner's title insurance are never paired", () => {
  // Both sit in the same family and share two of three tokens (0.667), which is
  // why the threshold is 0.75 and not lower. They are distinct products and a
  // buyer is routinely charged for both.
  const { pairs, unmatchedCd } = matchCharges(
    { 'title_insurance_lenders:lenders':
      { label: "Title - Lender's Title Insurance", amount: 1000, category: 'title_insurance_lenders' } },
    { 'title_insurance_owners:owners':
      { label: "Title - Owner's Title Insurance", amount: 1400, category: 'title_insurance_owners' } }
  );
  assert.equal(pairs.length, 0);
  assert.equal(unmatchedCd.length, 1);
});

test('a prepaid is never paired with an escrow deposit of the same name', () => {
  // "Property Taxes" is printed identically in Section F (a prepaid) and
  // Section G (an escrow deposit) — a 1.0 name match. They are in different
  // families precisely so that a perfect name match cannot join them.
  const { pairs, unmatchedCd } = matchCharges(
    { 'property_tax:property_taxes': { label: 'Property Taxes', amount: 2100, category: 'property_tax' } },
    { 'escrow_deposit:property_taxes': { label: 'Property Taxes', amount: 700, category: 'escrow_deposit' } }
  );
  assert.equal(pairs.length, 0);
  assert.equal(unmatchedCd.length, 1);
});

test('a settlement fee is never paired with a title product of a different name', () => {
  const { pairs } = matchCharges(
    { 'settlement_service:cpl': { label: 'Title - Closing Protection Letter', amount: 50, category: 'settlement_service' } },
    { 'title_insurance_lenders:agent': { label: 'Title - Settlement Agent Fee', amount: 650, category: 'title_insurance_lenders' } }
  );
  assert.equal(pairs.length, 0);
});

test('the 10% bucket only aggregates matched charges', () => {
  // An unmatched charge added to the total with a zero baseline would inflate the
  // cumulative test and produce a phantom cure.
  const base = le('LE1', '2026-01-05', null, null, {
    'recording_fee:recording_fees': { label: 'Recording Fees', amount: 400, category: 'recording_fee' },
  });
  const out = analyzeTolerances(base, {
    'recording_fee:recording_fees': { label: 'Recording Fees', amount: 420, category: 'recording_fee' },
    'recording_fee:e_recording_fee': { label: 'E-Recording Fee', amount: 900, category: 'recording_fee' },
  }, true);
  assert.equal(out.find((f) => f.checkId === 'TRID_TEN_PERCENT').severity, 'within_norms');
  assert.equal(out.filter((f) => f.checkId === 'TRID_UNMATCHED_CHARGE').length, 1);
});

test('name similarity scores the case that broke it', () => {
  assert.ok(nameSimilarity('Settlement Agent Fee', 'Title - Settlement Fee') >= 0.5);
  assert.ok(nameSimilarity('Appraisal Fee', 'Recording Fees') < 0.34);
});

// --- tolerance buckets from the printed section ------------------------------
// The bucket used to be decided by a category the model inferred. The section
// letter is printed on the form and prescribed by regulation, so it is both more
// reliable and citable.

test('Section A and B are zero tolerance whatever the label says', () => {
  assert.equal(assignBucket({ section: 'A', label: 'Points', category: 'other' }, true)[0], Bucket.ZERO);
  assert.equal(assignBucket({ section: 'B', label: 'Appraisal Fee', category: 'other' }, true)[0], Bucket.ZERO);
  assert.match(assignBucket({ section: 'B', label: 'Appraisal Fee' }, true)[1], /Did Not Shop For/);
});

test('Section C has the 10% limit, unless the provider is outside a list the lender gave', () => {
  assert.equal(assignBucket({ section: 'C', label: 'Title - Settlement Fee' }, true)[0], Bucket.TEN_PCT);
  assert.equal(assignBucket({ section: 'C', label: 'Title - Settlement Fee' }, false)[0], Bucket.TEN_PCT);
  assert.equal(
    assignBucket({ section: 'C', label: 'Title - Settlement Fee', providerOnLenderList: false }, true)[0],
    Bucket.NO_TOL
  );
});

test('Section E splits taxes from recording fees', () => {
  // Both sit in the same section but fall in different buckets.
  assert.equal(assignBucket({ section: 'E', label: 'City/County Tax/Stamps' }, true)[0], Bucket.ZERO);
  assert.equal(assignBucket({ section: 'E', label: 'Transfer Taxes' }, true)[0], Bucket.ZERO);
  assert.equal(assignBucket({ section: 'E', label: 'Recording Fees' }, true)[0], Bucket.TEN_PCT);
});

test('Sections F, G and H carry no tolerance', () => {
  assert.equal(assignBucket({ section: 'F', label: 'Prepaid Interest' }, true)[0], Bucket.NO_TOL);
  assert.equal(assignBucket({ section: 'G', label: 'Property Taxes' }, true)[0], Bucket.NO_TOL);
  assert.equal(assignBucket({ section: 'H', label: "Owner's Title Insurance (optional)" }, true)[0], Bucket.NO_TOL);
});

test('the printed section overrides a miscategorised charge', () => {
  // The model calling a Section B appraisal "prepaid_interest" would previously
  // have moved it into the no-tolerance bucket and hidden a real violation.
  const [bucket] = assignBucket(
    { section: 'B', label: 'Appraisal Fee', category: 'prepaid_interest' }, true
  );
  assert.equal(bucket, Bucket.ZERO);
});

test('the category still decides when no section was printed', () => {
  // ALTA settlement statements have no lettered sections.
  assert.equal(assignBucket({ section: 'none', category: 'lender_fee' }, true)[0], Bucket.ZERO);
  assert.equal(assignBucket({ category: 'prepaid_interest' }, true)[0], Bucket.NO_TOL);
  assert.equal(assignBucket({ category: 'recording_fee' }, true)[0], Bucket.TEN_PCT);
});
