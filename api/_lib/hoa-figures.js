// The HOA report's arithmetic, and the checks that rest on it.
//
// The model reads figures off the page and returns them as numbers. Everything
// worked out from them happens here: percent funded, the gaps, cost per unit,
// the 15% lender test and the Florida inspection deadlines. The paid report
// (hoa-engine.js) and the free check (api/hoa-scorecard.js) share it, so the
// same package cannot get two answers.
//
// Two rules. A missing input gives "can't tell", never a guess. And what the
// law says lives here with its source, because the model is told it knows
// nothing about the law of any state.
'use strict';

const known = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const list = (v) => (Array.isArray(v) ? v.filter((x) => x !== null && x !== undefined) : []);
const usd = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const orBlank = (n) => (n === null ? '' : usd(n));

// null unless every part is known: a total with a hole in it is not a total.
function sum(numbers) {
  const all = list(numbers);
  return all.length && all.every(known) ? all.reduce((a, b) => a + b, 0) : null;
}

// Whole percents, except where rounding would carry a figure up to a line it
// has not reached: 29.6% must not print as "30%" beside a score for "under 30%".
function pct(value) {
  const whole = Math.round(value);
  if (value < 10 || (whole > value && [15, 30, 70].includes(whole))) {
    return `${Math.floor(value * 10 + 1e-9) / 10}%`;
  }
  return `${whole}%`;
}

// ---------------------------------------------------------------------------
// what the model is asked for
// ---------------------------------------------------------------------------

const EVIDENCE = { type: 'array', items: { type: 'integer' } };
const PINPOINT = {
  type: 'string',
  description: 'The one line of the cited evidence that states this, copied EXACTLY. Dropped if it does not match. Empty string if none.',
};

function object(properties, description) {
  return { type: 'object', additionalProperties: false, ...(description && { description }), properties, required: Object.keys(properties) };
}

// `cited` adds the evidence fields. The free check has no evidence table.
function reserveFields({ cited }) {
  const source = cited ? { evidence_ids: EVIDENCE } : {};
  return {
    pools: {
      type: 'array',
      description: 'One entry for each reserve pool the documents keep separately, such as "Structural (SIRS)" and "Other". '
        + 'An association with one reserve fund has one entry. Never list a total as if it were a pool. Empty array if no reserve figure appears.',
      items: object({
        name: { type: 'string', description: 'The pool as the documents name it, or "Reserves" when there is only one.' },
        reserve_balance: { type: 'number', description: 'Dollars held, as printed, or -1.' },
        fully_funded_balance: { type: 'number', description: 'Fully funded balance in dollars, as printed, or -1.' },
        stated_percent_funded: { type: 'number', description: 'Percent funded as printed for this pool, or -1.' },
        components: {
          type: 'array',
          description: 'ONLY when no fully funded balance is printed for this pool but its components are listed: every one of them. Otherwise an empty array.',
          items: object({
            cost: { type: 'number', description: 'Replacement cost in dollars, or -1.' },
            useful_life_years: { type: 'number', description: 'As printed, or -1.' },
            remaining_life_years: { type: 'number', description: 'As printed, or -1.' },
          }),
        },
        ...source,
      }),
    },
    stated_percent_funded: { type: 'number', description: 'Percent funded as printed for the reserves as a whole, or -1.' },
    annual_contributions: {
      type: 'array', items: { type: 'number' },
      description: 'What the current budget puts into reserves this year, in dollars as printed: the one total, or one figure per pool if only those are printed. Never both. Empty array if not stated.',
    },
    recommended_contributions: {
      type: 'array', items: { type: 'number' },
      description: 'What the reserve study recommends putting in for the same year, on the same terms. Where a study gives several funding plans, use the one it recommends.',
    },
    budget: object({
      year: { type: 'string', description: 'The year the budget covers, as printed, or empty string.' },
      assessment_income: { type: 'number', description: 'Budgeted income from regular owner assessments for the whole year, in dollars as printed, or -1. Not one unit\'s dues, and not total income.' },
      excludable_income: {
        type: 'array',
        description: 'Amounts printed separately that are INCLUDED in assessment_income and are one of: assessments allocated to reserves, special assessments, utilities owners would normally pay themselves, incidental income. Empty array if none.',
        items: object({
          label: { type: 'string', description: 'The line as printed.' },
          amount: { type: 'number', description: 'Dollars as printed.' },
        }),
      },
      ...source,
      ...(cited && { pinpoint: PINPOINT }),
    }),
  };
}

