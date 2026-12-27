// Runs navigator-status.html's HOA renderer against a real report shape.
//
// The same reason tests/scorecard-view.test.js exists: a renderer that throws
// leaves the page blank with a clean CI run. `escH is not a function` parsed
// perfectly and still blanked a page. Parsing proves nothing; running does.
//
// It also checks that every field the engine must return reaches both the page
// and the PDF. The questions to send the HOA were sold on /hoa, written by the
// engine and shown nowhere; the PDF had no concerns in it at all. A block that
// is missing looks, from the customer's side, like the engine never looked.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// --- a DOM small enough to read and real enough to assert on ----------------

function makeEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    children: [],
    style: {},
    className: '',
    id: '',
    hidden: false,
    _text: '',
    appendChild(child) { this.children.push(child); return child; },
    insertBefore(child) { this.children.push(child); return child; },
    remove() {},
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
      return child;
    },
    setAttribute() {},
    getAttribute() { return null; },
    addEventListener() {},
    querySelectorAll() { return []; },
    querySelector() { return null; },
    scrollIntoView() {},
    focus() {},
    get textContent() {
      return this._text + this.children.map((c) => c.textContent).join(' ');
    },
    set textContent(v) { this._text = String(v == null ? '' : v); this.children = []; },
    get innerHTML() { return this.textContent; },
    set innerHTML(v) { this._text = ''; this.children = []; if (v) this._text = String(v); },
    get parentNode() { return this._parent || null; },
  };
  const append = el.appendChild.bind(el);
  el.appendChild = (child) => { if (child) child._parent = el; return append(child); };
  const insert = el.insertBefore.bind(el);
  el.insertBefore = (child) => { if (child) child._parent = el; return insert(child); };
  return el;
}

// Every element in the page's markup that carries a `hidden` attribute. The
// stub has to start these hidden or a test asserting "this block stays hidden"
// passes for the wrong reason.
const HIDDEN_IN_MARKUP = new Set([
  'report-view', 'numbers-block', 'hoa-report', 'uncertain-block', 'closing-block', 'fixups-block',
  'report-tag', 'hoa-progress',
]);

function makeDocument() {
  const byId = {};
  return {
    byId,
    getElementById(id) {
      if (!byId[id]) {
        const el = makeEl('div');
        el.id = id;
        el.hidden = HIDDEN_IN_MARKUP.has(id);
        byId[id] = el;
      }
      return byId[id];
    },
    createElement: (tag) => makeEl(tag),
    querySelectorAll: () => [],
    querySelector: () => null,
    addEventListener() {},
    body: makeEl('body'),
  };
}

// --- load the page's inline script ------------------------------------------
//
// The script is one IIFE. Strip the wrapper and hand back the functions under
// test; everything else in it runs as it normally would, which is the point —
// a bootstrap that throws would take the renderer down with it in production
// too.
function loadRenderer(doc) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'navigator-status.html'), 'utf8');
  const blocks = src.match(/<script>([\s\S]*?)<\/script>/g) || [];
  const inline = blocks
    .map((b) => b.replace(/<\/?script[^>]*>/g, ''))
    .filter((b) => b.includes('renderHoaReport'))[0];
  assert.ok(inline, 'could not find the inline script that defines renderHoaReport');

  const body = inline
    .replace(/^\s*\(function\(\)\{/, '')
    .replace(/\}\)\(\);?\s*$/, '');

  // Exported at the TOP, not the bottom. The page's bootstrap returns early
  // when there is no submission in the URL or in storage — which is exactly
  // the state this test runs in — so an export appended after it never runs.
  // Function declarations hoist, so they are already bound here.
  const factory = new Function(
    '__exports',
    'window', 'document', 'location', 'localStorage', 'sessionStorage',
    'setTimeout', 'setInterval', 'clearInterval', 'clearTimeout', 'fetch',
    'navigator', 'console', 'pollNavigatorSubmission', 'getStoredSubmission',
    'showToast', 'storeSubmission', 'URLSearchParams', 'alert', 'hoaReportView',
    '__exports.renderHoaReport = renderHoaReport;\n' + body
  );
  const exported = {};

  const noop = () => {};
  const store = { getItem: () => null, setItem: noop, removeItem: noop };
  factory(
    exported,
    { addEventListener: noop, location: { href: '', search: '' } },
    doc,
    { href: 'http://localhost/navigator-status', search: '' },
    store, store,
    () => 0, () => 0, noop, noop,
    () => Promise.resolve({ ok: false, json: () => Promise.resolve({}) }),
    { userAgent: 'test', clipboard: { writeText: () => Promise.resolve() } },
    { log: noop, warn: noop, error: noop },
    () => Promise.resolve(null),
    () => null,
    noop, noop, URLSearchParams, noop, require('../hoa-report-view')
  );

  assert.equal(typeof exported.renderHoaReport, 'function',
    'the page no longer defines renderHoaReport as a hoisted declaration');
  return exported;
}

// --- a report in the shape the engine now produces --------------------------

