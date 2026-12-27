'use strict';
// The second reader: what it may say, and that this code does its arithmetic.
const test = require('node:test');
const assert = require('node:assert/strict');
const { reviewDocuments, reviewBlock, mergeFindings, _internal: { calculate, settle } } = require('../api/_lib/document-review');
const { buildRentalEmails } = require('../api/_lib/rental-emails');
const { buildEmails } = require('../api/_lib/closing-emails');
const { buildContractorEmails } = require('../api/_lib/contractor-emails');
const { runInsuranceAudit } = require('../api/_lib/insurance-audit');
const { _setGetToken, claudeFetch } = require('../api/_lib/claude');

const finding = (over) => ({
  title: 'You were charged 10% instead of 8%, {over} too much', explanation: 'Section 4(a) says 8%. From May you paid {rate}.',
  importance: 'high', amount_id: 'over', action: 'Ask for {over} back.', recipient: 'manager',
  ask: 'Section 4(a) sets the fee at 8%. Please credit {over}.', quotes: [{ document: 'Agreement, page 2', text: 'eight percent (8%)' }], ...over,
});
const raw = (over) => ({
  answer: 'Yes, you are being overcharged by {over}.',
  calculations: [{ id: 'over', expression: '(647.50+535)-0.08*(6475+5350)', unit: 'usd' }, { id: 'rate', expression: '647.50/6475*100', unit: 'percent' }],
  findings: [finding()], cautions: [], ...over,
});

test('arithmetic is done here, and anything else is refused', () => {
  assert.equal(calculate('(647.50+535)-0.08*(6475+5350)'), 236.5);
  assert.equal(calculate('-3 + 2 * 4'), 5);
  assert.equal(calculate('$1,419.33 - 17 * 61.71').toFixed(2), '370.26');
  for (const bad of ['', '2*(3', '1/0', 'process.exit()', '2**3', '1 2', '1..2']) assert.equal(calculate(bad), null, bad);
});

test('figures replace their placeholders, with or without a unit typed beside them', () => {
  const r = settle(raw({ findings: [finding({ explanation: 'You paid ${over} at {rate}%.' })] }));
  assert.equal(r.answer, 'Yes, you are being overcharged by $236.50.');
  assert.equal(r.findings[0].basis, 'You paid $236.50 at 10%.');
  assert.equal(r.findings[0].dollarImpact, 236.5);
});

test('a finding with no quote or no workable figure is left out', () => {
  const r = settle(raw({ findings: [finding({ quotes: [] }), finding({ title: 'Costs {nothing}' }), finding({ title: 'Kept' })] }));
  assert.deepEqual(r.findings.map((f) => f.title), ['Kept']);
});

test('a problem the audit already has at the same figure is not told twice', () => {
  const found = [{ title: 'known', dollarImpact: 236.5 }, { title: 'other', dollarImpact: 900 }];
  const r = settle(raw({ findings: [finding({ repeats: 'known' }), finding({ repeats: 'other', title: 'kept' }), finding({ title: 'new' })] }), found);
  assert.deepEqual(r.findings.map((f) => f.title), ['kept', 'new']);

  const unpriced = [{ title: 'rate went up', dollarImpact: null }];
  const priced = settle(raw({ findings: [finding({ repeats: 'rate went up', title: 'priced' })] }), unpriced);
  assert.deepEqual(mergeFindings(unpriced, priced).map((f) => f.title), ['priced']);
});

test('high findings lead, and only a question can be explained away', () => {
  const review = settle(raw({ findings: [finding({ title: 'small', importance: 'normal' }), finding({ title: 'big' })], cautions: [{ finding: 'soft', what_the_documents_say: 'x' }, { finding: 'hard', what_the_documents_say: 'x' }, { finding: 'asked', what_the_documents_say: 'x' }] }));
  const audited = [{ title: 'soft', dollarImpact: null }, { title: 'hard', dollarImpact: 300 }, { title: 'asked', dollarImpact: 500, severity: 'requires_documentation' }];
  assert.deepEqual(mergeFindings(audited, review).map((f) => f.title), ['big', 'hard', 'small']);
  assert.match(reviewBlock(review), /overcharged by \$236\.50/);
});

test('an unfinished review is tried once more and then fails the report', async () => {
  let calls = 0;
  const stopped = async () => { calls += 1; return { ok: true, json: async () => ({ stop_reason: 'max_tokens', content: [] }) }; };
  await assert.rejects(reviewDocuments('k', [], { found: [], recipients: ['manager'] }, stopped), /did not finish/);
  assert.equal(calls, 2);
});

test('letters carry the ask written for the recipient, and only to that recipient', () => {
  const [f] = settle(raw()).findings;
  const rental = buildRentalEmails([{ ...f, askManager: true }], {});
  assert.match(rental.manager.body, /Section 4\(a\) sets the fee at 8%\. Please credit \$236\.50\./);
  assert.doesNotMatch(rental.manager.body, /a year|You were charged/);
  assert.equal(rental.servicer, null);
  assert.match(buildEmails([{ ...f, askLender: true }], {}).lender.body, /Please credit \$236\.50/);
  const quotes = [{ label: 'A' }, { label: 'B' }];
  const sent = buildContractorEmails([{ ...f, severity: 'found_by_reading', quote: 'A' }, { ...f, letterAsk: '', severity: 'found_by_reading' }], { quotes });
  assert.deepEqual(sent.map((e) => [e.quote, e.pointCount]), [['A', 1]]);
});

test('the gateway is given the review model under its own spelling', async () => {
  process.env.CLAUDE_VIA = 'gateway';
  _setGetToken(async () => 't');
  let sent;
  try {
    await claudeFetch('u', { headers: {}, body: '{"model":"claude-opus-5-5"}' }, async (_, init) => { sent = JSON.parse(init.body); });
  } finally { delete process.env.CLAUDE_VIA; }
  assert.equal(sent.model, 'anthropic/claude-opus-5.5');
});

test('insurance: a new edition is not a dropped form, and 5% more cover does not justify 22.6% more premium', () => {
  const policy = (premium, dwelling, forms) => ({ premium_total: premium, coverages: [{ category: 'dwelling', label: 'A', limit: dwelling }], deductibles: [], discounts_applied: [], exclusions_endorsements: forms.map((label) => ({ label, kind: 'endorsement' })) });
  const { findings } = runInsuranceAudit({
    renewal: policy(3291, 432600, ['HO 00 03 03 22 Special Form']),
    prior_policy: policy(2684, 412000, ['HO 00 03 05 11 Special Form', 'HO 04 20 05 11 Additional Amount']),
  });
  assert.deepEqual(findings.map((f) => f.checkId), ['ENDORSEMENT_DROPPED', 'FORM_EDITION_CHANGED', 'PREMIUM_ROSE_MORE_THAN_COVERAGE']);
  assert.match(findings[0].title, /HO 04 20/);
  assert.match(findings[2].title, /22\.6% while your limits rose 5\.0%/);
});