const INSPECTION = ['No further work required', 'Phase two required', 'Repairs required', 'Under way',
  'Stated as not done', 'Stated as not required', 'Not in the documents'];
const STUDY = ['Completed', 'Under way', 'Stated as not done', 'Stated as not required', 'Not in the documents'];

const BUILDING_SCHEMA = object({
  in_florida: { type: 'string', enum: ['Yes', 'No', 'Not stated'], description: 'From an address or a statute the documents print.' },
  association_type: { type: 'string', enum: ['Condominium', 'Cooperative', 'Homeowners association', 'Not stated'] },
  habitable_stories: { type: 'number', description: 'Habitable stories of the tallest building, as stated, or -1.' },
  year_built: { type: 'number', description: 'Year of the certificate of occupancy, or the year built if that is all the documents give, or -1.' },
  structural_reserve_study: object({
    status: { type: 'string', enum: STUDY, description: 'A structural integrity reserve study (SIRS) by that name. An ordinary reserve study is not one.' },
    date: { type: 'string', description: 'As printed, or empty string.' },
    detail: { type: 'string', description: 'What it found, in one or two plain sentences, or empty string.' },
    evidence_ids: EVIDENCE,
    pinpoint: PINPOINT,
  }),
  inspection: object({
    status: { type: 'string', enum: INSPECTION, description: 'The latest milestone, recertification or other structural inspection of the building. "Not in the documents" when none mentions one.' },
    date: { type: 'string', description: 'As printed, or empty string.' },
    detail: { type: 'string', description: 'What it found, in one or two plain sentences, or empty string.' },
    repair_deadline: { type: 'string', description: 'Any date by which repairs must start or finish, as printed, or empty string.' },
    repair_within_days: { type: 'number', description: 'When that deadline is printed as a number of days from the inspection report, that number, or -1. Our code works out the date.' },
    evidence_ids: EVIDENCE,
    pinpoint: PINPOINT,
  }),
}, 'Facts about the building, only as the documents state them. Never work out whether a rule applies: our own code does that.');

const INSURANCE_SCHEMA = object({
  peril: { type: 'string', description: 'What the largest deductible on the association\'s property policy applies to, as printed: "Named storm". Empty string if no deductible is printed.' },
  deductible_percent: { type: 'number', description: 'That deductible as a percentage, as printed, or -1.' },
  insured_value: { type: 'number', description: 'The insured value in dollars that the percentage applies to, as printed, or -1.' },
  deductible_amount: { type: 'number', description: 'That deductible in dollars, only if a document prints it, or -1.' },
  previous_deductible: { type: 'number', description: 'The deductible in dollars before it, as printed, or -1.' },
  evidence_ids: EVIDENCE,
  pinpoint: PINPOINT,
}, 'The largest property insurance deductible, in force or quoted.');

// The model writes these where a sentence needs a figure worked out from others.
const PLACEHOLDERS = {
  percent_funded: 'reserves held as a share of the fully funded balance, all pools together',
  reserve_shortfall: 'fully funded balance less reserves held',
  reserve_shortfall_per_unit: 'the same, per unit',
  contribution_shortfall: 'recommended yearly contribution less the budgeted one',
  contribution_shortfall_per_unit: 'the same, per unit',
  largest_job_per_unit: 'the largest component\'s cost, per unit',
  deductible_total: 'the largest insurance deductible, in dollars',
  deductible_per_unit: 'the same, per unit',
  short_term_per_unit: 'the 12-month estimate per unit',
  mid_term_per_unit: 'the one-to-five-year estimate per unit',
};

const NO_ARITHMETIC = `
FIGURES

Do no arithmetic. Copy figures exactly as the documents print them. Our own
code works out percentages, shortfalls and per-unit costs from the figures you
copy, and shows them to the customer. Where two figures belong together, state
both and leave the sum undone. A percentage or total the document itself prints
is a figure like any other: copy it.
`.trim();

// ---------------------------------------------------------------------------
// the reserve position
// ---------------------------------------------------------------------------

