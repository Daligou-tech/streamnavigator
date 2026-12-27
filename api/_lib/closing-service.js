// The document-only audit service.
//
// One entry point. It takes the documents the customer uploaded and returns
// everything the page needs: findings, what was checked, what could not be, the
// tier, and the price. Nothing in here consults a rate table, a benchmark
// corpus, a market average or any external data source. Every finding is
// arithmetic or a rule applied to the customer's own documents.
//
// Why this file exists rather than calling runClosingAudit directly:
//
//   1. A benchmark-free product needs a different headline. "10 of 14 fees, no
//      rate data" measures a corpus we no longer claim to have. The honest
//      denominator for this product is CHECKS, not fees: "19 of 24 checks ran,
//      5 need your Loan Estimate." That number can reach 24. The fee-coverage
//      number never could.
//
//   2. Price has to follow the analysis that actually ran. The catalog below
//      records, per check, which document it needs, so the upgrade price is
//      computed from checks that produced a result -- not from files that
//      arrived. An unreadable Loan Estimate does not become $59.
//
//   3. There is no benchmarking, of any kind. This service compares charges
//      against the customer's own documents and against federal rules, and
//      against nothing else. Removed in full on 2026-09-13.

'use strict';

const audit = require('./closing-audit');
const { runClosingAudit, buildScorecard } = require('./closing-extract');
const loanMath = require('./closing-math');
const { buildEmails } = require('./closing-emails');

// There is no benchmarking here, and no supplier to inject one through.
//
// Removed in full on 2026-09-13. What stood here was a getBenchmark function
// the engine called for every charge it could compare, wired to a supplier
// that returned null for market rates and, briefly, to a statutory corpus for
// transfer taxes. Both are gone, along with the suppression list that existed
// to keep their output away from the customer.
//
// The argument for statutory rates was that a transfer tax is published law
// rather than a market opinion, and on a 75,000 purchase it is the largest
// figure on the settlement statement with a provably correct value. The
// argument against it is the one that decided it: a rate corpus has to be
// maintained, every jurisdiction moves at its own pace, and a rate that goes
// quietly stale produces a confident accusation with a dollar figure attached
// — aimed at the settlement agent the customer still has to close with.
//
// This product compares the customer's documents against each other and
// against federal rules. That is the whole promise, and closing.html makes it
// in those words.

// ---------------------------------------------------------------------------
// the catalog
// ---------------------------------------------------------------------------

// Every check the service can run, and what it needs to run. This is the
// denominator on the scorecard and the basis for the price, so it is the one
// list that must stay in step with the engine. `test/closing-service.test.js`
// asserts that every checkId the engine can emit appears here.

const Needs = {
  CD: 'closing_disclosure',
  LE: 'loan_estimate',
  CONTRACT: 'purchase_contract',
  ANSWERS: 'your_answers',
  OTHER_DOC: 'another_document',
};