function hoaReport(overrides = {}) {
  return Object.assign({
    risk_score: 'High',
    risk_score_basis: 'Scored High because reserves are 23% funded, in the band widely treated as weak.',
    risk_score_computed: true,
    headline: 'Reserves are thin against a roof due in two years',
    headline_tag: 'High risk',
    summary: 'The association is 23% funded.',
    short_term_risk: { likelihood: 'Possible', rationale: 'Nothing announced yet.', estimated_per_unit_low: '', estimated_per_unit_high: '', basis: '', citations: [] },
    mid_term_risk: { likelihood: 'Likely', rationale: 'The roof is due in 2028.', estimated_per_unit_low: '$3,167', estimated_per_unit_high: '$4,767', basis: 'Gap over 120 units.', citations: [] },
    reserve_health: { percent_funded: '23%', reserve_balance: '$412,000', fully_funded_balance: '$1,830,000', annual_contribution: '$84,000', recommended_contribution: '$198,000', assessment: '', citations: [] },
    findings: [
      { concern: 'Reserves are 23% funded', severity: 'High', detail: 'Against a fully funded balance of $1,830,000.', pinpoint: '', citations: [{ document_title: 'Reserve Study', start_page: 4, end_page: 4, cited_text: 'Percent funded: 22.5%' }] },
    ],
    restrictions: {
      leasing: {
        restricted: 'Restricted',
        cap: '25% of units',
        current_status: 'Cap is full; waitlist of 9 owners, about four years',
        minimum_lease_term: '12 months',
        owner_occupancy_requirement: 'One year after purchase',
        short_term_rentals: 'Prohibited',
        detail: 'You could not rent this unit out on purchase, and the waitlist is long.',
        citations: [{ document_title: 'Bylaws', start_page: 14, end_page: 14, cited_text: 'No more than 25% of units may be leased.' }],
      },
      fees_at_closing: [
        { label: 'Capital contribution', amount: '$1,200', payer: 'Buyer', citations: [] },
        { label: 'Transfer fee', amount: '$350', payer: 'Buyer', citations: [] },
      ],
      use_restrictions: [
        { topic: 'Pets', rule: 'Two pets, under 40lb each', citations: [] },
        { topic: 'Parking', rule: 'One assigned space; no commercial vehicles', citations: [] },
      ],
      financeability: {
        concerns: ['Investor concentration at 31%'],
        fha_va_status: 'Not stated in the documents provided',
        detail: 'Investor concentration above 25% can limit conventional financing.',
        citations: [],
      },
    },
    key_numbers: [],
    sections: [],
    missing_or_uncertain: [],
  }, overrides);
}

// --- the tests --------------------------------------------------------------

const zlib = require('node:zlib');
const { REPORT_TOOL } = require('../api/_lib/hoa-engine');
const { applyHoaFigures } = require('../api/_lib/hoa-figures');
const { buildReportPdfBuffer } = require('../api/_lib/pdf-report');
const view = require('../hoa-report-view');

function pageText(report) {
  const doc = makeDocument();
  loadRenderer(doc).renderHoaReport(report);
  assert.equal(doc.getElementById('hoa-report').hidden, false);
  return doc.getElementById('hoa-answer').textContent + ' ' + doc.getElementById('hoa-blocks').textContent;
}

// pdfkit writes text as hex strings inside compressed streams.
async function pdfText(report, meta = {}) {
  const buf = await buildReportPdfBuffer(report, meta);
  let out = '';
  for (let at = buf.indexOf('stream\n'); at !== -1; at = buf.indexOf('stream\n', at + 1)) {
    const end = buf.indexOf('endstream', at);
    let page;
    try { page = zlib.inflateSync(buf.subarray(at + 7, end)).toString('latin1'); } catch (e) { continue; }
    for (const [, array] of page.matchAll(/\[([^\]]*)\] TJ/g)) {
      for (const [, hex] of array.matchAll(/<([0-9a-f]*)>/g)) out += Buffer.from(hex, 'hex').toString('latin1');
      out += ' ';
    }
    at = end;
  }
  return out;
}

// Fills every field the schema requires with its own unique word.
function filled(schema, name, seen) {
  if (schema.enum) return schema.enum[schema.enum.length - 1];
  if (schema.type === 'object') {
    return Object.fromEntries(Object.entries(schema.properties)
      .map(([k, v]) => [k, filled(v, `${name}.${k}`, seen)]));
  }
  if (schema.type === 'array') return [filled(schema.items, name, seen)];
  if (schema.type !== 'string') return schema.type === 'boolean' ? false : -1;
  const word = `marker${seen.length}x`;
  seen.push([name, word]);
  return word;
}