// Cost times the share of its life already used, added up: the standard
// definition of a fully funded balance.
function fromComponents(components) {
  return sum(list(components).map((c) => (
    known(c.cost) && c.useful_life_years > 0 && known(c.remaining_life_years)
      ? c.cost * (Math.max(0, c.useful_life_years - c.remaining_life_years) / c.useful_life_years)
      : null
  )).map((n) => (n === null ? -1 : n)));
}

function reservePosition(rh) {
  const pools = list(rh.pools).map((p) => {
    const printed = known(p.fully_funded_balance) && p.fully_funded_balance > 0;
    const fully = printed ? p.fully_funded_balance : fromComponents(p.components);
    const balance = known(p.reserve_balance) ? p.reserve_balance : null;
    const percent = balance !== null && fully > 0 ? (balance / fully) * 100
      : known(p.stated_percent_funded) ? p.stated_percent_funded : null;
    return { name: p.name || 'Reserves', balance, fully, percent, derived: !printed && fully !== null, citations: list(p.citations) };
  });
  const balance = sum(pools.map((p) => p.balance === null ? -1 : p.balance));
  const fully = sum(pools.map((p) => p.fully === null ? -1 : p.fully));
  const stated = known(rh.stated_percent_funded) ? rh.stated_percent_funded : null;
  const percent = balance !== null && fully > 0 ? (balance / fully) * 100
    : stated !== null ? stated
      : pools.length === 1 ? pools[0].percent : null;
  const weakest = pools.length > 1
    ? pools.filter((p) => p.percent !== null).sort((a, b) => a.percent - b.percent)[0] || null : null;
  return {
    pools, balance, fully, stated, percent, weakest,
    derived: pools.some((p) => p.derived),
    contributed: sum(rh.annual_contributions),
    recommended: sum(rh.recommended_contributions),
  };
}

// ---------------------------------------------------------------------------
// the 15% reserve test
// ---------------------------------------------------------------------------
//
// Fannie Mae Selling Guide B4-2.2-02 and Lender Letter LL-2026-03: a full
// review needs the budget to put at least 10% of annual assessment income into
// reserves, 15% for loan applications dated on or after January 4, 2027. Some
// income may be left out first. A lender may accept a reserve study instead,
// so a result here never means a loan will be refused.
const RESERVE_TEST_SOURCES = [
  { label: 'Fannie Mae Selling Guide B4-2.2-02', url: 'https://selling-guide.fanniemae.com/sel/b4-2.2-02/full-review-process' },
  { label: 'Fannie Mae Lender Letter LL-2026-03', url: 'https://singlefamily.fanniemae.com/media/44986/display' },
];

function reserveTest(contributed, budget) {
  const income = budget && known(budget.assessment_income) && budget.assessment_income > 0 ? budget.assessment_income : null;
  if (contributed === null || income === null) {
    return { result: "Can't tell from these documents", share: null, afterExclusions: null };
  }
  const items = list(budget.excludable_income);
  const excluded = items.length ? sum(items.map((i) => i.amount)) : 0;
  const share = (contributed / income) * 100;
  if (share < 15 && excluded === null) return { result: "Can't tell from these documents", share, afterExclusions: null };
  const afterExclusions = excluded && excluded < income ? (contributed / (income - excluded)) * 100 : null;
  return {
    result: share >= 15 ? 'Meets 15%'
      : afterExclusions !== null && afterExclusions >= 15 ? 'Meets 15% only after leaving out income a lender may exclude'
        : 'Below 15%',
    share, afterExclusions,
  };
}

// ---------------------------------------------------------------------------
// structural inspections
// ---------------------------------------------------------------------------
//
// Florida Statutes s. 553.899 (milestone inspections) and s. 718.112(2)(g)
// (structural integrity reserve studies, SIRS). Both cover condominium and
// cooperative buildings of three or more habitable stories.
const MILESTONE_LAW = { label: 'Florida Statutes s. 553.899', url: 'https://m.flsenate.gov/Statutes/553.899' };
const INELIGIBLE = { label: 'Fannie Mae Selling Guide B4-2.1-03', url: 'https://selling-guide.fanniemae.com/sel/b4-2.1-03/ineligible-projects' };
const SIRS_LAW = { label: 'Florida Statutes s. 718.112(2)(g)', url: 'https://www.flsenate.gov/Laws/Statutes/2026/718.112' };
const RESALE_LAW = { label: 'Florida Statutes s. 718.503(2)', url: 'https://www.flsenate.gov/Laws/Statutes/2026/718.503' };