const CATALOG = [
  // --- arithmetic on the CD itself -----------------------------------------
  { id: 'ARITH_CASH_TO_CLOSE', needs: Needs.CD, group: 'arithmetic',
    label: 'Cash to Close reconciles with the closing cost total' },
  { id: 'LOAN_MATH_PI', needs: Needs.CD, group: 'arithmetic',
    label: 'Monthly payment amortizes the stated loan terms' },
  { id: 'LOAN_MATH_APR_FLOOR', needs: Needs.CD, group: 'arithmetic',
    label: 'APR is not below the note rate' },
  { id: 'LOAN_MATH_APR', needs: Needs.CD, group: 'arithmetic',
    label: 'APR agrees with the amount financed and payment' },
  { id: 'LOAN_MATH_FINANCE_CHARGE', needs: Needs.CD, group: 'arithmetic',
    label: 'Finance charge covers the interest the payments produce' },
  { id: 'LOAN_MATH_TOTAL_OF_PAYMENTS', needs: Needs.CD, group: 'arithmetic',
    label: 'Total of Payments covers the payment schedule' },
  { id: 'LOAN_MATH_AMOUNT_FINANCED', needs: Needs.CD, group: 'arithmetic',
    label: 'Amount financed does not exceed the loan amount' },
  { id: 'LOAN_MATH_TIP', needs: Needs.CD, group: 'arithmetic',
    label: 'Total Interest Percentage matches the schedule' },
  { id: 'LOAN_MATH_POINTS', needs: Needs.CD, group: 'arithmetic',
    label: 'Discount points match the percentage printed beside them' },
  { id: 'LOAN_MATH_ESCROW_MONTHLY', needs: Needs.CD, group: 'arithmetic',
    label: 'Monthly escrow matches the disclosed annual costs' },
  { id: 'PREPAID_INTEREST', needs: Needs.CD, group: 'arithmetic',
    label: 'Prepaid interest matches the per-diem and closing date' },
  { id: 'PRORATION', needs: Needs.CD, group: 'arithmetic',
    label: 'Tax and assessment prorations are correctly apportioned' },

  // --- structure and charges ------------------------------------------------
  { id: 'DUPLICATE_CANDIDATE', needs: Needs.CD, group: 'charges',
    label: 'No charge appears twice under different names' },
  { id: 'LENDER_FEE_STACKING', needs: Needs.CD, group: 'charges',
    label: 'Lender fees are not stacked into overlapping charges' },
  { id: 'ESCROW_CUSHION', needs: Needs.OTHER_DOC, group: 'charges',
    label: 'Escrow cushion is within the RESPA limit' },

  // --- document integrity ---------------------------------------------------
  { id: 'EXTRACTION_CONFIDENCE', needs: Needs.CD, group: 'document',
    label: 'Every figure used was read clearly' },
  { id: 'DOCUMENT_PROBLEM', needs: Needs.CD, group: 'document',
    label: 'The document is complete and legible' },
  { id: 'DOCUMENT_SCOPE', needs: Needs.CD, group: 'document',
    label: 'The document is the one the checks assume' },

  // --- needs your answers ---------------------------------------------------
  { id: 'PROPERTY_TYPE_HOA_MISMATCH', needs: Needs.ANSWERS, group: 'charges',
    label: 'HOA charges match the property type' },
  { id: 'PROPERTY_TYPE_NO_HOA', needs: Needs.ANSWERS, group: 'charges',
    label: 'No HOA charges on a property without an association' },

  // --- needs the Loan Estimate ---------------------------------------------
  { id: 'TRID_TRANSACTION_MISMATCH', needs: Needs.LE, group: 'tolerance',
    label: 'The Loan Estimate describes this same transaction' },
  { id: 'TRID_ZERO_TOLERANCE', needs: Needs.LE, group: 'tolerance',
    label: 'No zero-tolerance charge increased' },
  { id: 'TRID_TEN_PERCENT', needs: Needs.LE, group: 'tolerance',
    label: 'The 10% basket did not exceed its limit' },
  { id: 'TRID_BASELINE_TIMING', needs: Needs.LE, group: 'tolerance',
    label: 'The correct Loan Estimate was used as the baseline' },
  { id: 'TRID_BASELINE_CIRCUMSTANCE', needs: Needs.LE, group: 'tolerance',
    label: 'Any revised Loan Estimate had a valid changed circumstance' },
  { id: 'RATE_VS_ESTIMATE', needs: Needs.LE, group: 'tolerance',
    label: 'The interest rate matches your Loan Estimate' },
  { id: 'TRID_UNMATCHED_CHARGE', needs: Needs.LE, group: 'tolerance',
    label: 'Every charge on the CD traces back to the Loan Estimate' },

  // --- needs the purchase contract -----------------------------------------
  { id: 'CONTRACT_RECON', needs: Needs.CONTRACT, group: 'contract',
    label: 'The CD shows the seller credits your contract promises' },
];

const CATALOG_BY_ID = new Map(CATALOG.map((c) => [c.id, c]));

const GROUP_LABELS = {
  arithmetic: 'Arithmetic on your Closing Disclosure',
  charges: 'Charges and escrow',
  document: 'Document integrity',
  tolerance: 'Were the increases permitted?',
  contract: 'Does it match your contract?',
};

// ---------------------------------------------------------------------------
// pricing
// ---------------------------------------------------------------------------

// Flat $59. Two-tier pricing was retired: the old structure charged $30 more
// for supplying better documents, which gave price-sensitive customers a reason
// to withhold exactly the documents that find recoverable money. `basic` and
// `full` survive as coverage labels — which analysis ran — so both must carry
// the same number. The page prints $59 and the pay button always uses the full
// Stripe link; anything here that disagrees is a mispriced payload waiting to
// be rendered.
const FLAT_PRICE = 59;
const PRICES = { basic: FLAT_PRICE, full: FLAT_PRICE };