test('every field the engine must return reaches both the page and the PDF', async () => {
  const seen = [];
  const report = filled(REPORT_TOOL.input_schema, 'report', seen);
  report.risk_score = 'High';
  const cite = [{ document_title: 'Bylaws', page_start: 3, page_end: 3, cited_text: 'quoted' }];
  report.findings[0].citations = cite;
  report.restrictions.leasing.citations = cite;
  // The building's own fields are shown where the Florida rules can apply, and
  // each pool by name when there is more than one.
  const { building } = report.risk_signals;
  building.in_florida = 'Yes';
  report.risk_signals.insurance.deductible_percent = 5;
  report.risk_signals.insurance.citations = cite;
  for (const part of [building.inspection, building.structural_reserve_study, report.reserve_health.budget]) part.citations = cite;
  report.reserve_health.pools.push({ name: 'Second pool' });
  applyHoaFigures(report);

  // Shown by the page outside the HOA block, and checked by eye: the headline
  // and its badge. The section emoji has no glyph in the PDF font.
  const elsewhere = ['report.headline', 'report.headline_tag', 'report.sections.icon'];
  const wanted = seen.filter(([name]) => !elsewhere.includes(name));
  assert.ok(wanted.length > 35, `only ${wanted.length} fields were checked`);

  const page = pageText(report);
  const pdf = await pdfText(report);
  const missing = (text) => wanted.filter(([, word]) => !text.includes(word)).map(([name]) => name);
  assert.deepEqual(missing(page), [], 'missing from the page');
  assert.deepEqual(missing(pdf), [], 'missing from the PDF');
});

test('the answer comes first: the bill, the rules, the risks and what to ask', () => {
  const doc = makeDocument();
  loadRenderer(doc).renderHoaReport(hoaReport({
    questions_for_hoa: ['Has the board voted on the roof?'], documents_missing: ['The 2026 minutes'],
  }));
  const text = doc.getElementById('hoa-answer').textContent;
  assert.match(text, /Possible\. No dollar estimate is possible/);
  assert.match(text, /Likely: \$3,167 to \$4,767 per unit \(estimate\)/);
  assert.match(text, /Restricted\. Cap: 25% of units\. Cap is full; waitlist of 9 owners/);
  assert.match(text, /Reserves are 23% funded.*Reserve Study/s);
  assert.match(text, /\$84,000 a year into reserves; the study recommends \$198,000/);
  assert.match(text, /A message asking for the missing documents and answers/);
  const letter = doc.getElementById('hoa-blocks').textContent;
  assert.match(letter, /- The 2026 minutes/);
  assert.match(letter, /- Has the board voted on the roof\?/);
  assert.doesNotMatch(text, /you should (buy|cancel|walk away)/i);
});

test('the first screen lists no missing document as a rule, and the lender concern once', () => {
  const report = hoaReport();
  report.restrictions.leasing.restricted = 'Not addressed in the documents provided';
  const a = view.answer(report);
  assert.ok(!a.rules.some(([label]) => label === 'Renting it out'));
  assert.equal(JSON.stringify(a).split('Investor concentration').length - 1, 1);
});

test('restrictions, fees and financing keep their detail', () => {
  const text = pageText(hoaReport());
  for (const re of [/waitlist of 9 owners/, /12 months/, /Prohibited/, /Capital contribution/, /\$1,200 \(Buyer\)/,
    /\$350/, /under 40lb/, /Investor concentration at 31%/]) assert.match(text, re);
});

test('a concern with no citation is a question, never a listed concern', async () => {
  const report = hoaReport();
  report.findings.push({ concern: 'The lift may be failing', severity: 'High', detail: 'Seen in a photo.', pinpoint: '', citations: [], uncited: true });
  const blocks = view.blocks(report);
  assert.equal(view.answer(report).risks.length, 1);
  assert.ok(!blocks.some((b) => b.id === 'findings'));
  assert.match(blocks.find((b) => b.id === 'unsourced').items[0], /The lift may be failing\. Seen in a photo\./);
  assert.match(await pdfText(report), /The lift may be failing/);
});

test('"Not addressed in the documents provided" still shows: an absence the buyer must know about', () => {
  const report = hoaReport();
  report.restrictions.leasing = { restricted: 'Not addressed in the documents provided', detail: 'The bylaws were not provided.' };
  const text = pageText(report);
  assert.match(text, /Not addressed in the documents provided/);
  assert.match(text, /bylaws were not provided/);
});

test('empty parts of a report leave no empty block behind', () => {
  const ids = view.blocks(hoaReport({ restrictions: null, findings: [], reserve_health: {} })).map((b) => b.id);
  assert.deepEqual(ids, ['summary', 'risk']);
});

test('the cancellation date counts down on the page and not in the PDF', async () => {
  const at = (day) => view.answer(hoaReport(), { cancellationDate: '2027-01-08', today: new Date(2027, 0, day, 23, 30) }).deadline;
  assert.equal(at(5), 'Your cancellation date is Friday, January 8: 3 days left.');
  assert.equal(at(8), 'Your cancellation date is Friday, January 8: today.');
  assert.equal(at(9), 'Your cancellation date, Friday, January 8, has passed.');
  assert.equal(view.answer(hoaReport(), {}).deadline, '');
  const pdf = await pdfText(hoaReport(), { cancellationDate: '2027-01-08' });
  assert.match(pdf, /Your cancellation date: Friday, January 8\./);
});