// true, false, or null when the documents do not settle it.
function floridaRulesApply(b) {
  if (b.in_florida !== 'Yes') return b.in_florida === 'No' ? false : null;
  if (b.association_type === 'Homeowners association') return false;
  if (known(b.habitable_stories) && b.habitable_stories > 0 && b.habitable_stories < 3) return false;
  return b.association_type !== 'Not stated' && b.habitable_stories >= 3 ? true : null;
}

// The year whose December 31 is the first milestone deadline. Buildings that
// turned 30 before July 2022 had until the end of 2024 and those that did so up
// to the end of 2024 had until the end of 2025. Only the year built is known
// here, so a building that turned 30 during 2022 gets the later date.
function milestoneYear(b) {
  if (!(b.year_built > 1800)) return null;
  const turns30 = b.year_built + 30;
  return turns30 < 2022 ? 2024 : turns30 <= 2024 ? 2025 : turns30;
}

function overdue(b, now) {
  const year = now.getUTCFullYear();
  const applies = floridaRulesApply(b) === true;
  const due = milestoneYear(b);
  return {
    inspection: applies && due !== null && year > due && (b.inspection || {}).status === 'Stated as not done',
    // Associations that existed by July 1, 2022. The end of 2026 is the last
    // date any of them could have, so before then a study may only be late.
    study: applies && b.year_built > 1800 && b.year_built < 2022 && year > 2026
      && (b.structural_reserve_study || {}).status === 'Stated as not done',
  };
}

// Reasons for a High score, for scoreRisk().
function structuralReasons(report, now) {
  const b = ((report && report.risk_signals) || {}).building;
  if (!b) return [];
  const late = overdue(b, now);
  const status = (b.inspection || {}).status;
  return [
    status === 'Repairs required' && 'a structural inspection found repairs that must be made',
    status === 'Phase two required' && 'a structural inspection found enough deterioration to require a second, deeper inspection',
    late.inspection && 'the documents say a required structural inspection has not been done, and its deadline has passed',
    late.study && 'the documents say the required structural reserve study has not been done, and its deadline has passed',
  ].filter(Boolean);
}

// ---------------------------------------------------------------------------
// the page straight after the answer
// ---------------------------------------------------------------------------

function rows(pairs) { return pairs.filter((p) => p[1]); }

function reserveTestEntry(rh, pos) {
  const budget = rh.budget || {};
  const test = reserveTest(pos.contributed, budget);
  const missing = [pos.contributed === null && 'the amount the current budget puts into reserves',
    !(budget.assessment_income > 0) && 'total budgeted income from owner assessments'].filter(Boolean);
  return {
    title: `The 15% reserve test: ${test.result}`,
    rows: rows([
      ['Budget year', budget.year],
      ['Put into reserves', orBlank(pos.contributed)],
      ['Income from assessments', known(budget.assessment_income) ? usd(budget.assessment_income) : ''],
      ['Share going to reserves', test.share === null ? '' : pct(test.share)],
      ...list(budget.excludable_income).map((i) => [`May be left out: ${i.label}`, known(i.amount) ? usd(i.amount) : 'amount not stated']),
      ['Share after leaving those out', test.afterExclusions === null ? '' : pct(test.afterExclusions)],
      ['Not in your documents', missing.join(', and ')],
      ['Ask for', missing.length ? 'The current adopted budget, with the reserve line and the assessment income line' : ''],
    ]),
    text: ['Fannie Mae\'s full condo review needs 15% for loan applications dated January 4, 2027 or later, and 10% before that.',
      test.result === 'Below 15%' && test.afterExclusions === null ? 'A lender may first leave out income such as utilities billed to owners. These documents list none.' : '',
      test.result === 'Below 15%' ? 'This does not mean a loan will be refused: a lender can accept a recent reserve study instead. Ask yours which review this building needs.' : ''].filter(Boolean),
    asks: /budget/,
    citations: list(budget.citations), pinpoint: budget.pinpoint, sources: RESERVE_TEST_SOURCES,
  };
}

