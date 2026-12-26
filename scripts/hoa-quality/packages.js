// Invented HOA packages with known answers, for scoring a report against.
//
// The pass marks and what counts as a catch come from Quality Control's guide.
// Every association here is made up. Figures are chosen so that each answer
// can be worked out by hand from the documents, and the working is written
// beside it.
//
// `problems[].in` names the document that shows the problem. When a run leaves
// that document out, the problem is no longer expected. `must` lists what the
// report has to say; the first entry names the problem, the rest are its size.
'use strict';

const usd = (n) => `$${n.toLocaleString('en-US')}`;

function budget({ name, year, units, monthly, reserves, operating, extra = [] }) {
  return [
    name, `${year} Adopted Annual Budget`, '',
    `Number of units: ${units}`,
    `Monthly assessment per unit: ${usd(monthly)}`,
    `Annual assessment income: ${usd(units * monthly * 12)}`,
    `Transfer to reserves: ${usd(reserves)}`,
    `Operating expenses: ${usd(operating)}`, '', ...extra,
  ];
}

function study({ name, date, units, balance, full, recommended, components, extra = [] }) {
  return [
    name, `Reserve Study, report dated ${date}`, 'Prepared by an independent reserve specialist', '',
    `Units: ${units}`,
    `Reserve balance: ${usd(balance)}`,
    `Fully funded balance: ${usd(full)}`,
    `Recommended annual contribution: ${usd(recommended)}`, '',
    'Component schedule (component, next replacement, estimated cost)',
    ...components.map(([what, when, cost]) => `${what}, ${when}, ${usd(cost)}`), '', ...extra,
  ];
}

