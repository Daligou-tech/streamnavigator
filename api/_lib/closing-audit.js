// Deterministic Closing Disclosure audit checks.
//
// Why this file exists: before it, the entire Closing Navigator "audit" was a
// ~150-word prompt string that asked the model to judge fees "grounded in
// general knowledge of standard closing-cost tolerances". That is the model's
// priors sold to a customer as analysis. Everything here is arithmetic or a
// table lookup, and every finding carries the basis it was decided on.
//
// Rules this module enforces structurally, not by instruction:
//   * No check compares a charge against an external figure at all. There is no
//     benchmark corpus, market or statutory, and no code path that wants one.
//   * Hard rules (statutes, filed rate tables, government fee schedules,
//     internal arithmetic) are never presented as market norms, or vice versa.
//   * Nothing here reaches a legal conclusion. The strongest severity available
//     is POTENTIAL_TRID_VIOLATION.
//
// All money is handled as integer cents internally. Inputs and outputs are
// dollars as Numbers.

'use strict';

// ---------------------------------------------------------------------------
// money
// ---------------------------------------------------------------------------

const toCents = (d) => Math.round(Number(d) * 100);
const toDollars = (c) => Math.round(c) / 100;

// toDollars returns a NUMBER, which is right for the charged/expected/impact
// fields — callers compare and total them. It is wrong inside a sentence:
// interpolated into prose it renders "Contract provides 6000" and "a shortfall
// of 3000". Those strings are not internal. They are printed in the report and
// pasted verbatim into the letter the customer sends their lender, where bare
// integers read as a machine's output rather than a buyer's question.
//
// usd() is for prose only. Never use it where a number is expected.
const usd = (cents) => '$' + (Math.round(cents) / 100).toLocaleString('en-US', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});

// ---------------------------------------------------------------------------
// taxonomy
// ---------------------------------------------------------------------------

const Severity = {
  CONFIRMED_MATH_ERROR: 'confirmed_mathematical_error',
  POTENTIAL_TRID_VIOLATION: 'potential_trid_violation',
  POTENTIAL_OVERCHARGE: 'potential_overcharge',
  POTENTIAL_DUPLICATE: 'potential_duplicate',
  REQUIRES_DOCUMENTATION: 'requires_documentation',
  INFORMATIONAL: 'informational_only',
  WITHIN_NORMS: 'within_norms',
};

const EvidenceKind = {
  HARD_STATUTE: 'hard_rule:statute_or_regulation',
  HARD_RATE_TABLE: 'hard_rule:promulgated_or_filed_rate',
  HARD_FEE_SCHEDULE: 'hard_rule:government_fee_schedule',
  INTERNAL_ARITHMETIC: 'hard_rule:internal_arithmetic',
  CONTRACT: 'hard_rule:contract_provision',
  MARKET_RANGE: 'market_norm:published_range',
  COMPARABLES: 'market_norm:comparable_transactions',
  NONE: 'no_evidence_available',
};

const Actionability = {
  CHANGEABLE_BEFORE_CLOSING: 'still_changeable_before_closing',
  LIKELY_LOCKED: 'likely_locked_informational',
  POST_CLOSING_REMEDY: 'potential_post_closing_remedy',
  NEEDS_DOCS: 'requires_additional_documentation',
};

const SEVERITY_ORDER = {
  [Severity.CONFIRMED_MATH_ERROR]: 0,
  [Severity.POTENTIAL_TRID_VIOLATION]: 1,
  [Severity.POTENTIAL_OVERCHARGE]: 2,
  [Severity.POTENTIAL_DUPLICATE]: 3,
  [Severity.REQUIRES_DOCUMENTATION]: 5,
  [Severity.INFORMATIONAL]: 7,
  [Severity.WITHIN_NORMS]: 8,
};

function finding(f) {
  return Object.assign(
    {
      checkId: '',
      title: '',
      severity: Severity.INFORMATIONAL,
      evidence: EvidenceKind.NONE,
      actionability: Actionability.LIKELY_LOCKED,
      dollarImpact: null,
      charged: null,
      expected: null,
      variance: null,
      basis: '',
      whyItMatters: '',
      recommendedAction: '',
      askLender: false,
      askSettlement: false,
      // True when any input to this check was typed by the customer rather than
      // read from the document. We cannot verify what they typed, so a finding
      // built on it must never present itself as independently confirmed.
      basedOnCustomerInput: false,
      detail: {},
    },
    f
  );
}

// Ranks everything and drops nothing. The UI highlights the top 5; it must not
// be the thing that decides which findings exist.
// Applies the customer-input caveat to a finding: flags it, downgrades a
// "confirmed" mathematical error to something the customer must verify first,
// and says so in the basis. A confirmed error means the DOCUMENT is wrong. If
// the number came from the customer's own typing, that has not been established.
function markCustomerSourced(f) {
  if (!f) return f;
  f.basedOnCustomerInput = true;
  f.basis = (f.basis ? f.basis + ' ' : '') +
    'Based on a figure you entered manually, which we could not read from the document and cannot verify.';
  if (f.severity === Severity.CONFIRMED_MATH_ERROR) {
    f.severity = Severity.REQUIRES_DOCUMENTATION;
    f.title = f.title + ' (based on your entered figure)';
    f.recommendedAction =
      'Double-check the figure you entered against the document before raising this. ' +
      (f.recommendedAction || '');
  }
  return f;
}

function rankFindings(findings) {
  return [...findings].sort((a, b) => {
    const s = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (s !== 0) return s;
    return (b.dollarImpact || 0) - (a.dollarImpact || 0);
  });
}

// ---------------------------------------------------------------------------
// dates
// ---------------------------------------------------------------------------