function studyEntry(b, applies, now) {
  const s = b.structural_reserve_study || {};
  const absent = s.status === 'Not in the documents' || !s.status;
  const late = overdue(b, now).study;
  return {
    title: `Structural integrity reserve study: ${late ? 'Overdue' : s.status || 'Not in the documents'}`,
    rows: rows([['Date', s.date],
      ['Ask for', absent || s.status === 'Under way' || s.status === 'Stated as not done'
        ? 'The latest structural integrity reserve study, or a written statement that none has been completed' : '']]),
    text: [s.detail,
      applies === false ? 'From what the documents say about this building, the Florida requirement does not appear to cover it.'
        : `Florida requires one every 10 years for condo and co-op buildings of three or more habitable stories. Owner-run associations that existed on July 1, 2022 had until December 31, 2025, or December 31, 2026 alongside a milestone inspection due by then.${applies === null ? ' The documents do not settle whether this building is covered.' : ''}`,
    ].filter(Boolean),
    asks: /structural integrity|SIRS/i,
    citations: list(s.citations), pinpoint: s.pinpoint, sources: [SIRS_LAW],
  };
}

// "within 365 days of the report" as a date, when the report's own date is
// printed in full. Nothing is guessed from a month or a year alone.
function repairDeadline(i) {
  const start = /^[A-Z][a-z]+\.? \d{1,2}, \d{4}$/.test(String(i.date).trim()) ? Date.parse(`${i.date} UTC`) : NaN;
  if (!(i.repair_within_days > 0) || Number.isNaN(start)) return i.repair_deadline;
  const due = new Date(start + i.repair_within_days * 86400000)
    .toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  return `${due}${i.repair_deadline ? ` (${i.repair_deadline})` : ''}`;
}

function inspectionEntry(b, applies, now) {
  const i = b.inspection || {};
  const florida = b.in_florida === 'Yes';
  const absent = i.status === 'Not in the documents' || !i.status;
  const due = milestoneYear(b);
  const late = overdue(b, now).inspection;
  let law = '';
  if (florida && applies === false) law = 'From what the documents say about this building, the Florida requirement does not appear to cover it.';
  else if (florida) {
    law = 'Florida requires one for condo and co-op buildings of three or more habitable stories by the end of the year they turn 30 (25 in some areas), then every 10 years.'
      + (late ? ' A local building department can extend the date.' : '')
      + (due ? ` Built in ${b.year_built}, this building's first inspection was due no later than the end of ${due} under state law. A county or city can set an earlier date.` : ' The documents do not give the year this building was completed.')
      + (applies === null ? ' The documents do not settle whether this building is covered.' : '');
  }
  // The year of the inspection itself, so one done after its deadline is not
  // left looking punctual.
  const doneIn = Number((String(i.date).match(/\b(?:19|20)\d\d\b/) || [])[0]);
  if (florida && applies !== false && due && doneIn > due) law += ' The inspection in your documents is dated after that.';
  const repairs = i.status === 'Repairs required';
  return {
    title: `${florida ? 'Milestone inspection' : 'Structural inspection'}: ${late ? 'Overdue' : i.status || 'Not in the documents'}`,
    rows: rows([['Date', i.date], ['Repair deadline', repairDeadline(i)],
      ['Ask for', /required$/.test(i.status) && /^(Phase|Repairs)/.test(i.status)
        ? 'The full inspection report, the repair contract, and how the repairs will be paid for'
        : absent || i.status === 'Under way' || i.status === 'Stated as not done' ? 'The latest inspection report, or its summary, and the date the next one is due' : '']]),
    text: [i.detail, law,
      florida && !i.repair_deadline && /^(Phase two|Repairs)/.test(i.status) ? 'After a phase two report, Florida requires repairs to start within 365 days.' : '',
      repairs ? 'Fannie Mae does not accept a project whose inspection shows critical repairs that have not been made, or one with unfunded repairs of more than $10,000 a unit that should be done within 12 months. Ask your lender now whether these repairs count.' : ''].filter(Boolean),
    asks: /inspection/i,
    citations: list(i.citations), pinpoint: i.pinpoint, sources: [florida && MILESTONE_LAW, repairs && INELIGIBLE].filter(Boolean),
  };
}