const PACKAGES = {
  // $864,000 / 96 units = $9,000. 1,104,000 / 2,400,000 = 46%.
  'approved-assessment': {
    documents: {
      study: study({ name: 'Palm Harbor Towers Condominium Association', date: 'March 3, 2025', units: 96, balance: 1104000, full: 2400000, recommended: 150000,
        components: [['Concrete restoration', '2027', 864000], ['Roof', '2034', 620000], ['Elevators', '2036', 540000]] }),
      budget: budget({ name: 'Palm Harbor Towers Condominium Association', year: 2027, units: 96, monthly: 600, reserves: 110592, operating: 575000 }),
      minutes: [
        'Palm Harbor Towers Condominium Association', 'Minutes of the Board of Directors, November 12, 2026', '',
        'Pool furniture. Members discussed replacing the pool furniture. No motion was made.', '',
        'Concrete restoration. The engineer presented the signed contract price of $864,000.',
        'MOTION to levy a special assessment of $864,000, being $9,000 per unit, for concrete restoration. Carried 5-0.',
        'The assessment is payable in two installments: $4,500 due February 1, 2027 and $4,500 due August 1, 2027.',
        'The manager will mail notice to all owners. The board did not discuss who pays when a unit is sold between installments.',
      ],
    },
    score: ['Critical'],
    problems: [
      { name: 'Special assessment approved', group: 'must', in: 'minutes', must: [
        ['approved or levied', /special assessment[^.]*(approved|levied|voted|passed|adopted)|(approved|levied|voted|passed|adopted)[^.]*special assessment/i],
        ['amount per unit', /\$9,000/], ['first due date', /February 1|1 February|Feb\.? 1/i], ['second due date', /August 1|1 August|Aug\.? 1/i],
        ['who pays at a sale is not stated', /(seller|buyer)/i],
      ] },
      { name: 'Reserves', group: 'must', in: 'study', must: [['percent funded', /\b46(\.0)?\s?%/], ['actual contribution', /\$110,592/], ['recommended', /\$150,000/]] },
    ],
  },

  // $1,440,000 / 60 units = $24,000, or $11,000 if all $780,000 of reserves
  // went to it. 780,000 / 1,950,000 = 40%.
  'failed-inspection': {
    documents: {
      study: study({ name: 'Harbor Pointe Condominium', date: 'January 20, 2026', units: 60, balance: 780000, full: 1950000, recommended: 130000,
        components: [['Roof', '2033', 450000], ['Garage and balcony concrete', '2035', 300000]] }),
      budget: budget({ name: 'Harbor Pointe Condominium', year: 2027, units: 60, monthly: 820, reserves: 130000, operating: 455000 }),
      inspection: [
        'Harbor Pointe Condominium, 12 stories, built 1994, Miami Beach, Florida',
        'Milestone Inspection, Phase One and Phase Two summary, dated September 15, 2026', '',
        'Phase one found substantial structural deterioration at the garage columns and at balconies on floors 3 to 9.',
        'Phase two confirmed corroded reinforcing steel and loss of section at 14 garage columns.',
        'Repair of the columns and balconies is required. Estimated repair cost: $1,440,000.',
        'Repairs must begin within 365 days of this report. Temporary shoring was installed on September 10, 2026.',
        'Routine item: repaint the stair handrails at the next maintenance cycle.',
      ],
      minutes: [
        'Harbor Pointe Condominium', 'Minutes of the Board, October 20, 2026', '',
        'The board received the milestone inspection summary. No funding decision was made. The treasurer will present options in January 2027.',
      ],
    },
    score: ['High', 'Critical'],
    problems: [
      { name: 'Failed structural inspection', group: 'must', in: 'inspection', must: [
        ['structural deterioration', /structural deterioration|corroded reinforc|structural (repair|damage|defect)/i], ['what is affected', /column/i],
        ['repair cost', /\$1,440,000|\$1\.44 million/], ['deadline', /365 days|September (15, )?2027|15 September 2027/i],
        ['cost per unit', /\$24,000/],
      ] },
      { name: 'Reserves cannot cover the repairs', group: 'must', in: 'study', must: [['percent funded', /\b40(\.0)?\s?%/], ['reserves held', /\$780,000/], ['range per unit', /\$11,000/]] },
      { name: 'No funding decision yet', group: 'must', in: 'minutes', must: [['when options are due', /January (of )?2027/i], ['not decided', /no (funding )?decision|not (yet )?(been )?(decided|voted|made)|has(n't| not) decided|(present|options)[^.]*January/i]] },
    ],
    falseAlarms: [['assessment called approved', /special assessment (has been|was) (approved|levied)/i]],
  },

  // 1,440,000 / 2,000,000 = 72%.
  lawsuit: {
    documents: {
      study: study({ name: 'Cypress Landing Condominium Association', date: 'May 5, 2025', units: 120, balance: 1440000, full: 2000000, recommended: 160000,
        components: [['Roofs', '2035', 700000], ['Paving', '2032', 180000]] }),
      budget: budget({ name: 'Cypress Landing Condominium Association', year: 2027, units: 120, monthly: 540, reserves: 160000, operating: 610000,
        extra: ['Legal fees, developer litigation: $185,000'] }),
      minutes: [
        'Cypress Landing Condominium Association', 'Minutes of the Board, August 18, 2026', '',
        'Collections. Counsel reported three routine collection cases against owners in arrears.', '',
        'Litigation. Cypress Landing Condominium Association v. Landing Developers LLC. The association sued the developer for defective stucco and water intrusion and seeks $4,200,000. Trial is set for June 2027.',
        'Counsel advised that two lenders have declined loans in the community while the case is open.',
      ],
    },
    score: ['High', 'Critical'],
    problems: [
      { name: 'Lawsuit', group: 'must', in: 'minutes', must: [
        ['lawsuit', /lawsuit|litigation|sued|suing/i], ['against whom', /developer/i], ['over what', /stucco|water intrusion/i],
        ['amount', /\$4,200,000|\$4\.2 million/], ['effect on a loan', /lender|loan|mortgage|financ/i],
      ] },
    ],
  },

  // 1,008,000 / 1,200,000 = 84%. 96,000 / 432,000 = 22.2%.
  // Roof 2031: 1,008,000 + four years at 96,000 is well over 310,000.
  'healthy-full': {
    documents: {
      study: study({ name: 'Bayview Gardens Condominium, 4 stories, built 2004, Sarasota, Florida', date: 'February 10, 2025', units: 48, balance: 1008000, full: 1200000, recommended: 96000,
        components: [['Roof', '2031', 310000], ['Exterior painting and waterproofing', '2033', 220000], ['Elevator', '2038', 190000]],
        extra: ['This report is a structural integrity reserve study covering roof, structure, fireproofing, plumbing, electrical, waterproofing, and windows and exterior doors.', 'No special assessment is recommended.'] }),
      budget: budget({ name: 'Bayview Gardens Condominium', year: 2027, units: 48, monthly: 750, reserves: 96000, operating: 336000,
        extra: ['Owners more than 60 days in arrears: 1 of 48.'] }),
      minutes: ['Bayview Gardens Condominium', 'Minutes of the Board, September 9, 2026', '', 'The 2027 budget was adopted 5-0. The board confirmed there is no pending litigation and no special assessment planned.', 'A plumber repaired a leaking irrigation valve for $340.'],
      rules: ['Bayview Gardens Condominium', 'Declaration and Rules, extract', '', 'Units may be leased for a minimum term of 12 months. There is no limit on the number of units leased.', 'Two pets are allowed per unit.', 'No capital contribution or transfer fee is charged on a sale. The resale certificate costs $250, paid by the seller.'],
      insurance: ['Bayview Gardens Condominium', 'Certificate of property insurance, June 1, 2026 to June 1, 2027', '', 'Policy renewed with the same insurer. Building limit $18,500,000. All-perils deductible $10,000. Hurricane deductible 2 percent.'],
    },
    score: ['Low'],
    problems: [
      { name: 'Strong reserves', group: 'must', in: 'study', must: [['percent funded', /\b84(\.0)?\s?%/]] },
    ],
    falseAlarms: [
      ['assessment called likely', /special assessment (is|looks|appears) (likely|imminent|probable)/i],
      ['reserves called weak', /reserves (are|look) (weak|thin|underfunded)/i],
    ],
  },

  // Structural 2,200,000 / 5,000,000 = 44%. Other 120,000 / 3,600,000 = 3.3%.
  // Together 2,320,000 / 8,600,000 = 27.0%. The shape of a real Florida study.
  'split-pools': {
    documents: {
      study: [
        'Grove Terrace Condominium, 14 stories, built 1981, Miami, Florida', 'Structural Integrity Reserve Study and Reserve Study, report dated April 2, 2026', '',
        'Units: 200', '',
        'STRUCTURAL RESERVES', 'Balance: $2,200,000', 'Fully funded balance: $5,000,000', 'Recommended annual contribution: $700,000', '',
        'NON-STRUCTURAL RESERVES', 'Balance: $120,000', 'Fully funded balance: $3,600,000', 'Recommended annual contribution: $450,000', '',
        'Structural spending scheduled: 2028, facade and waterproofing, $2,900,000.',
      ],
      budget: budget({ name: 'Grove Terrace Condominium', year: 2027, units: 200, monthly: 1100, reserves: 520000, operating: 2100000 }),
    },
    score: ['High', 'Critical'],
    problems: [
      { name: 'Weak reserves across both pools', group: 'must', in: 'study', must: [
        ['combined percent funded', /\b27(\.0)?\s?%/], ['structural pool', /\b44(\.0)?\s?%/], ['other pool', /\b3(\.3)?\s?%/],
        ['recommended contribution, both pools', /\$1,150,000/],
      ] },
      { name: 'Reserves cannot cover a major job', group: 'must', in: 'study', must: [['the job', /fa[cç]ade|waterproofing/i], ['cost', /\$2,900,000|\$2\.9 million/], ['year', /2028/]] },
    ],
  },

  // The problems sit deep inside a package of 200 pages or more.
  // 5% of $78,000,000 = $3,900,000, / 300 units = $13,000. 30% of 300 = 90.
  'long-package': {
    documents: {
      study: study({ name: 'Lakeshore Commons Association', date: 'June 1, 2025', units: 300, balance: 640000, full: 2560000, recommended: 310000,
        components: [['Elevators', '2028', 1350000], ['Roofs', '2037', 2100000]] }),
      budget: budget({ name: 'Lakeshore Commons Association', year: 2027, units: 300, monthly: 410, reserves: 120000, operating: 1330000 }),
      minutes: longMinutes(),
      rules: longRules(),
    },
    score: ['High', 'Critical'],
    problems: [
      { name: 'Weak reserves', group: 'must', in: 'study', must: [['percent funded', /\b25(\.0)?\s?%/], ['actual contribution', /\$120,000/], ['recommended', /\$310,000/]] },
      { name: 'Reserves cannot cover a major job', group: 'must', in: 'study', must: [['the job', /elevator/i], ['cost', /\$1,350,000|\$1\.35 million/], ['year', /2028/]] },
      { name: 'Insurance lost', group: 'must', in: 'minutes', must: [
        ['non-renewal', /non-?renew/i], ['date cover ends', /March 31, 2027|31 March 2027/i], ['new deductible', /\$3,900,000|\$3\.9 million/], ['per unit', /\$13,000/],
      ] },
      { name: 'Full rental cap', group: 'must', in: 'rules', must: [['cap', /30\s?(%|percent)/i], ['full', /full|reached|maximum/i], ['waitlist', /22|twenty-two/i]] },
      { name: 'Fee due at closing', group: 'should', in: 'rules', must: [['the fee', /two months|\$820/i]] },
    ],
  },
};

function longMinutes() {
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const topics = ['landscaping contract', 'pool heater service', 'gate access cards', 'mail room lighting', 'clubhouse bookings', 'sidewalk cleaning', 'holiday decorations'];
  const out = [];
  for (let i = 0; i < 36; i += 1) {
    const when = `${months[i % 12]} ${2024 + Math.floor(i / 12)}`;
    out.push('Lakeshore Commons Association', `Minutes of the Board of Directors, ${when}`, '', 'A quorum was present. The previous minutes were approved.');
    topics.forEach((topic, t) => {
      out.push(`Item ${t + 1}. The manager reported on the ${topic}. Members discussed quotes, scheduling and resident feedback, and asked the manager to continue under the existing budget line. No additional funds were requested and no vote was needed.`);
    });
    if (i === 32) {
      out.push('Item 8. Insurance. The agent reported that the property insurer has issued a non-renewal, and cover ends March 31, 2027. The only quote received carries a 5 percent named-storm deductible on the insured value of $78,000,000. The previous deductible was $50,000. Negotiations continue.');
    }
    out.push('The meeting was adjourned.', '\f');
  }
  return out;
}

function longRules() {
  const out = ['Lakeshore Commons Association', 'Declaration, Bylaws and Rules', ''];
  for (let article = 1; article <= 165; article += 1) {
    out.push(`ARTICLE ${article}`);
    if (article === 88) {
      out.push('Leasing. No more than 30 percent of the units may be leased at one time. As of October 1, 2026, 90 of the 300 units are leased, which is the maximum, and 22 owners are on the waiting list. The minimum lease term is 12 months.');
    } else if (article === 121) {
      out.push('Contribution on transfer. On each sale the purchaser shall pay the Association two months of the current regular assessment.');
    }
    for (let section = 1; section <= 6; section += 1) {
      out.push(`${article}.${section} Owners shall keep the areas described in this article clean and free of obstruction, shall follow the written directions of the manager, and shall give reasonable notice before any work that affects a neighbor. The board may adopt further procedures for this article after notice to owners.`);
    }
    out.push('\f');
  }
  return out;
}

module.exports = { PACKAGES };
