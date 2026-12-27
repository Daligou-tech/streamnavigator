// Run: node tests/streaming-checkout.test.js
//
// The $19.99/yr plan stopped being sold on 2026-12-27. Nobody new can reach a
// checkout, and the account still on the plan keeps what it paid for.
'use strict';

const fs = require('fs');
const path = require('path');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(`${name}\n    ${err.message.split('\n')[0]}`); }
}
function assert(ok, msg) { if (!ok) throw new Error(msg); }

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const { planFromSubscription } = require('../api/stripe-webhook.js');
const sub = (cents) => ({ items: { data: [{ price: { unit_amount: cents } }] } });

test('the $19.99/yr tier unlocks the household it promises', () => {
  assert(planFromSubscription(sub(1999)) === 'family', `1999 -> ${planFromSubscription(sub(1999))}`);
  assert(/plan !== 'family'/.test(read('api/invite-household-member.js')),
    'household invites no longer gate on family; revisit this test');
});

test('neither streaming page can start a checkout', () => {
  for (const f of ['streaming.html', 'dashboard.html']) {
    const page = read(f);
    assert(!/buy\.stripe\.com|data-stripe-link|#subscribe|\$19\.99|upgrade-annual-link/.test(page), `${f} still sells the plan`);
  }
});

test('the account still on the plan can manage and cancel it', () => {
  assert(/dashboard\.html#billing/.test(read('streaming.html')), 'no billing link on /streaming');
  assert(/billing\.stripe\.com/.test(read('dashboard.html')), 'no billing portal on the dashboard');
});

console.log(`${passed}/${passed + failures.length} passed`);
if (failures.length) { failures.forEach((f) => console.log(`FAIL ${f}`)); process.exit(1); }