function reservesEntry(report, pos, figures) {
  const rh = report.reserve_health;
  const units = known((report.risk_signals || {}).unit_count) ? report.risk_signals.unit_count : 0;
  const each = (total) => (units > 0 && total > 0 ? usd(total / units) : '');
  const shortfalls = rows([
    ['Reserve shortfall', figures.reserve_shortfall],
  ].filter(([, v]) => v !== '$0'));
  const perUnit = rows([
    ['Reserve shortfall per unit', figures.reserve_shortfall_per_unit],
    ...(pos.pools.length > 1 ? pos.pools.filter((p) => p.balance !== null && p.fully !== null)
      .map((p) => [`${p.name} shortfall per unit`, each(p.fully - p.balance)]) : []),
    ['Yearly contribution shortfall per unit', figures.contribution_shortfall_per_unit],
    ['Largest job ahead, per unit', figures.largest_job_per_unit],
  ].filter(([, v]) => v !== '$0'));
  const missing = [!units && 'the number of units', pos.percent === null && 'a reserve balance and a fully funded balance'].filter(Boolean);
  return {
    title: 'Reserves and cost per unit',
    rows: rows([
      ['Percent funded', rh.percent_funded], ['Reserve balance', rh.reserve_balance],
      ['Fully funded balance', rh.fully_funded_balance], ...shortfalls, ...rh.pool_rows,
      ['Contributed each year', rh.annual_contribution], ['Study recommends each year', rh.recommended_contribution],
      ['Units', units ? units.toLocaleString('en-US') : ''], ...perUnit,
      ['Not in your documents', missing.join(', or ')],
      ['Ask for', [!units && 'The number of units, and this unit\'s share of common expenses', pos.percent === null && 'The latest reserve study'].filter(Boolean).join('. ')],
    ]),
    text: [rh.assessment, ...rh.notes,
      perUnit.length ? 'Per-unit figures are an equal split, not a bill. The declaration sets your actual share.' : ''].filter(Boolean),
    asks: units ? /reserve study/i : /number of units/i,
    citations: list(rh.citations), sources: [],
  };
}

// What owners could be asked for after a loss. Not a bill, and not scored: the
// insurance_red_flag signal already is.
function deductibleTotal(ins) {
  if (known(ins.deductible_amount) && ins.deductible_amount > 0) return ins.deductible_amount;
  return ins.deductible_percent > 0 && ins.insured_value > 0 ? (ins.insured_value * ins.deductible_percent) / 100 : null;
}

function insuranceEntry(ins, figures) {
  return {
    title: `Insurance deductible${ins.peril ? `: ${ins.peril}` : ''}`,
    rows: rows([
      ['Deductible', ins.deductible_percent > 0 ? `${ins.deductible_percent}%${ins.insured_value > 0 ? ` of ${usd(ins.insured_value)}` : ''}` : ''],
      ['In dollars', figures.deductible_total], ['Per unit', figures.deductible_per_unit],
      ['Deductible before', ins.previous_deductible > 0 ? usd(ins.previous_deductible) : ''],
      ['Ask for', figures.deductible_total ? '' : 'The insurance declarations page, with the insured value'],
    ]),
    text: ['This matters only after a loss of that kind. The association pays this much before insurance does, and owners may be asked for an equal or declared share.'],
    asks: /insurance/i, citations: list(ins.citations), pinpoint: ins.pinpoint, sources: [],
  };
}