// ---------------------------------------------------------------------------
// service
// ---------------------------------------------------------------------------

const isEmptyObject = (o) => !o || (typeof o === 'object' && Object.keys(o).length === 0);

/**
 * @param {object}   input
 * @param {object}   input.extraction     the Closing Disclosure extraction
 * @param {object[]} [input.loanEstimates]
 * @param {object}   [input.contractTerms]
 * @param {object}   [input.answers]
 * @param {string[]} [input.unusableDocuments] e.g. ['loan_estimate'] when a file
 *        arrived but could not be read. Present so the price explanation can say
 *        WHY it dropped, rather than silently charging less.
 */
function runDocumentAudit(input = {}) {
  const {
    extraction,
    loanEstimates = null,
    contractTerms = null,
    answers = {},
    unusableDocuments = [],
    // A document that was supplied, read cleanly, and simply contains nothing
    // for these checks to work on -- a purchase contract with no seller credits
    // is the ordinary case. Distinct from unusable: there is nothing to fix and
    // nothing to re-upload, so the checks are out of scope rather than blocked.
    emptyDocuments = [],
  } = input;

  if (!extraction) throw new Error('runDocumentAudit requires an extraction');

  // --- run the engine -------------------------------------------------------
  const engine = runClosingAudit(extraction, {
    answers, loanEstimates, contractTerms,
  });

  // No filtering. The engine no longer emits a benchmark finding of any kind,
  // so there is nothing to strip before the customer sees it.
  const engineFindings = (engine.findings || engine || []);
  const engineSkipped = engine.skipped || [];

  // --- document-intrinsic loan math ----------------------------------------
  const lc = extraction.loan_calculations || {};
  const esc = extraction.escrow || {};
  const v = (x) => (x && typeof x.value === 'number' ? x.value : (typeof x === 'number' ? x : null));

  const math = loanMath.runLoanMath({
    loanAmount: extraction.loan_amount,
    annualRatePct: extraction.interest_rate_pct,
    termMonths: extraction.loan_term_years ? extraction.loan_term_years * 12 : null,
    statedPI: v(extraction.monthly_principal_interest),
    amountFinanced: v(lc.amount_financed),
    financeCharge: v(lc.finance_charge),
    totalOfPayments: v(lc.total_of_payments),
    statedApr: lc.annual_percentage_rate_pct,
    statedTipPct: lc.total_interest_percentage_pct,
    prepaidInterest: extraction.prepaid_interest && extraction.prepaid_interest.amount,
    monthlyEscrow: v(esc.monthly_escrow_payment),
    escrowedPropertyCostsYear1: v(esc.escrowed_property_costs_year1),
    pointsLines: (extraction.points_lines || []).map((p) => ({
      pointsPct: p.points_pct, chargedAmount: p.charged_amount,
    })),
    terms: extraction.loan_terms_features || {},
  });

  const st = extraction.section_totals || {};
  // Section totals against comparable loans is retired along with the rest of
  // benchmarking. It was the only finding in the product resting on other
  // people's transactions rather than on arithmetic, a legal limit, or a
  // comparison between two documents the customer holds. Left in place with a
  // null supplier it would have contributed nothing but a permanent line in
  // "checks we could not run" -- a gap the customer could never close, on every
  // report forever.
  const findings = [...engineFindings, ...math.findings];
  const skipped = [...engineSkipped, ...math.skipped];

  // The coverage panel answered "which of your fees can we price?". With
  // nothing priced anywhere, the honest answer is none, and a panel that says
  // "Not priced: everything" on every report is worse than no panel. The
  // scorecard's check count already tells the customer what ran.

  // --- what documents do we actually have, usably? -------------------------
  const have = {
    [Needs.CD]: true,
    [Needs.LE]: Array.isArray(loanEstimates) && loanEstimates.length > 0,
    [Needs.CONTRACT]: !isEmptyObject(contractTerms),
    [Needs.ANSWERS]: !isEmptyObject(answers),
    [Needs.OTHER_DOC]: false,
  };

  // --- coverage: which catalog checks produced a result ---------------------
  const emitted = new Set(findings.map((f) => f.checkId));

  // A refinance has no purchase contract, so a check that needs one is not
  // waiting on a document the customer forgot — it does not apply to this
  // transaction at all. Reporting it as blocked asks a refinancing customer for
  // a sales contract that does not exist, and inflates the denominator with a
  // check that can never run.
  const isRefinance = String(answers.transaction_type || '').toLowerCase() === 'refinance';

  // Which uploaded file backs each requirement, so a check can tell the
  // difference between "you never sent this" and "you sent it and it did not
  // work". Advertising "Upload your purchase contract" to somebody who just
  // uploaded their purchase contract reads as though the product did not
  // notice.
  const DOC_FOR_NEED = {
    [Needs.LE]: 'loan_estimate',
    [Needs.CONTRACT]: 'purchase_contract',
  };

  const coverage = CATALOG.map((c) => {
    if (emptyDocuments.includes(DOC_FOR_NEED[c.needs])) {
      return {
        ...c,
        status: 'not_applicable',
        notApplicableReason: c.needs === Needs.CONTRACT
          ? 'Your contract states no seller credits or concessions, so there is nothing to reconcile.'
          : 'The document was read and contains nothing these checks apply to.',
        outOfScope: true,
      };
    }
    if (isRefinance && c.needs === Needs.CONTRACT) {
      return {
        ...c,
        status: 'not_applicable',
        notApplicableReason: 'There is no purchase contract on a refinance.',
        outOfScope: true,
      };
    }
    if (!have[c.needs]) {
      return {
        ...c,
        status: 'needs_document',
        blockedBy: c.needs,
        // Already supplied, just not usable. Still blocked, but the customer
        // needs to REPLACE it, not upload it, and the panel above already told
        // them why.
        alreadySupplied: unusableDocuments.includes(DOC_FOR_NEED[c.needs]),
      };
    }
    if (emitted.has(c.id)) return { ...c, status: 'ran' };
    // The document is here but the check produced nothing. Either it had no
    // subject on this loan (no points charged, no prorations) or an input was
    // unreadable. skipped[] carries the reason when there is one.
    return { ...c, status: 'not_applicable' };
  });

  const ran = coverage.filter((c) => c.status === 'ran');
  // A check that executed and found nothing wrong is a passing check, not an
  // absent one. `ran` above is emitted-based and drives pricing, so it stays as
  // it is; but it must never be the number shown to a customer. On a clean
  // document it is zero, which would tell the person whose closing is in good
  // order that we did nothing for them. `attempted` is the honest denominator:
  // every check whose inputs were present, whatever the outcome.
  const attempted = coverage.filter((c) => c.status === 'ran' || c.status === 'not_applicable'
    ? have[c.needs] && !c.outOfScope
    : false);
  // Checks that cannot apply to this transaction are removed from the
  // denominator rather than counted against it.
  const inScopeTotal = CATALOG.length - coverage.filter((c) => c.outOfScope).length;
  const blocked = coverage.filter((c) => c.status === 'needs_document');
  const notApplicable = coverage.filter((c) => c.status === 'not_applicable');

  // --- tier and price: follows analysis that RAN ---------------------------
  const upgradeRan = ran.filter((c) => c.needs === Needs.LE || c.needs === Needs.CONTRACT);
  const isFull = upgradeRan.length > 0;

  const downgradeReasons = [];
  for (const d of unusableDocuments) {
    downgradeReasons.push(
      d === 'loan_estimate'
        ? 'A Loan Estimate was uploaded but could not be read, so tolerance testing did not run.'
        : d === 'purchase_contract'
          ? 'A purchase contract was uploaded but could not be read, so contract reconciliation did not run.'
          : `An uploaded ${d} could not be used.`);
  }
  if (!isFull && have[Needs.LE] && !unusableDocuments.includes('loan_estimate')) {
    downgradeReasons.push(
      'The Loan Estimate was readable but did not describe this same loan, so tolerance '
      + 'testing could not run against it.');
  }

  const price = isFull ? PRICES.full : PRICES.basic;

  // --- scorecard ------------------------------------------------------------
  const base = buildScorecard(extraction, findings, skipped);

  // Strip the benchmark vocabulary. These fields describe a corpus this service
  // does not use, and leaving them at zero reads as a failure rather than an
  // absence.

  const scorecard = {
    ...base,
    checks_run: ran.length,
    checks_total: CATALOG.length,
    checks_blocked: blocked.length,
    checks_not_applicable: notApplicable.length,
    // The honest headline for a document-only product: a denominator that can
    // actually be reached, and the exact documents that would reach it.
    // Two numbers, deliberately separate: how much of the audit we could run,
    // and how much it found. Collapsing them is what made a good result look
    // like a failure.
    checks_attempted: attempted.length,
    checks_in_scope: inScopeTotal,
    // The checks that RAN AND PASSED, with the figure behind each.
    //
    // Across every real Closing Disclosure in the repository this audit flags
    // nothing — not because the engine is silent, but because closing documents
    // are mostly correct. So the modal customer meets a free scorecard that
    // says "no issues found", and has been given a reason not to pay.
    //
    // What they actually bought is verification, and until now the free step
    // showed none of it. These are the same within-norms findings the paid
    // report prints in its "what was independently verified" section, exposed
    // here so the scorecard can show two or three by name with the arithmetic
    // attached. A customer who can see that the APR was recomputed against the
    // amount financed, and that it holds, is being shown the work rather than
    // an empty state.
    verified: findings
      .filter((f) => f.severity === audit.Severity.WITHIN_NORMS && f.basis)
      .map((f) => ({ title: f.title, basis: f.basis })),
    // The denominator the customer can actually reach with the documents they
    // have given us. "20 of 27" read as a 74% job on a Closing Disclosure that
    // was audited completely -- the 7 counted checks needed documents nobody
    // had asked for. Completeness and upsell are two different statements and
    // were being collapsed into one fraction.
    checks_reachable: attempted.length + coverage.filter((c) =>
      c.status === 'needs_document' && have[c.needs] && !c.outOfScope).length,
    // Blocked checks grouped by the single document that would unlock them, so
    // the page can say "7 more if you add your Loan Estimate" rather than
    // leaving the customer to work out which upload buys what.
    checks_blocked_by: (function () {
      const labels = {
        [Needs.LE]: 'your Loan Estimate',
        [Needs.CONTRACT]: 'your purchase contract',
        [Needs.ANSWERS]: 'answer two quick questions',
        [Needs.OTHER_DOC]: 'another document',
      };
      const counts = new Map();
      for (const c of blocked) {
        const key = labels[c.blockedBy] || c.blockedBy;
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      return [...counts.entries()]
        .map(([document, count]) => ({ document, count }))
        .sort((a, b) => b.count - a.count);
    }()),
    findings_count: ran.length,
    coverage_headline: blocked.length === 0
      ? `All ${inScopeTotal} checks that apply to your closing ran.`
      : `${attempted.length} of ${inScopeTotal} checks ran. `
        + `${blocked.length} need ${describeBlockers(blocked)}.`,
    // Only offer documents the customer has not already sent. A document that
    // was sent and could not be used is handled by the replace prompt, not by
    // an upsell telling them to do the thing they just did.
    unlocks: buildUnlocks(blocked.filter((c) => !c.alreadySupplied)),
    // Removed: a four-line justification in small grey type, sitting directly
    // beneath a panel that had already made the same point in bullets. It was
    // read by nobody and pushed the unlock actions below the fold.
    evidence_basis: null,
  };

  // Ranked once, then reused. The emails must list findings in the same order
  // the report shows them, or a customer reading both sees two different
  // priorities for the same document.
  // audit.rank does not exist — the export is rankFindings — so this guard was
  // always false and the sort it promises never ran. The comment above says the
  // scorecard and the report must not show two different priorities for the
  // same document; until now only the report was ordered.
  const rankedFindings = audit.rankFindings(findings);

  // Drafts for the customer to send. Routing is not decided here: every finding
  // already carries askLender / askSettlement, set by the check that produced
  // it. Either draft is null when nothing was routed to that party, and a clean
  // document correctly produces no emails at all.
  // Only fields the extractor actually captures. There is no loan number, no
  // settlement agent name and no contact names in the schema, so those are left
  // out rather than passed as undefined — buildEmails drops what it is not
  // given and never prints a placeholder at the customer.
  const emails = buildEmails(rankedFindings, {
    propertyAddress: extraction.property_address,
    closingDate: extraction.closing_date,
    borrowerName: Array.isArray(extraction.borrower_names)
      ? extraction.borrower_names.filter(Boolean).join(' and ')
      : null,
    lenderName: extraction.lender_name,
  });

  return {
    findings: rankedFindings,
    emails,
    skipped,
    // Passed through so the paid report can print the lender's 60-day cure
    // deadline. Only runClosingAudit returned it, which was one of the reasons
    // the report was calling that directly instead of coming through here.
    cureNote: engine.cureNote || null,
    coverage,
    coverage_by_group: groupCoverage(coverage),
    scorecard,
    tier: {
      id: isFull ? 'full' : 'basic',
      price,
      has_loan_estimate: have[Needs.LE],
      has_purchase_contract: have[Needs.CONTRACT],
      upgrade_checks_ran: upgradeRan.map((c) => c.id),
      price_explanation: isFull
        ? `${upgradeRan.length} additional checks ran against your extra documents.`
        : 'Priced at the Closing Disclosure rate because no check requiring another '
          + 'document produced a result.',
      downgrade_reasons: downgradeReasons,
    },
  };
}

function describeBlockers(blocked) {
  const labels = {
    [Needs.LE]: 'your Loan Estimate',
    [Needs.CONTRACT]: 'your purchase contract',
    [Needs.ANSWERS]: 'two quick answers from you',
    [Needs.OTHER_DOC]: 'another document',
  };
  const uniq = [...new Set(blocked.map((c) => c.blockedBy))].map((k) => labels[k] || k);
  if (uniq.length === 1) return uniq[0];
  return `${uniq.slice(0, -1).join(', ')} and ${uniq[uniq.length - 1]}`;
}

// Every blocked check is an upsell with a specific, actionable ask. Your note
// flagged dead-end upsells -- "needs the initial escrow account statement" with
// nowhere to upload one. Each entry here names a document the page can accept.
function buildUnlocks(blocked) {
  const byNeed = new Map();
  for (const c of blocked) {
    if (!byNeed.has(c.blockedBy)) byNeed.set(c.blockedBy, []);
    byNeed.get(c.blockedBy).push(c.label);
  }
  const copy = {
    [Needs.LE]: {
      title: 'Upload your Loan Estimate',
      why: 'It is the only way to test whether a fee was allowed to increase. Your lender '
        + 'sent it within three business days of your application.',
      accepts: 'loan_estimate',
    },
    [Needs.CONTRACT]: {
      title: 'Upload your purchase contract',
      why: 'It is the only record of the price, credits and dates you actually agreed to.',
      accepts: 'purchase_contract',
    },
    [Needs.ANSWERS]: {
      // The count is wrong the moment a question is added or made conditional,
      // and it was: the provider-list question is now only asked when a Loan
      // Estimate is present, so "two questions" overstated it on a CD-only
      // audit. Say what it is for instead of how many there are.
      title: 'Answer the property type question',
      why: 'It cannot be read off the Closing Disclosure.',
      accepts: 'answers',
    },
  };
  return [...byNeed.entries()]
    .filter(([need]) => copy[need])
    .map(([need, checks]) => ({ ...copy[need], unlocks_count: checks.length, unlocks: checks }));
}

function groupCoverage(coverage) {
  const out = {};
  for (const c of coverage) {
    if (!out[c.group]) out[c.group] = { label: GROUP_LABELS[c.group] || c.group, checks: [] };
    out[c.group].checks.push({ id: c.id, label: c.label, status: c.status });
  }
  return out;
}

// ---------------------------------------------------------------------------
// the list of checks printed in the paid report
// ---------------------------------------------------------------------------

// What the engine calls a check when it reports that it could not run it.
const SKIPPED_AS = {
  ARITH_CASH_TO_CLOSE: /^Cash to Close/,
  LOAN_MATH_PI: /^monthly principal and interest/,
  LOAN_MATH_APR_FLOOR: /^APR floor/,
  LOAN_MATH_APR: /^APR recomputation/,
  LOAN_MATH_FINANCE_CHARGE: /^finance charge/,
  LOAN_MATH_TOTAL_OF_PAYMENTS: /^total of payments/,
  LOAN_MATH_AMOUNT_FINANCED: /^amount financed/,
  LOAN_MATH_TIP: /^total interest percentage/,
  LOAN_MATH_POINTS: /^discount points/,
  LOAN_MATH_ESCROW_MONTHLY: /^escrow monthly collection/,
  PREPAID_INTEREST: /^prepaid interest/,
  PRORATION: /proration$/,
};

// These report only a problem, so silence is a pass.
const SILENT_WHEN_FINE = new Set([
  'DUPLICATE_CANDIDATE', 'LENDER_FEE_STACKING', 'EXTRACTION_CONFIDENCE', 'DOCUMENT_PROBLEM', 'DOCUMENT_SCOPE',
  'TRID_TRANSACTION_MISMATCH', 'TRID_ZERO_TOLERANCE', 'TRID_BASELINE_TIMING', 'TRID_BASELINE_CIRCUMSTANCE',
  'TRID_UNMATCHED_CHARGE',
]);

const BLOCKED_BY = {
  [Needs.LE]: 'it needs your Loan Estimate',
  [Needs.CONTRACT]: 'it needs your purchase contract',
  [Needs.ANSWERS]: 'it needs the property type',
  [Needs.OTHER_DOC]: 'it needs your initial escrow account statement, which the lender can give you',
};

/**
 * Every check by name with its result, for the report. Built here and not by
 * the writer, because a list the customer was promised must be complete.
 *
 * @param {object}   audited  what runDocumentAudit returned
 * @param {object}   given    { loanEstimates, answers }
 * @param {string[]} settled  titles of findings the documents themselves answer
 */
function listChecks(audited, { loanEstimates, answers }, settled = []) {
  const { findings, skipped, coverage } = audited;
  const singleFamily = (answers || {}).property_type === 'single_family';
  // Every Loan Estimate was for another loan, so nothing was compared.
  const notCompared = skipped.some((s) => /^TRID tolerance testing/.test(s));

  const result = (c) => {
    const own = findings.filter((f) => f.checkId === c.id);
    const problems = own.filter((f) => ![audit.Severity.WITHIN_NORMS, audit.Severity.INFORMATIONAL].includes(f.severity));
    const open = problems.filter((f) => !settled.includes(f.title));
    if (open.length) {
      return open.every((f) => f.severity === audit.Severity.REQUIRES_DOCUMENTATION)
        ? ['question', ''] : ['problem', ''];
    }
    if (problems.length) return ['passed', 'your documents explain what looked odd'];
    if (c.id === 'ESCROW_CUSHION' && !own.some((f) => f.severity === audit.Severity.WITHIN_NORMS)) {
      return ['blocked', BLOCKED_BY[Needs.OTHER_DOC]];
    }
    if (own.length) return ['passed', ''];
    if (c.status === 'needs_document') return ['blocked', BLOCKED_BY[c.needs]];
    if (c.notApplicableReason) return ['none', c.notApplicableReason.replace(/\.$/, '').replace(/^[A-Z]/, (l) => l.toLowerCase())];
    if (c.id.startsWith('PROPERTY_TYPE')) {
      return (c.id === 'PROPERTY_TYPE_HOA_MISMATCH') === singleFamily
        ? ['passed', ''] : ['none', 'it is for another type of property'];
    }
    if (notCompared && c.needs === Needs.LE) return ['blocked', 'the Loan Estimate is for a different loan'];
    if (c.id.startsWith('TRID_BASELINE') && loanEstimates.length < 2) return ['none', 'you sent one Loan Estimate'];
    if (SILENT_WHEN_FINE.has(c.id)) return ['passed', ''];
    if (SKIPPED_AS[c.id] && skipped.some((s) => SKIPPED_AS[c.id].test(s))) {
      return ['blocked', (/\((.*)\)$/.exec(skipped.find((s) => SKIPPED_AS[c.id].test(s))) || [])[1] || 'a figure it needs was not readable'];
    }
    return ['none', 'there is nothing of this kind on your documents'];
  };

  const results = coverage.map((c) => [c.label, ...result(c)]);
  const lines = (status, title) => {
    const byReason = new Map();
    results.filter(([, s]) => s === status)
      .forEach(([label, , why]) => byReason.set(why, (byReason.get(why) || []).concat(label)));
    return [...byReason].map(([why, labels]) => `${title}${why ? `, because ${why}` : ''} (${labels.length}): ${labels.join('; ')}.`);
  };
  return {
    icon: '📋',
    title: `All ${results.length} checks, by name`,
    items: [
      ...lines('problem', 'Found a problem, explained above'),
      ...lines('question', 'Raised a question'),
      ...lines('passed', 'Passed'),
      ...lines('blocked', 'Could not be checked'),
      ...lines('none', 'Did not apply'),
    ],
  };
}

module.exports = {
  runDocumentAudit,
  listChecks,
  CATALOG,
  CATALOG_BY_ID,
  Needs,
  PRICES,
};
