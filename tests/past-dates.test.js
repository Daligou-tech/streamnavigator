// A report written on December 27 told a customer to "act by November 1", and
// a letter about a loan that had closed in April asked for a correction "before
// we close".

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const HOME = require('../navigator-home-savings-engine');
const { buildEmails } = require('../api/_lib/closing-emails');
const { todayRule } = require('../api/_lib/today-rule');

const promo = (today) => HOME.analyze({
  bills: [{ kind: 'internet', provider: 'Xfinity', monthly: 89, promoRate: true, promoEndsOn: '2026-12-01', standardRate: 104 }],
}, { today }).findings.find((f) => f.checkId === 'H2');

test('a promotion that has ended is a call to make now', () => {
  const f = promo('2026-12-27');
  assert.equal(f.actOn, '2026-12-27');
  assert.match(f.step, /^Call now/);
  assert.match(f.why.join(' '), /It ended 1 December 2026/);
});

test('a promotion with months to run still gets a date a month ahead', () => {
  const f = promo('2026-09-10');
  assert.equal(f.actOn, '2026-11-01');
  assert.match(f.step, /about a month before/);
});

test('a letter about a closing in the past asks for a refund, not a change before closing', () => {
  const finding = { checkId: 'X', title: 'Underwriting fee rose', askLender: true, actionability: 'still_changeable_before_closing', charged: 1095, expected: 795, dollarImpact: 300 };
  const past = buildEmails([finding], { closingDate: '2020-04-15' }).lender;
  assert.match(past.body, /refund the difference/);
  assert.doesNotMatch(past.subject + past.body, /before we|before signing|before I sign/);
  const ahead = buildEmails([finding], { closingDate: '2999-04-15' }).lender;
  assert.match(ahead.subject, /before signing/);
  assert.match(ahead.body, /before we close/);
});

test('the prompt carries today\'s date', () => {
  assert.match(todayRule(new Date('2026-12-27T17:00:00Z')), /TODAY IS December 27, 2026/);
});