function buildChecks(report, pos, figures, now) {
  const b = (report.risk_signals || {}).building || {};
  const florida = b.in_florida === 'Yes';
  const applies = floridaRulesApply(b);
  const entries = [reserveTestEntry(report.reserve_health, pos)];
  if (florida) entries.push(studyEntry(b, applies, now));
  if (florida || !['Not in the documents', undefined].includes((b.inspection || {}).status)) {
    entries.push(inspectionEntry(b, applies, now));
  }
  entries.push(reservesEntry(report, pos, figures));
  const ins = (report.risk_signals || {}).insurance || {};
  if (figures.deductible_total || ins.deductible_percent > 0) entries.push(insuranceEntry(ins, figures));
  if (florida && b.association_type === 'Condominium') {
    entries.push({
      title: 'What a Florida condo seller owes you',
      rows: [],
      text: ['On your written request and at their expense: the association\'s governing and financial documents, any milestone inspection summary, and the latest structural reserve study or a statement that there is none.',
        'You can generally cancel within 7 days of signing and receiving them, not counting weekends and legal holidays. Confirm the date with your agent or attorney.'],
      citations: [], sources: [RESALE_LAW],
    });
  }
  // What a check needs and the model did not already list goes into the message
  // the buyer sends.
  const listed = JSON.stringify(list(report.documents_missing).map((d) => d.document || d));
  const ask = entries.map((e) => [e.asks, (e.rows.find(([label]) => label === 'Ask for') || [])[1]])
    .filter(([covers, text]) => text && !covers.test(listed)).map(([, text]) => text);
  entries.forEach((e) => { delete e.asks; });
  return { ask, title: florida ? 'Florida building checks' : 'Lender and building checks', entries };
}

// ---------------------------------------------------------------------------
// writing the figures into a report
// ---------------------------------------------------------------------------

// Cost less money already set aside, over the units. Returns '' when there is
// nothing to divide. When the documents do not say what reserves can go to the
// cost, the low end uses all of them and the high end none. An assessment
// already announced is what owners owe, so nothing comes off it.
function estimate(risk, units, reserves) {
  if (known(risk.stated_per_unit) && risk.stated_per_unit > 0) {
    return { low: usd(risk.stated_per_unit), high: usd(risk.stated_per_unit), how: 'The documents state this amount.' };
  }
  const costs = [risk.cost_low, risk.cost_high].filter((n) => known(n) && n > 0).sort((a, b) => a - b);
  if (!costs.length || !(units > 0)) return { low: '', high: '', how: '' };
  const funds = known(risk.funds_available) ? risk.funds_available : 0;
  const maybe = !known(risk.funds_available) && reserves > 0 && risk.likelihood !== 'Already announced' ? reserves : 0;
  const low = Math.max(0, costs[0] - funds - maybe);
  const high = Math.max(0, costs[costs.length - 1] - funds);
  if (high === 0) return { low: '', high: '', how: 'The documents show enough money set aside to cover this.' };
  const cost = costs[0] === costs[costs.length - 1] ? usd(costs[0]) : `${usd(costs[0])} to ${usd(costs[costs.length - 1])}`;
  return {
    low: usd(low / units), high: usd(high / units),
    how: `${cost}${funds ? `, less ${usd(funds)} already available` : ''}, divided equally among ${units.toLocaleString('en-US')} units.`
      + (maybe ? ` The low end assumes all ${usd(maybe)} in reserves goes to it and the high end assumes none does, because the documents do not say.` : funds ? '' : ' Nothing is taken off for reserves.'),
  };
}

// The strings the page has always shown, plus the pools and the placeholders.
function reserveStrings(rh, units) {
  const pos = reservePosition(rh);
  const each = (n) => (n !== null && units > 0 ? usd(n / units) : '');
  const shortfall = pos.balance !== null && pos.fully !== null ? Math.max(0, pos.fully - pos.balance) : null;
  const gap = pos.contributed !== null && pos.recommended !== null ? Math.max(0, pos.recommended - pos.contributed) : null;
  rh.percent_funded = pos.percent === null ? '' : pct(pos.percent);
  rh.reserve_balance = orBlank(pos.balance);
  rh.fully_funded_balance = orBlank(pos.fully);
  rh.annual_contribution = orBlank(pos.contributed);
  rh.recommended_contribution = orBlank(pos.recommended);
  rh.pool_rows = pos.pools.length > 1 ? pos.pools.map((p) => [p.name, [
    p.percent === null ? 'percent funded not stated' : `${pct(p.percent)} funded`,
    p.balance !== null && p.fully !== null && `${usd(p.balance)} of ${usd(p.fully)}`].filter(Boolean).join(': ')]) : [];
  rh.weakest_pool = pos.weakest ? { name: pos.weakest.name, percent: pos.weakest.percent } : null;
  rh.notes = [
    pos.derived && 'The documents print no fully funded balance for every pool, so we worked it out from the listed components: each one\'s cost times the share of its life already used.',
    pos.stated !== null && pos.percent !== null && Math.abs(pos.stated - pos.percent) > 1
      && `The documents print ${pct(pos.stated)} funded. The balances they give work out to ${pct(pos.percent)}, which is what we use. The two may be from different dates.`,
    pos.pools.length > 1 && 'These reserves are kept in separate pools. Money in one may not be available for the other, so read each on its own.',
  ].filter(Boolean);
  return {
    pos,
    figures: {
      percent_funded: rh.percent_funded,
      reserve_shortfall: orBlank(shortfall), reserve_shortfall_per_unit: each(shortfall),
      contribution_shortfall: orBlank(gap), contribution_shortfall_per_unit: each(gap),
    },
  };
}