// Parse 'YYYY-MM-DD' as UTC so nothing shifts with the server's timezone.
function parseDate(s) {
  if (s instanceof Date) return s;
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

const isoDate = (d) => parseDate(d).toISOString().slice(0, 10);

function isLeap(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
}

function daysToMonthEndInclusive(closing) {
  const c = parseDate(closing);
  return daysInMonth(c.getUTCFullYear(), c.getUTCMonth()) - c.getUTCDate() + 1;
}

const DAY_MS = 86400000;
const daysBetween = (a, b) => Math.round((parseDate(b) - parseDate(a)) / DAY_MS);
const addDays = (d, n) => new Date(parseDate(d).getTime() + n * DAY_MS);

// ---------------------------------------------------------------------------
// 1. prepaid / per-diem interest
// ---------------------------------------------------------------------------

function perDiem(loanAmount, annualRatePct, basis) {
  return (Number(loanAmount) * (Number(annualRatePct) / 100)) / basis;
}

function checkPrepaidInterest(opts) {
  const {
    loanAmount,
    annualRatePct,
    closingDate,
    chargedAmount,
    daysCharged = null,
    toleranceDollars = 1.0,
  } = opts;

  const charged = toCents(chargedAmount);
  const close = parseDate(closingDate);
  // What the closing date itself supports: disbursement day through month end.
  const supportedDays = daysToMonthEndInclusive(close);
  // A day count printed on the line is the LENDER'S CLAIM, not a fact. It is
  // used for the arithmetic below, and then tested against supportedDays --
  // see the excess-days branch. Trusting it outright was a real hole: every
  // Closing Disclosure prints its own day count ("$53.42 per day from 04/15
  // to 05/07"), so this check was only ever confirming that the lender's
  // software could multiply, which it always can. A 22-day charge on a loan
  // closing 15 April reconciled and was reported to the customer as correct.
  const statedDays = typeof daysCharged === 'number' ? daysCharged : null;
  const days = statedDays === null ? supportedDays : statedDays;
  const actualBasis = isLeap(close.getUTCFullYear()) ? 366 : 365;
  const tol = toCents(toleranceDollars);

  const candidates = new Map();
  for (const basis of [actualBasis, 365, 360]) {
    candidates.set(basis, Math.round(toCents(perDiem(loanAmount, annualRatePct, basis) * days)));
  }

  for (const [basis, expected] of candidates) {
    if (Math.abs(expected - charged) <= tol) {
      // The line multiplies out. That says the lender did the arithmetic it
      // set out to do -- it says nothing about whether the day count was the
      // right one. Test it against the closing date before calling this a pass.
      //
      // One day of grace, deliberately. Lenders differ on whether the
      // disbursement day and the first of the following month are counted, so
      // a one-day difference is convention, not an overcharge. Flagging it
      // would put a wrong number in a customer's mouth in front of the person
      // about to fund their house -- the same reason benchmarking was retired.
      if (statedDays !== null && statedDays > supportedDays + 1) {
        const pd = perDiem(loanAmount, annualRatePct, basis);
        const excessDays = statedDays - supportedDays;
        const supported = Math.round(toCents(pd * supportedDays));
        return finding({
          checkId: 'PREPAID_INTEREST',
          title: 'Prepaid interest is billed for more days than the closing date supports',
          severity: Severity.POTENTIAL_OVERCHARGE,
          evidence: EvidenceKind.INTERNAL_ARITHMETIC,
          actionability: Actionability.CHANGEABLE_BEFORE_CLOSING,
          dollarImpact: toDollars(charged - supported),
          charged: toDollars(charged),
          expected: toDollars(supported),
          variance: toDollars(charged - supported),
          basis:
            `Section F bills ${statedDays} days at ${toDollars(Math.round(toCents(pd)))}/day on a ` +
            `${basis}-day basis. Closing ${isoDate(close)} leaves ${supportedDays} days to month end, ` +
            `so ${excessDays} days are unexplained.`,
          whyItMatters:
            'Interest is normally collected only from disbursement to the end of the month, because '
            + 'your first payment covers the month after that. A longer period is not automatically '
            + 'wrong -- it is correct if your first payment was deferred by a month -- but it is '
            + 'billed to you either way, so it is worth one question.',
          recommendedAction:
            `Ask the lender which period Section F covers and what your first payment date is. If the `
            + `first payment is the month after next, ${statedDays} days is right. If it is not, the `
            + `charge should be about ${toDollars(supported)}.`,
          askLender: true,
          detail: { days: statedDays, supportedDays, excessDays, basis },
        });
      }
      return finding({
        checkId: 'PREPAID_INTEREST',
        title: 'Prepaid interest reconciles',
        severity: Severity.WITHIN_NORMS,
        evidence: EvidenceKind.INTERNAL_ARITHMETIC,
        actionability: Actionability.LIKELY_LOCKED,
        charged: toDollars(charged),
        expected: toDollars(expected),
        variance: toDollars(charged - expected),
        basis: `${days} days x per-diem on a ${basis}-day basis`,
        detail: { days, basis },
      });
    }
  }

  // When nothing reconciles, report against the canonical actual-day basis
  // rather than whichever convention lands nearest the charge — the nearest
  // convention can be an artifact of the error and would mislead the customer.
  const expected = candidates.get(actualBasis);
  const pd = perDiem(loanAmount, annualRatePct, actualBasis);
  const impliedDays = pd ? charged / 100 / pd : 0;
  const variance = charged - expected;

  return finding({
    checkId: 'PREPAID_INTEREST',
    title: 'Prepaid interest does not reconcile to the note rate and closing date',
    severity:
      Math.abs(variance) > tol ? Severity.CONFIRMED_MATH_ERROR : Severity.INFORMATIONAL,
    evidence: EvidenceKind.INTERNAL_ARITHMETIC,
    actionability: Actionability.CHANGEABLE_BEFORE_CLOSING,
    dollarImpact: toDollars(Math.abs(variance)),
    charged: toDollars(charged),
    expected: toDollars(expected),
    variance: toDollars(variance),
    basis:
      `${usd(toCents(loanAmount))} at ${annualRatePct}% = ${usd(toCents(pd))}/day on a ` +
      `${actualBasis}-day basis; ${days} days from ${isoDate(close)} to month end`,
    whyItMatters:
      'This is arithmetic on figures printed on the form: one day of interest, times the days from ' +
      'closing to the end of the month. No limit applies to how far it may move from the Loan ' +
      'Estimate, so the day count is what to question.',
    recommendedAction:
      `Ask the lender to show the day count. The charge implies about ${impliedDays.toFixed(1)} ` +
      `days, not ${days}.`,
    askLender: true,
    detail: {
      daysAssumed: days,
      impliedDays: Number(impliedDays.toFixed(2)),
      allConventions: Object.fromEntries([...candidates].map(([k, v]) => [k, toDollars(v)])),
    },
  });
}

// ---------------------------------------------------------------------------
// 2. escrow cushion — RESPA 12 CFR 1024.17(c)(1)(ii)
// ---------------------------------------------------------------------------

// IMPORTANT: cushionCharged must be the CUSHION, not the Section G total.
//
// Section G "Initial Escrow Payment at Closing" is the whole opening deposit —
// the months needed to fund upcoming disbursements PLUS any cushion, less the
// aggregate adjustment. The RESPA 1/6 cap applies only to the cushion.
//
// Passing Section G here was a shipped bug: a correct $1,536.72 initial deposit
// (11 months of hazard insurance + 6 months of taxes − $380.85 aggregate
// adjustment) was reported as a $1,024.48 overcharge against a $512.24 cushion
// cap. The aggregate adjustment is itself the mechanism that enforces the
// cushion limit, so its presence is evidence the calculation was done.
//
// A Closing Disclosure does not usually state the cushion separately. When it
// does not, this check must not run — see isSeparatelyStatedCushion below.
function checkEscrowCushion(annualDisbursements, cushionCharged) {
  const annualCents = Object.values(annualDisbursements || {}).reduce(
    (a, v) => a + toCents(v),
    0
  );

  if (annualCents <= 0) {
    return finding({
      checkId: 'ESCROW_CUSHION',
      title: 'Escrow cushion could not be tested',
      severity: Severity.REQUIRES_DOCUMENTATION,
      evidence: EvidenceKind.NONE,
      actionability: Actionability.NEEDS_DOCS,
      basis: 'No annual disbursement amounts were extracted from page 4.',
    });
  }

  const maxCushion = Math.round(annualCents / 6);
  const charged = toCents(cushionCharged);
  const variance = charged - maxCushion;

  if (variance <= 0) {
    return finding({
      checkId: 'ESCROW_CUSHION',
      title: 'Escrow cushion is within the RESPA maximum',
      severity: Severity.WITHIN_NORMS,
      evidence: EvidenceKind.HARD_STATUTE,
      actionability: Actionability.LIKELY_LOCKED,
      charged: toDollars(charged),
      expected: toDollars(maxCushion),
      variance: toDollars(variance),
      basis: '12 CFR 1024.17(c)(1)(ii): cushion capped at 1/6 of annual disbursements.',
    });
  }

  return finding({
    checkId: 'ESCROW_CUSHION',
    title: 'Escrow cushion exceeds the RESPA maximum',
    severity: Severity.POTENTIAL_OVERCHARGE,
    evidence: EvidenceKind.HARD_STATUTE,
    actionability: Actionability.CHANGEABLE_BEFORE_CLOSING,
    dollarImpact: toDollars(variance),
    charged: toDollars(charged),
    expected: toDollars(maxCushion),
    variance: toDollars(variance),
    basis:
      `Annual disbursements ${usd(annualCents)} / 6 = ${usd(maxCushion)} permitted ` +
      'cushion (12 CFR 1024.17(c)(1)(ii)).',
    whyItMatters: "Excess cushion is your cash sitting in the servicer's account at closing.",
    recommendedAction: 'Ask the lender to re-run the initial escrow account statement.',
    askLender: true,
  });
}

// ---------------------------------------------------------------------------
// 3. prorations
// ---------------------------------------------------------------------------

function checkProration(opts) {
  const {
    label,
    annualAmount,
    periodStart,
    periodEnd,
    prorationDate,
    chargedAmount,
    dayBasis = null,
    payer = 'buyer',
    toleranceDollars = 2.0,
    annualSource = null,
  } = opts;

  // The form usually prints the dates being charged ("County Taxes 1/1/27 to
  // 1/14/27"), not the whole tax year. Dates that stop or start at closing are
  // that share, counted in days of a yearly bill.
  const span = daysBetween(periodStart, periodEnd) + 1;
  if (span < 180 && [periodStart, periodEnd].some((d) => Math.abs(daysBetween(d, prorationDate)) <= 1)) {
    const charged = toCents(chargedAmount);
    const [expected, year] = [365, 360, 366]
      .map((y) => [Math.round((toCents(annualAmount) / y) * span), y])
      .sort((a, b) => Math.abs(a[0] - charged) - Math.abs(b[0] - charged))[0];
    const variance = charged - expected;
    const ok = Math.abs(variance) <= toCents(toleranceDollars);
    return finding({
      checkId: 'PRORATION',
      title: ok ? `${label}: the split is right` : `${label}: the split does not match the yearly amount`,
      // The yearly figure may be next year's estimate rather than the bill that
      // was split, so a difference is a question and not a proven error.
      severity: ok ? Severity.WITHIN_NORMS : Severity.REQUIRES_DOCUMENTATION,
      evidence: EvidenceKind.INTERNAL_ARITHMETIC,
      actionability: ok ? Actionability.LIKELY_LOCKED : Actionability.CHANGEABLE_BEFORE_CLOSING,
      charged: toDollars(charged),
      expected: toDollars(expected),
      variance: toDollars(variance),
      basis:
        `${usd(toCents(annualAmount))} a year${annualSource ? ` (${annualSource})` : ''} over ${year} days, for the ` +
        `${span} days from ${isoDate(periodStart)} to ${isoDate(periodEnd)}, is ${usd(expected)}. ` +
        `The Closing Disclosure shows ${usd(charged)}.`,
      recommendedAction: ok
        ? ''
        : 'Ask the settlement agent which yearly bill was used and how many days were counted.',
      askSettlement: !ok,
      detail: { days: span, basis: year },
    });
  }

  const totalDays = daysBetween(periodStart, periodEnd) + 1;
  const basis = dayBasis || totalDays;
  const days =
    payer === 'buyer'
      ? daysBetween(prorationDate, periodEnd) + 1
      : daysBetween(periodStart, prorationDate);

  const daily = Number(annualAmount) / basis;
  const expected = Math.round(toCents(daily * days));
  const charged = toCents(chargedAmount);
  const variance = charged - expected;
  const ok = Math.abs(variance) <= toCents(toleranceDollars);

  return finding({
    checkId: 'PRORATION',
    title: `${label} proration`,
    severity: ok ? Severity.WITHIN_NORMS : Severity.CONFIRMED_MATH_ERROR,
    evidence: EvidenceKind.INTERNAL_ARITHMETIC,
    actionability: ok ? Actionability.LIKELY_LOCKED : Actionability.CHANGEABLE_BEFORE_CLOSING,
    dollarImpact: ok ? null : toDollars(Math.abs(variance)),
    charged: toDollars(charged),
    expected: toDollars(expected),
    variance: toDollars(variance),
    basis:
      `${Number(annualAmount).toFixed(2)} over ${basis} days = ${daily.toFixed(2)}/day; ` +
      `${days} days allocated to ${payer}`,
    recommendedAction: ok
      ? ''
      : 'Ask the settlement agent for the proration worksheet showing the tax period and day count.',
    askSettlement: !ok,
    detail: { days, basis },
  });
}

// ---------------------------------------------------------------------------
// 4. internal arithmetic — page 2 subtotals and page 3 Cash to Close
// ---------------------------------------------------------------------------

function checkSectionArithmetic(t, toleranceDollars = 1.0) {
  const out = [];
  const tol = toCents(toleranceDollars);
  const c = (k) => toCents(t[k] || 0);

  const cmp = (name, expected, stated, note) => {
    const variance = stated - expected;
    if (Math.abs(variance) <= tol) return;
    out.push(
      finding({
        checkId: `ARITH_${name}`,
        title: `${name} does not foot`,
        severity: Severity.CONFIRMED_MATH_ERROR,
        evidence: EvidenceKind.INTERNAL_ARITHMETIC,
        actionability: Actionability.CHANGEABLE_BEFORE_CLOSING,
        dollarImpact: toDollars(Math.abs(variance)),
        charged: toDollars(stated),
        expected: toDollars(expected),
        variance: toDollars(variance),
        basis: note,
        whyItMatters:
          'A subtotal that does not foot means either a line item is missing from the extract or ' +
          'the document itself is wrong.',
        recommendedAction:
          'Ask the settlement agent to reissue a corrected Closing Disclosure.',
        askSettlement: true,
      })
    );
  };

  cmp('D (Total Loan Costs)', c('A') + c('B') + c('C'), c('D'), 'D = A + B + C');
  cmp('I (Total Other Costs)', c('E') + c('F') + c('G') + c('H'), c('I'), 'I = E + F + G + H');
  cmp('J (Total Closing Costs)', c('D') + c('I') - c('lenderCredits'), c('J'),
    'J = D + I - lender credits');
  return out;
}

// The Closing Disclosure has TWO Cash to Close tables and they are not
// interchangeable.
//
// A purchase uses the standard table: closing costs, down payment, deposit,
// seller credits, adjustments. A refinance uses the alternative table, which is
// a completely different calculation — Loan Amount minus Total Closing Costs
// minus Total Payoffs and Payments.
//
// Applying the purchase formula to a refinance was a real, shipped bug: on an
// otherwise perfect refinance CD it produced a "confirmed mathematical error" of
// $95,155.17, because the purchase fields were all absent and the check expected
// Cash to Close to equal the closing costs alone. It went out as the headline of
// a paid report. Confirmed mathematical error is the strongest label this system
// can apply; using it on a false positive damages every other finding.
function checkCashToClose(c, toleranceDollars = 1.0) {
  const g = (k) => toCents(c[k] || 0);

  // The alternative table applies to refinances. Detect it from the transaction
  // type when given, and otherwise from the presence of payoffs, which only
  // appear on the alternative table.
  const isAlternative =
    c.transactionType === 'refinance' ||
    (c.transactionType !== 'purchase' && c.totalPayoffsAndPayments !== undefined
      && c.totalPayoffsAndPayments !== null);

  if (isAlternative) {
    if (!c.loanAmount) {
      return finding({
        checkId: 'ARITH_CASH_TO_CLOSE',
        title: 'Cash to Close could not be tested',
        severity: Severity.REQUIRES_DOCUMENTATION,
        evidence: EvidenceKind.NONE,
        actionability: Actionability.NEEDS_DOCS,
        basis: 'This looks like a refinance, which uses the alternative Cash to Close table. '
          + 'The loan amount could not be read, so the calculation could not be reproduced.',
      });
    }
    // Closing costs paid before closing is ADDED here, not subtracted.
    //
    // Total Closing Costs (J) already includes amounts the borrower has already
    // paid. On the standard purchase table J is added, so the paid portion is
    // subtracted back out. On this table J is SUBTRACTED, so the paid portion
    // must be added back. Subtracting it double-counts.
    //
    // Caught by CFPB sample H-25F1: $655 paid before closing produced a phantom
    // $1,310.00 "confirmed mathematical error" — exactly twice the figure.
    //
    // Total Payoffs and Payments is a subtraction row and is printed with a
    // minus sign, so it carries the same double-subtraction risk as the
    // deposit and credit rows on the standard table below. Reproduce it under
    // both readings and accept either if it matches the printed figure.
    const altBase =
      toCents(c.loanAmount) -
      g('totalClosingCostsJ') +
      g('closingCostsPaidBeforeClosing');
    const altAsPrinted = altBase - g('totalPayoffsAndPayments');
    const altAsMagnitude = altBase - Math.abs(g('totalPayoffsAndPayments'));
    const statedAlt = g('statedCashToClose');
    const altPrintedOk = Math.abs(statedAlt - altAsPrinted) <= toCents(toleranceDollars);
    const expectedAlt = altPrintedOk ? altAsPrinted : altAsMagnitude;
    const varAlt = statedAlt - expectedAlt;
    const okAlt = Math.abs(varAlt) <= toCents(toleranceDollars);

    return finding({
      checkId: 'ARITH_CASH_TO_CLOSE',
      title: okAlt ? 'Cash to Close reconciles' : 'Cash to Close does not reconcile',
      severity: okAlt ? Severity.WITHIN_NORMS : Severity.CONFIRMED_MATH_ERROR,
      evidence: EvidenceKind.INTERNAL_ARITHMETIC,
      actionability: okAlt ? Actionability.LIKELY_LOCKED : Actionability.CHANGEABLE_BEFORE_CLOSING,
      dollarImpact: okAlt ? null : toDollars(Math.abs(varAlt)),
      charged: toDollars(statedAlt),
      expected: toDollars(expectedAlt),
      variance: toDollars(varAlt),
      basis: `Alternative Cash to Close table (refinance): loan amount `
        + `${toDollars(toCents(c.loanAmount))} less total closing costs `
        + `${toDollars(g('totalClosingCostsJ'))}`
        + (g('closingCostsPaidBeforeClosing')
            ? ` plus ${toDollars(g('closingCostsPaidBeforeClosing'))} already paid before closing`
            : '')
        + ` less total payoffs and payments ${toDollars(g('totalPayoffsAndPayments'))}.`,
      whyItMatters: okAlt ? '' : 'This is the number you receive or wire.',
      recommendedAction: okAlt ? ''
        : 'Ask the settlement agent to reconcile the Cash to Close table line by line.',
      askSettlement: !okAlt,
      detail: { table: 'alternative' },
    });
  }

  // The Closing Disclosure PRINTS the subtraction rows with an explicit minus
  // sign: a $30,000 deposit appears as "- $30,000". Extractors disagree about
  // whether to keep that sign, and this formula already encodes the
  // subtraction, so a value arriving with its printed minus is subtracted
  // twice and the reported error is exactly twice the credits.
  //
  // Real case, 2526 Heath Place: an $845,200 purchase with a $30,000 deposit
  // and $702.35 of adjustments, both extracted negative, produced a $61,404.70
  // "confirmed mathematical error" — precisely 2 x 30,702.35 — on a table that
  // reconciles to the cent. Same family as the H-25F1 $1,310 phantom above,
  // which was fixed on the alternative table only.
  //
  // Rather than pick a convention and hope, reproduce the table under both
  // readings and treat it as reconciling if EITHER matches what the document
  // prints. This cannot hide a real error: a table that does not add up fails
  // under both. It also handles the legitimate case where Adjustments and
  // Other Credits is genuinely a positive number, which the magnitude reading
  // alone would get wrong.
  const CREDIT_ROWS = ['closingCostsPaidBeforeClosing', 'deposit', 'fundsForBorrower',
    'sellerCredits', 'adjustmentsAndOtherCredits'];
  const base = g('totalClosingCostsJ') + g('downPaymentFundsFromBorrower');
  const asPrinted = base - CREDIT_ROWS.reduce((a, k) => a + g(k), 0);
  const asMagnitude = base - CREDIT_ROWS.reduce((a, k) => a + Math.abs(g(k)), 0);

  const stated = g('statedCashToClose');
  const tolCents = toCents(toleranceDollars);
  const printedOk = Math.abs(stated - asPrinted) <= tolCents;

  // On a mismatch, report the magnitude reading: when the extractor already
  // supplies magnitudes the two are identical, and when it does not, this is
  // the reading that matches the printed table.
  const expected = printedOk ? asPrinted : asMagnitude;
  const variance = stated - expected;

  if (Math.abs(variance) <= toCents(toleranceDollars)) {
    return finding({
      checkId: 'ARITH_CASH_TO_CLOSE',
      title: 'Cash to Close reconciles',
      severity: Severity.WITHIN_NORMS,
      evidence: EvidenceKind.INTERNAL_ARITHMETIC,
      actionability: Actionability.LIKELY_LOCKED,
      charged: toDollars(stated),
      expected: toDollars(expected),
      variance: toDollars(variance),
      basis: 'Calculating Cash to Close table, page 3',
    });
  }

  return finding({
    checkId: 'ARITH_CASH_TO_CLOSE',
    title: 'Cash to Close does not reconcile',
    severity: Severity.CONFIRMED_MATH_ERROR,
    evidence: EvidenceKind.INTERNAL_ARITHMETIC,
    actionability: Actionability.CHANGEABLE_BEFORE_CLOSING,
    dollarImpact: toDollars(Math.abs(variance)),
    charged: toDollars(stated),
    expected: toDollars(expected),
    variance: toDollars(variance),
    basis: 'Calculating Cash to Close table, page 3',
    whyItMatters: 'This is the number you wire. A discrepancy here is money.',
    recommendedAction:
      'Ask the settlement agent to reconcile the Cash to Close table line by line.',
    askSettlement: true,
  });
}

// ---------------------------------------------------------------------------
// 5. duplicate and stacked fee detection
// ---------------------------------------------------------------------------

const NOISE = /\b(fee|charge|to|the|and|of|for|inc|llc|company|co)\b|[^a-z0-9 ]/g;
const norm = (s) => String(s || '').toLowerCase().replace(NOISE, ' ').split(/\s+/).filter(Boolean).join(' ');

// Settlement statements write the payee into the fee label: "Credit Report to
// Superior Settlement Services, LLC". Matching against the whole string made
// every fee paid to that company look like a settlement charge, so a credit
// report and a rehab escrow came back as duplicates of each other. Match on the
// fee name only.
function feeNameOnly(label) {
  return String(label || '').split(/\s+(?:to|with|payable to)\s+/i)[0];
}

// Charges that merely CONTAIN a cluster word but are distinct products.
// "Title - Closing Protection Letter" contains "closing" and was flagged as a
// duplicate of a settlement fee on a real report; a CPL is a standard, separate
// title product. Note norm() strips the word "fee", so these must be matched on
// the surviving tokens rather than on full fee names.
const NOT_A_SERVICE_FEE = [
  'protection', 'letter', 'insurance', 'policy', 'binder', 'endorsement', 'premium',
];

const isDistinctProduct = (label) => {
  const n = norm(feeNameOnly(label));
  return NOT_A_SERVICE_FEE.some((w) => n.includes(w));
};

// Hypotheses, not accusations. Every pair is surfaced as a question.
const DUPLICATE_CLUSTERS = [
  ['settlement/closing/escrow services', ['settlement', 'closing', 'escrow', 'attorney closing']],
  ['title search / examination / abstract', ['title search', 'title exam', 'abstract']],
  ['courier / wire / delivery', ['courier', 'wire', 'delivery', 'overnight']],
  ['document preparation', ['doc prep', 'document preparation', 'document prep']],
  ['notary / signing', ['notary', 'signing']],
];

const STACKING_CLUSTER = [
  'processing', 'underwriting', 'administration', 'admin', 'application',
  'document', 'commitment', 'funding', 'origination',
];

function detectDuplicates(items) {
  const out = [];
  // 'none' covers documents without lettered sections — an ALTA Settlement
  // Statement lists the same charges with no A-H structure, and duplicate
  // detection is just as valuable there.
  const considered = (items || []).filter(
    (i) => ['A', 'B', 'C', 'E', 'none'].includes(i.section) && (i.paidBy || 'borrower') === 'borrower'
  );

  for (const [clusterName, keys] of DUPLICATE_CLUSTERS) {
    const hits = considered.filter(
      (i) => !isDistinctProduct(i.label) && keys.some((k) => norm(feeNameOnly(i.label)).includes(k))
    );
    for (let a = 0; a < hits.length; a++) {
      for (let b = a + 1; b < hits.length; b++) {
        const x = hits[a];
        const y = hits[b];
        const samePayee = Boolean(x.payee && y.payee && norm(x.payee) === norm(y.payee));
        const payeesUnknown = !x.payee && !y.payee;

        // Two similar charges from DIFFERENT providers are not a duplicate —
        // they are two providers. Without a shared payee there is no question
        // worth putting in front of a customer, and the noise buries the real
        // findings.
        if (!samePayee && !payeesUnknown) continue;

        const impact = Math.min(toCents(x.amount), toCents(y.amount));
        out.push(
          finding({
            checkId: 'DUPLICATE_CANDIDATE',
            title: `Possible duplicate: '${x.label}' and '${y.label}'`,
            severity: Severity.POTENTIAL_DUPLICATE,
            evidence: EvidenceKind.NONE,
            actionability: Actionability.CHANGEABLE_BEFORE_CLOSING,
            dollarImpact: toDollars(impact),
            basis:
              `Both lines fall in the ${clusterName} group` +
              (samePayee
                ? ` and are payable to the same provider (${x.payee}).`
                : '; payees differ or are not stated.'),
            whyItMatters:
              'Two charges for what may be the same service. This is a question to ask, not a ' +
              'proven duplicate — some providers legitimately bill these separately.',
            recommendedAction:
              `Ask the settlement agent what ${y.label} covers that ${x.label} does not.`,
            askSettlement: true,
            detail: {
              sectionA: x.section, amountA: toDollars(toCents(x.amount)),
              sectionB: y.section, amountB: toDollars(toCents(y.amount)),
              samePayee,
            },
          })
        );
      }
    }
  }

  const stacked = considered.filter(
    (i) => i.section === 'A' && STACKING_CLUSTER.some((k) => norm(feeNameOnly(i.label)).includes(k))
  );
  if (stacked.length >= 3) {
    const total = stacked.reduce((a, i) => a + toCents(i.amount), 0);
    out.push(
      finding({
        checkId: 'LENDER_FEE_STACKING',
        title: `${stacked.length} separate lender charges in Section A totaling ${toDollars(total)}`,
        severity: Severity.REQUIRES_DOCUMENTATION,
        evidence: EvidenceKind.NONE,
        actionability: Actionability.CHANGEABLE_BEFORE_CLOSING,
        dollarImpact: toDollars(total),
        basis: stacked.map((i) => `${i.label} ${toDollars(toCents(i.amount))}`).join('; '),
        whyItMatters:
          'Unbundling one origination charge into several line items is legal, but it is also ' +
          'where negotiable margin usually hides. Section A charges are zero-tolerance, so they ' +
          'are also the ones most likely to produce a cure if they moved.',
        recommendedAction:
          'Ask the lender which of these are third-party pass-throughs and which are lender ' +
          'revenue, and ask for a single bundled origination charge instead.',
        askLender: true,
      })
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// 6. (removed) benchmark comparison
// ---------------------------------------------------------------------------
//
// Benchmarking was removed entirely on 2026-09-13. This product does not
// compare a charge against any external figure — not a market range, and not
// a statutory rate table either. Every finding it produces is arithmetic on
// the customer's own documents, or a federal rule applied to them.
//
// What stood here was compareToBenchmark(), which took a benchmark as an
// argument and returned CANNOT_BENCHMARK when it was null. It was structurally
// incapable of inventing data, which was the right design for a thing that
// should not exist: a corpus has to be maintained, and a rate that quietly goes
// stale produces a confident accusation with a dollar figure on it.

// ---------------------------------------------------------------------------

const Bucket = {
  ZERO: 'zero_tolerance',
  TEN_PCT: 'ten_percent_cumulative',
  NO_TOL: 'no_tolerance',
};

const ZERO_CATEGORIES = new Set([
  'origination', 'lender_fee', 'affiliate_service', 'unshoppable_service',
  'transfer_tax', 'rate_lock_fee', 'credit_report',
]);
const TEN_PCT_CATEGORIES = new Set(['recording_fee']);
const NO_TOL_CATEGORIES = new Set([
  'prepaid_interest', 'property_insurance', 'escrow_deposit', 'hoa_dues',
  'optional_product', 'non_required_service',
]);

// The Step-2 question about the written provider list is load-bearing. Under
// 1026.19(e)(3)(ii) the 10% bucket is only available for shoppable services
// when the creditor actually delivered the written list; commentary to
// 1026.19(e)(1)(vi) provides that if it did not, good faith is measured under
// (e)(3)(i) — zero tolerance. Answering "no" moves money into the bucket where
// any increase is a cure.
// Sections are printed on the form and prescribed by regulation, so they decide
// the tolerance bucket far more reliably than a category a model inferred:
//
//   A  Origination Charges ............... zero tolerance, 1026.19(e)(3)(i)
//   B  Services Borrower Did Not Shop For  zero tolerance — unshoppable by definition
//   C  Services Borrower Did Shop For .... depends on the written provider list
//   E  Taxes and Other Government Fees ... split: taxes zero, recording fees 10%
//   F  Prepaids .......................... no tolerance, 1026.19(e)(3)(iii)
//   G  Initial Escrow Payment ............ no tolerance
//   H  Other ............................. no tolerance, not creditor-required
//
// Section E is the one that genuinely needs the label: it holds both transfer
// and recordation taxes (zero tolerance) and recording fees (10% cumulative).
const SECTION_BUCKETS = {
  A: [Bucket.ZERO, 'Section A, Origination Charges — zero tolerance under 1026.19(e)(3)(i)'],
  B: [Bucket.ZERO, 'Section B, Services Borrower Did Not Shop For — zero tolerance under 1026.19(e)(3)(i)'],
  F: [Bucket.NO_TOL, 'Section F, Prepaids — not subject to a tolerance under 1026.19(e)(3)(iii)'],
  G: [Bucket.NO_TOL, 'Section G, Initial Escrow Payment — not subject to a tolerance under 1026.19(e)(3)(iii)'],
  H: [Bucket.NO_TOL, 'Section H, Other — not required by the creditor, so no tolerance applies'],
};

const TAX_LABEL = /\b(tax|taxes|stamp|stamps|recordation)\b/i;

function assignBucket(charge, lenderProvidedWrittenList) {
  const section = charge.section;

  // Section C is shoppable regardless of what the label says, so it routes into
  // the same written-list logic below.
  if (section && section !== 'none' && section !== 'C' && section !== 'D') {
    if (SECTION_BUCKETS[section]) return SECTION_BUCKETS[section];

    if (section === 'E') {
      return TAX_LABEL.test(feeNameOnly(charge.label || '')) || charge.category === 'transfer_tax'
        ? [Bucket.ZERO, 'Section E, a government transfer or recordation tax — zero tolerance under 1026.19(e)(3)(i)']
        : [Bucket.TEN_PCT, 'Section E, a recording fee — 10% cumulative bucket under 1026.19(e)(3)(ii)'];
    }
  }

  const shoppable = charge.shoppable || section === 'C';
  if (shoppable) {
    if (lenderProvidedWrittenList === false)
      return [Bucket.ZERO, 'no written list of providers was given, so the shopping exception is unavailable and this is tested at zero tolerance'];
    if (lenderProvidedWrittenList === null || lenderProvidedWrittenList === undefined)
      return [Bucket.ZERO, 'whether a written provider list was given is unknown; tested at zero tolerance pending confirmation'];
    if (charge.providerOnLenderList === false)
      return [Bucket.NO_TOL, "consumer selected a provider not on the lender's written list"];
    return [Bucket.TEN_PCT, "shoppable service taken from the lender's written list"];
  }

  // Fall back to the category only where no usable section was printed — an ALTA
  // settlement statement has no lettered sections at all.
  if (ZERO_CATEGORIES.has(charge.category))
    return [Bucket.ZERO, `${charge.category} is a zero-tolerance charge under 1026.19(e)(3)(i)`];
  if (NO_TOL_CATEGORIES.has(charge.category))
    return [Bucket.NO_TOL, `${charge.category} is not subject to a tolerance under 1026.19(e)(3)(iii)`];
  if (TEN_PCT_CATEGORIES.has(charge.category))
    return [Bucket.TEN_PCT, 'recording fees are in the 10% cumulative bucket under 1026.19(e)(3)(ii)'];
  return [Bucket.ZERO, 'service the consumer could not shop for'];
}

// convention 'precise': all calendar days except Sundays and federal holidays
//   (1026.2(a)(6), second sentence).
// convention 'general': Mon–Fri excluding holidays, a proxy for "days the
//   creditor is open for substantially all business functions".
// OPEN QUESTION: which definition governs the 4-business-day rule in
// 1026.19(e)(4)(ii) should be confirmed by counsel before it drives
// customer-facing output. Default is the more conservative (larger) count.
function businessDaysBetween(start, end, holidays = [], convention = 'precise') {
  const hol = new Set(holidays.map(isoDate));
  let n = 0;
  let d = parseDate(start);
  const target = parseDate(end);
  while (d < target) {
    d = addDays(d, 1);
    if (hol.has(isoDate(d))) continue;
    const dow = d.getUTCDay(); // 0 = Sunday
    if (convention === 'precise') {
      if (dow !== 0) n++;
    } else if (dow >= 1 && dow <= 5) n++;
  }
  return n;
}

// Do NOT default to the initial LE. The operative baseline is the most recent
// revised LE that was received at least 4 business days before consummation AND
// is supported by a documented changed circumstance. A revision failing either
// test is walked back, and the failure is itself a finding.
function selectBaseline(les, consummationDate, holidays = []) {
  const findings = [];
  const ordered = [...les].sort((a, b) => parseDate(a.dateIssued) - parseDate(b.dateIssued));
  if (!ordered.length) throw new Error('no loan estimates supplied');

  let baseline = ordered[0];
  for (const le of ordered.slice(1)) {
    const recv = le.dateReceived || le.dateIssued;
    const bd = businessDaysBetween(recv, consummationDate, holidays);
    const timely = bd >= 4;
    const supported = le.changedCircumstanceDocumented === true;

    if (timely && supported) {
      baseline = le;
      continue;
    }

    if (!timely) {
      findings.push(
        finding({
          checkId: 'TRID_BASELINE_TIMING',
          title: `Revised Loan Estimate ${le.docId} may not have been delivered in time to reset tolerances`,
          severity: Severity.POTENTIAL_TRID_VIOLATION,
          evidence: EvidenceKind.HARD_STATUTE,
          actionability: Actionability.POST_CLOSING_REMEDY,
          basis:
            `Received ${isoDate(recv)}, ${bd} business days before consummation ` +
            `${isoDate(consummationDate)}; 1026.19(e)(4)(ii) requires at least 4.`,
          whyItMatters:
            'If a revision cannot reset the baseline, the earlier LE governs and increases above ' +
            'it may require a cure.',
          recommendedAction:
            'Ask the lender for the delivery/receipt evidence for this revised LE.',
          askLender: true,
        })
      );
    }
    if (!supported) {
      findings.push(
        finding({
          checkId: 'TRID_BASELINE_CIRCUMSTANCE',
          title: `Revised Loan Estimate ${le.docId} has no documented changed circumstance on file`,
          severity: Severity.REQUIRES_DOCUMENTATION,
          evidence: EvidenceKind.HARD_STATUTE,
          actionability: Actionability.NEEDS_DOCS,
          basis:
            '1026.19(e)(3)(iv) permits a revised baseline only for enumerated reasons, documented ' +
            'by the creditor.',
          recommendedAction:
            'Ask the lender for the changed circumstance documentation supporting this revision. ' +
            'Until produced, the prior LE is treated as the baseline.',
          askLender: true,
        })
      );
    }
  }
  return { baseline, findings };
}

// Similarity on the fee name alone, payee stripped, after normalisation.
// Token overlap rather than edit distance: "Settlement Agent Fee" and
// "Title - Settlement Fee" share the token that matters, while a character
// metric would score them poorly because of the "Title - " prefix.
// Single-character tokens are dropped, and they are not a rounding detail.
//
// NOISE strips punctuation, so every possessive leaves a bare "s" behind:
// "Title - Lender's Title Insurance" tokenises to [title, lender, s, insurance]
// and "Title - Owner's Title Insurance" to [title, owner, s, insurance]. The
// meaningless "s" is counted as evidence they are the same charge, taking two
// distinct products — a buyer is routinely charged for both — from 2/3 = 0.667
// up to 3/4 = 0.75. The one token that actually distinguishes them, lender
// against owner, is outvoted by the one that means nothing.
function meaningfulTokens(label) {
  return new Set(norm(feeNameOnly(label)).split(' ').filter((t) => t.length > 1));
}

function nameSimilarity(a, b) {
  const ta = meaningfulTokens(a);
  const tb = meaningfulTokens(b);
  if (!ta.size || !tb.size) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / Math.min(ta.size, tb.size);
}

// Categories the extractor routinely swaps WITHIN, because the two documents
// print the same charge differently: a Closing Disclosure files everything the
// title company touches under a "Title -" prefix, while a Loan Estimate lists
// the same line as an ordinary settlement service. One real package had
// "Title - Settlement Agent Fee" read as settlement_service on the Loan
// Estimate and title_insurance_lenders on the Closing Disclosure.
//
// Grouped rather than ignored. Category is genuinely good evidence: a plain
// "Property Taxes" line appears in Section F as a prepaid AND in Section G as
// an escrow deposit, and those two names are identical, so a category-blind
// name match would pair a prepaid with a deposit. Only categories describing
// the same KIND of charge belong in a family; prepaids, escrow deposits, taxes
// and government fees are deliberately left out.
const CATEGORY_FAMILIES = [
  // Everything a settlement or title office bills for.
  ['settlement_service', 'title_insurance_lenders', 'title_insurance_owners',
    'attorney', 'affiliate_service', 'unshoppable_service', 'non_required_service'],
  // Everything the lender bills for.
  ['origination', 'lender_fee', 'rate_lock_fee'],
];

function sameChargeFamily(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  return CATEGORY_FAMILIES.some((fam) => fam.indexOf(a) !== -1 && fam.indexOf(b) !== -1);
}

// Pairs Loan Estimate charges with Closing Disclosure charges.
//
// The exact-key match this replaced was the single largest source of false
// positives: an LE saying "Settlement Agent Fee $500" and a CD saying
// "Title - Settlement Fee $500" failed to match, so the CD charge was treated as
// absent from the baseline and the FULL $500 was reported as a tolerance
// increase. Same fee, same amount, different wording.
//
// Passes run strongest-evidence-first and each Loan Estimate charge is consumed
// once. An identical amount in the same category is near-conclusive; a shared
// payee is strong; name similarity is the fallback.
function matchCharges(baselineCharges, cdCharges) {
  const leEntries = Object.entries(baselineCharges || {});
  const cdEntries = Object.entries(cdCharges || {});
  const usedLe = new Set();
  const pairs = [];
  const unmatchedCd = [];

  const take = (cdKey, cd, leKey, le, how) => {
    usedLe.add(leKey);
    pairs.push({ cdKey, cd, leKey, le, matchedBy: how });
  };

  const remaining = [];

  // Pass 1 — exact key.
  for (const [cdKey, cd] of cdEntries) {
    if (baselineCharges[cdKey] && !usedLe.has(cdKey)) take(cdKey, cd, cdKey, baselineCharges[cdKey], 'exact');
    else remaining.push([cdKey, cd]);
  }

  const passes = [
    // same category and an identical amount
    (cd, le) => le.category === cd.category && Math.abs(toCents(le.amount) - toCents(cd.amount)) <= 1,
    // same category and the same provider
    (cd, le) => le.category === cd.category && cd.payee && le.payee && norm(cd.payee) === norm(le.payee),
    // same category and a recognisably similar fee name
    (cd, le) => le.category === cd.category && nameSimilarity(cd.label, le.label) >= 0.5,
    // identical amount and a similar name, for a miscategorised line
    (cd, le) => Math.abs(toCents(le.amount) - toCents(cd.amount)) <= 1
      && nameSimilarity(cd.label, le.label) >= 0.34,
    // Same family of charge and a near-identical name, WHATEVER THE AMOUNT.
    //
    // The pass above rescues a miscategorised line only when its amount did not
    // change -- which is precisely the line that does not matter. A fee that
    // was miscategorised AND went up escaped tolerance testing altogether and
    // was reported as "does not appear on the Loan Estimate under a name we
    // recognise", so the increase was never measured. That is the wrong way
    // round: an unchanged fee is harmless, and a changed one is the whole point
    // of holding the Loan Estimate.
    //
    // 0.75 is deliberate. "Title - Lender's Title Insurance" against
    // "Title - Owner's Title Insurance" scores 0.667 -- two distinct products
    // that must never be paired -- while a fee printed identically on both
    // documents scores 1.0, and "Settlement Agent Fee" against
    // "Title - Settlement Agent Fee" also scores 1.0.
    (cd, le) => sameChargeFamily(le.category, cd.category)
      && nameSimilarity(cd.label, le.label) >= 0.75,
  ];
  const passNames = ['category+amount', 'category+payee', 'category+name', 'amount+name', 'family+name'];

  let pool = remaining;
  passes.forEach((test, i) => {
    const still = [];
    for (const [cdKey, cd] of pool) {
      const hit = leEntries.find(([leKey, le]) => !usedLe.has(leKey) && test(cd, le));
      if (hit) take(cdKey, cd, hit[0], hit[1], passNames[i]);
      else still.push([cdKey, cd]);
    }
    pool = still;
  });

  for (const [cdKey, cd] of pool) unmatchedCd.push({ cdKey, cd });
  const unmatchedLe = leEntries.filter(([k]) => !usedLe.has(k)).map(([leKey, le]) => ({ leKey, le }));

  return { pairs, unmatchedCd, unmatchedLe };
}

function analyzeTolerances(baseline, cdCharges, lenderProvidedWrittenList) {
  const findings = [];
  const { pairs, unmatchedCd } = matchCharges(baseline.charges, cdCharges);

  let tenBase = 0;
  let tenFinal = 0;
  const tenLines = [];

  for (const { cd, le, matchedBy } of pairs) {
    const [bucket, rationale] = assignBucket(cd, lenderProvidedWrittenList);
    const leAmt = toCents(le.amount);
    const cdAmt = toCents(cd.amount);

    if (bucket === Bucket.TEN_PCT) {
      // A Loan Estimate can print recording fees and transfer taxes as one
      // figure. Set against the recording fees alone it reads as a large fall,
      // and would hide a real increase elsewhere in the same total. When it did
      // not fall there is nothing to hide, and the fee belongs in the total.
      if (cdAmt < leAmt && cd.section === 'E' && TAX_LABEL.test(le.label || '') && !TAX_LABEL.test(cd.label || '')) continue;
      tenBase += leAmt;
      tenFinal += cdAmt;
      tenLines.push(`${cd.label}: ${toDollars(leAmt)} -> ${toDollars(cdAmt)}`);
      continue;
    }
    if (bucket === Bucket.NO_TOL) continue;

    const delta = cdAmt - leAmt;
    if (delta <= 0) continue;

    // Zero tolerance is tested per charge under 1026.19(e)(3)(i): a decrease in
    // one charge does not offset an increase in another, so these are never
    // netted against each other.
    findings.push(
      finding({
        checkId: 'TRID_ZERO_TOLERANCE',
        title: `${cd.label} increased from the Loan Estimate`,
        severity: Severity.POTENTIAL_TRID_VIOLATION,
        evidence: EvidenceKind.HARD_STATUTE,
        actionability: Actionability.CHANGEABLE_BEFORE_CLOSING,
        dollarImpact: toDollars(delta),
        charged: toDollars(cdAmt),
        expected: toDollars(leAmt),
        variance: toDollars(delta),
        basis:
          `12 CFR 1026.19(e)(3)(i); ${rationale}. Baseline: ${baseline.docId} dated ` +
          `${isoDate(baseline.dateIssued)}` +
          (matchedBy === 'exact' ? '' :
            `. Matched to "${le.label}" on the Loan Estimate by ${matchedBy}`) + '.',
        whyItMatters:
          'Zero-tolerance charges may not increase at all unless a documented changed circumstance ' +
          'supported a valid revised Loan Estimate.',
        recommendedAction:
          `Ask the lender to either restore ${usd(leAmt)} or produce the changed circumstance ` +
          `documentation. Estimated cure: ${usd(delta)}.`,
        askLender: true,
        detail: { bucket, matchedBy },
      })
    );
  }

  // A charge we could not pair with anything on the Loan Estimate is AMBIGUOUS,
  // not proven new. It may genuinely be an added fee, or it may be the same fee
  // under a different name that four matching passes still failed to recognise.
  // Reporting the full amount as a tolerance violation — which this used to do —
  // manufactures a large, confident, citable accusation out of a naming
  // difference. It is reported as needing documentation instead, and carries no
  // dollar impact, so it can never present as money owed.
  for (const { cd } of unmatchedCd) {
    const [bucket] = assignBucket(cd, lenderProvidedWrittenList);
    if (bucket === Bucket.NO_TOL) continue;
    if (toCents(cd.amount) <= 0) continue;

    // Section E is itemised on the Closing Disclosure and aggregated on the
    // Loan Estimate. That is not an anomaly, it is how the two forms are laid
    // out: an LE carries one "Recording Fees and Other Taxes" line, and the CD
    // breaks it into recording fees, state recordation tax, grantor tax and
    // the local tax. Matching those line by line never succeeds.
    //
    // Reporting each as "does not appear on the Loan Estimate" put four
    // findings on a completely ordinary document, every time a customer
    // supplied an LE. They carry no dollar impact so nothing is claimed — but
    // a customer gets one letter's worth of their lender's attention, and four
    // rows of noise is how a real finding stops being read.
    //
    // Nothing is lost by skipping them. Recording fees are already tested in
    // the 10% aggregate above, and the taxes themselves are tested against
    // statute by TRANSFER_TAX_TOTAL, which compares the whole Section E tax
    // total rather than any one line.
    if (cd.section === 'E') continue;

    findings.push(
      finding({
        checkId: 'TRID_UNMATCHED_CHARGE',
        title: `${cd.label} does not appear on the Loan Estimate under a name we recognise`,
        severity: Severity.REQUIRES_DOCUMENTATION,
        evidence: EvidenceKind.NONE,
        actionability: Actionability.NEEDS_DOCS,
        dollarImpact: null,
        charged: toDollars(toCents(cd.amount)),
        basis:
          `We could not pair this ${toDollars(toCents(cd.amount))} charge with any line on ` +
          `${baseline.docId}. It may be a new charge, or the same charge worded differently. We do ` +
          `not treat it as an increase without knowing which.`,
        whyItMatters:
          'If it is genuinely new and falls in a zero-tolerance category, the full amount may be ' +
          'subject to a cure. If it is a renamed existing charge, nothing is owed.',
        recommendedAction:
          `Compare this line against your Loan Estimate. If there is no equivalent charge there, ` +
          `ask the lender to explain when it was added and why.`,
        askLender: true,
        detail: { bucket, unmatched: true },
      })
    );
  }

  if (tenBase > 0) {
    const allowed = Math.round(tenBase * 1.1);
    const excess = tenFinal - allowed;
    if (excess > 0) {
      findings.push(
        finding({
          checkId: 'TRID_TEN_PERCENT',
          title: '10% cumulative tolerance appears to be exceeded',
          severity: Severity.POTENTIAL_TRID_VIOLATION,
          evidence: EvidenceKind.HARD_STATUTE,
          actionability: Actionability.CHANGEABLE_BEFORE_CLOSING,
          dollarImpact: toDollars(excess),
          charged: toDollars(tenFinal),
          expected: toDollars(allowed),
          variance: toDollars(excess),
          basis:
            `12 CFR 1026.19(e)(3)(ii): baseline total ${toDollars(tenBase)} x 110% = ` +
            `${toDollars(allowed)}; Closing Disclosure total ${toDollars(tenFinal)}. Only charges ` +
            `matched to the Loan Estimate are included. Lines: ` + tenLines.join('; '),
          whyItMatters:
            'This bucket is tested in aggregate, so no single line has to look wrong for a cure to be owed.',
          recommendedAction: `Ask the lender for a cure of ${toDollars(excess)} and a corrected Closing Disclosure.`,
          askLender: true,
          detail: { bucket: Bucket.TEN_PCT },
        })
      );
    } else {
      // Something in this group may have gone up. Without this the customer sees
      // a fee rise on their own documents and a report that never mentions it.
      findings.push(
        finding({
          checkId: 'TRID_TEN_PERCENT',
          title: tenFinal > tenBase
            ? 'Fees tested as a group rose, but stayed within the 10% limit'
            : 'Fees tested as a group did not rise',
          severity: Severity.WITHIN_NORMS,
          evidence: EvidenceKind.HARD_STATUTE,
          actionability: Actionability.LIKELY_LOCKED,
          basis:
            `12 CFR 1026.19(e)(3)(ii): the Loan Estimate total of ${usd(tenBase)} may rise to ` +
            `${usd(allowed)}, and the Closing Disclosure total is ${usd(tenFinal)}. The limit applies ` +
            `to the total, not to each fee, and not to a provider you chose yourself from outside the ` +
            `lender's written list. Lines: ` + tenLines.join('; '),
          detail: { bucket: Bucket.TEN_PCT },
        })
      );
    }
  }
  return findings;
}

// 1026.19(f)(2)(v) is the CREDITOR's deadline to refund and reissue — not a
// limitations period on the borrower. Stating it the other way around would
// understate the customer's position.
// ---------------------------------------------------------------------------
// the note rate against the Loan Estimate
// ---------------------------------------------------------------------------
//
// Every tolerance check in this file is about CHARGES. None of them looks at
// the number those charges are attached to, and the interest rate is worth
// vastly more than any of them: a quarter point on $300,000 over thirty years
// is roughly $16,000, which is larger than every finding this product has ever
// produced put together.
//
// checkTransactionMatch compares lender, address, borrower and loan amount to
// decide whether two documents describe the same loan. It deliberately does not
// compare the rate, because a rate that moved is still the same loan — and that
// is exactly why nothing was looking at it.
//
// This is NOT an accusation and must never become one. An unlocked rate is
// free to move, a float-down can move it in the customer's favour, and a lock
// that expired and was re-locked at a higher rate is lawful. What the customer
// needs is to be told it moved, with both figures, and what to ask. Almost
// nobody re-reads their Loan Estimate on closing day.
function checkRateAgainstEstimate(opts) {
  const { cdRatePct, leRatePct, leDocId, leDateIssued } = opts;
  if (typeof cdRatePct !== 'number' || typeof leRatePct !== 'number') return null;
  if (!Number.isFinite(cdRatePct) || !Number.isFinite(leRatePct)) return null;

  const delta = Math.round((cdRatePct - leRatePct) * 1000) / 1000;
  const from = `${leRatePct}%`;
  const to = `${cdRatePct}%`;
  const when = leDateIssued ? ` dated ${isoDate(leDateIssued)}` : '';
  const source = `${leDocId || 'your Loan Estimate'}${when}`;

  // An eighth of a point is the smallest increment rates are normally quoted
  // in. Below that is a rounding difference between two documents rather than
  // a change worth a phone call on closing day.
  // charged / expected / variance are MONEY fields. Every consumer of a finding
  // treats them as dollars: closing-emails.js renders them through money(), the
  // scorecard totals them, the PDF prints them. Putting a rate in them produced
  // this, in a letter the customer signs and sends their lender:
  //
  //   3. Your interest rate is higher than the Loan Estimate
  //      Charged $6.88; the figure I get is $6.50 — a difference of $0.38.
  //
  // A customer asking their lender about a $0.38 discrepancy on their mortgage
  // rate discredits the two real findings above it in the same letter. The rate
  // lives in detail, and the basis says it in words.
  //
  // The titles avoid "your" for the reason reconcileContract documents: they
  // are printed in the report AND used as the numbered heading in the letter,
  // where "your" stops meaning the customer and starts meaning the recipient.
  const rateDetail = { cd_rate_pct: cdRatePct, le_rate_pct: leRatePct, delta_pct: delta };

  if (Math.abs(delta) < 0.125) {
    return finding({
      checkId: 'RATE_VS_ESTIMATE',
      title: 'The interest rate matches the Loan Estimate',
      severity: Severity.WITHIN_NORMS,
      evidence: EvidenceKind.INTERNAL_ARITHMETIC,
      actionability: Actionability.LIKELY_LOCKED,
      basis: `${source} shows ${from}; the Closing Disclosure shows ${to}.`,
      detail: rateDetail,
    });
  }

  if (delta < 0) {
    return finding({
      checkId: 'RATE_VS_ESTIMATE',
      title: 'The interest rate is lower than the Loan Estimate',
      severity: Severity.INFORMATIONAL,
      evidence: EvidenceKind.INTERNAL_ARITHMETIC,
      actionability: Actionability.LIKELY_LOCKED,
      basis: `${source} shows ${from}; the Closing Disclosure shows ${to}.`,
      whyItMatters: 'A rate that moved in your favor is worth knowing about, and worth checking '
        + 'is really what you are signing.',
      detail: rateDetail,
    });
  }

  return finding({
    checkId: 'RATE_VS_ESTIMATE',
    title: 'The interest rate is higher than the Loan Estimate',
    severity: Severity.REQUIRES_DOCUMENTATION,
    evidence: EvidenceKind.INTERNAL_ARITHMETIC,
    actionability: Actionability.CHANGEABLE_BEFORE_CLOSING,
    // No dollar impact. The cost of a rate change depends on how long the loan
    // is actually held, and putting a thirty-year figure on it would state a
    // number far larger than any real finding here, on an assumption the
    // customer never made.
    dollarImpact: null,
    basis: `${source} shows ${from}; the Closing Disclosure shows ${to}, `
      + `a rise of ${delta} percentage points.`,
    whyItMatters:
      'A rate is only held if it was locked and the lock had not expired. An unlocked rate is free '
      + 'to move, so this is not necessarily an error — but it is the single most expensive '
      + 'difference between these two documents, and it is worth more than every fee on the page.',
    recommendedAction:
      'Ask the lender whether your rate was locked, when the lock expired, and why the rate on the '
      + 'Closing Disclosure differs. If it was locked and unexpired, ask them to honor the locked '
      + 'rate before you sign.',
    askLender: true,
    detail: { cd_rate_pct: cdRatePct, le_rate_pct: leRatePct, delta_pct: delta },
  });
}

function cureDeadlineNote(consummationDate) {
  const deadline = isoDate(addDays(consummationDate, 60));
  return (
    `If a tolerance cure is owed, 12 CFR 1026.19(f)(2)(v) requires the lender to refund the excess ` +
    `and issue a corrected Closing Disclosure within 60 days of consummation — by ${deadline} for a ` +
    `${isoDate(consummationDate)} closing. Raising it inside that window is the cleanest path; it is ` +
    `the lender's cure deadline, not a bar on later claims.`
  );
}

// ---------------------------------------------------------------------------
// 8. purchase contract reconciliation
// ---------------------------------------------------------------------------

// Compared in AGGREGATE, not term by term.
//
// Matching a contract term to a Closing Disclosure line by label is the same
// fragile approach that reported "Settlement Agent Fee" against "Title -
// Settlement Fee" as a $500 violation. A contract saying "Seller credit toward
// buyer closing costs" and a CD line saying "Seller Credit" are the same money,
// and a $10,000 credit may legitimately appear as one line or several.
//
// So: total what the contract agreed against total what appears at closing. That
// answers the customer's actual question — did all of my credit arrive? — without
// inventing a shortfall out of naming.
function reconcileContract(terms, cdCredits) {
  const list = (terms || []).filter((t) => t && typeof t.amount === 'number' && t.amount > 0);
  if (!list.length) return [];

  const agreedCents = list.reduce((a, t) => a + toCents(t.amount), 0);
  const onCdCents = Object.values(cdCredits || {})
    .reduce((a, v) => a + toCents(typeof v === 'number' ? v : 0), 0);
  const shortfall = agreedCents - onCdCents;

  const breakdown = list
    .map((t) => `${t.label} ${usd(toCents(t.amount))} (${t.provision})`)
    .join('; ');

  if (shortfall <= 0) {
    return [finding({
      checkId: 'CONTRACT_RECON',
      title: 'Your negotiated credits appear in full at closing',
      severity: Severity.WITHIN_NORMS,
      evidence: EvidenceKind.CONTRACT,
      actionability: Actionability.LIKELY_LOCKED,
      charged: toDollars(onCdCents),
      expected: toDollars(agreedCents),
      variance: toDollars(-shortfall),
      basis: `Contract provides ${usd(agreedCents)} — ${breakdown}. The Closing Disclosure `
        + `shows ${usd(onCdCents)} in credits.`,
    })];
  }

  return [finding({
    checkId: 'CONTRACT_RECON',
    // No "your" here. This title is printed in the report AND used as the
    // numbered heading in the letter to the settlement agent, where "your"
    // stops meaning the customer and starts meaning the recipient.
    title: `${usd(shortfall)} of the negotiated seller credit does not appear at closing`,
    severity: Severity.POTENTIAL_OVERCHARGE,
    evidence: EvidenceKind.CONTRACT,
    actionability: Actionability.CHANGEABLE_BEFORE_CLOSING,
    dollarImpact: toDollars(shortfall),
    charged: toDollars(onCdCents),
    expected: toDollars(agreedCents),
    variance: toDollars(-shortfall),
    basis: `Contract provides ${usd(agreedCents)} — ${breakdown}. The Closing Disclosure `
      + `shows ${usd(onCdCents)} in credits, a shortfall of ${usd(shortfall)}.`,
    whyItMatters:
      'A missing negotiated credit is the most recoverable error we look for, and no comparison of '
      + 'lender documents can find it — only the contract says what was agreed.',
    recommendedAction:
      'Send the contract provision above to your settlement agent and ask for the difference to be '
      + 'added before the final figures are issued.',
    askSettlement: true,
  })];
}

// ---------------------------------------------------------------------------
// 9. extraction confidence gate
// ---------------------------------------------------------------------------

function gateExtraction(fields, threshold = 0.85) {
  const usable = [];
  const warnings = [];
  for (const f of fields || []) {
    if (f.confidence >= threshold) {
      usable.push(f);
      continue;
    }
    warnings.push(
      finding({
        checkId: 'EXTRACTION_CONFIDENCE',
        title: `Extraction warning: ${f.name} (page ${f.page})`,
        severity: Severity.REQUIRES_DOCUMENTATION,
        evidence: EvidenceKind.NONE,
        actionability: Actionability.NEEDS_DOCS,
        basis: `Read confidence ${f.confidence.toFixed(2)} is below the ${threshold.toFixed(2)} threshold.`,
        whyItMatters:
          'We do not run checks on numbers we cannot read. This field was excluded rather than guessed, ' +
          'so any check that needed it did not run.',
        // Deliberately states a fact rather than issuing an instruction. Findings
        // are rendered into the web report, a PDF, and emails the customer may
        // forward. "Type the value in manually" is only actionable on a page with
        // an input box; in a PDF it is simply false. Each surface decides what to
        // offer about an unreadable field — the finding only reports it.
        recommendedAction: '',
      })
    );
  }
  return { usable, warnings };
}

module.exports = {
  feeNameOnly,
  matchCharges,
  nameSimilarity,
  markCustomerSourced,
  Severity, EvidenceKind, Actionability, Bucket,
  toCents, toDollars, finding, rankFindings,
  daysToMonthEndInclusive, perDiem, checkPrepaidInterest,
  checkEscrowCushion, checkProration,
  checkSectionArithmetic, checkCashToClose,
  detectDuplicates,
  assignBucket, businessDaysBetween, selectBaseline, analyzeTolerances, cureDeadlineNote,
  checkRateAgainstEstimate,
  reconcileContract, gateExtraction,
};