function fillPlaceholders(node, figures) {
  for (const [key, value] of Object.entries(node)) {
    if (key === 'citations' || key === 'pinpoint') continue;
    if (typeof value === 'string') {
      node[key] = value.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => figures[name] || 'an amount these documents do not establish');
    } else if (value && typeof value === 'object') fillPlaceholders(value, figures);
  }
}

// Reports written before pools existed are left exactly as they are.
function applyHoaFigures(report, now = new Date()) {
  const rh = report && report.reserve_health;
  if (!rh || !Array.isArray(rh.pools)) return null;
  const sig = report.risk_signals || {};
  const units = known(sig.unit_count) ? sig.unit_count : 0;
  const { pos, figures } = reserveStrings(rh, units);
  figures.largest_job_per_unit = sig.largest_component_cost > 0 && units ? usd(sig.largest_component_cost / units) : '';

  const deductible = deductibleTotal(sig.insurance || {});
  figures.deductible_total = orBlank(deductible);
  figures.deductible_per_unit = deductible !== null && units ? usd(deductible / units) : '';

  for (const fee of list((report.restrictions || {}).fees_at_closing)) {
    if (fee.months_of_dues > 0 && sig.monthly_dues_per_unit > 0) {
      fee.amount = `${usd(fee.months_of_dues * sig.monthly_dues_per_unit)} (${fee.amount}, at ${usd(sig.monthly_dues_per_unit)} a month)`;
    }
  }

  for (const [key, name] of [['short_term_risk', 'short_term_per_unit'], ['mid_term_risk', 'mid_term_per_unit']]) {
    const risk = report[key];
    if (!risk) continue;
    // One bill that could fall in either period is priced once.
    if (risk.same_bill_as_short_term === true) {
      figures[name] = figures.short_term_per_unit;
      risk.estimated_per_unit_low = risk.estimated_per_unit_high = '';
      risk.citations = [];
      continue;
    }
    const { low, high, how } = estimate(risk, units, pos.balance);
    risk.estimated_per_unit_low = low;
    risk.estimated_per_unit_high = high;
    risk.estimate_basis = how;
    figures[name] = low && high && low !== high ? `${low} to ${high}` : low || high;
  }

  fillPlaceholders(report, figures);
  report.checks = buildChecks(report, pos, figures, now);
  return figures;
}

// Dollar figures in the report that are in neither the sources nor our own
// sums. With no calculator, one of these is a sum the model did in its head.
function untracedFigures(report, sourceText) {
  const amounts = (text) => (String(text).match(/\$\s?\d[\d,]*(?:\.\d+)?/g) || [])
    .map((m) => Number(m.replace(/[$,\s]/g, '')));
  const { checks, reserve_health: rh, short_term_risk: soon, mid_term_risk: later, evidence, risk_score_basis: basis, ...prose } = report;
  const feeSums = list((report.restrictions || {}).fees_at_closing).filter((f) => f.months_of_dues > 0).map((f) => f.amount);
  const allowed = new Set(amounts(`${sourceText} ${JSON.stringify([checks, rh, soon, later, basis, feeSums])}`));
  return [...new Set(amounts(JSON.stringify(prose)))].filter((n) => !allowed.has(n));
}

module.exports = {
  known, usd, pct, object, reserveFields, BUILDING_SCHEMA, INSURANCE_SCHEMA, PLACEHOLDERS, NO_ARITHMETIC,
  reserveStrings, fillPlaceholders, reservePosition, reserveTest, structuralReasons, applyHoaFigures, untracedFigures,
};
