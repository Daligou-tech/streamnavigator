// The cost per report decides what we can charge, so the sum is checked.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PRICES, emptyUsage, addUsage } = require('../api/_lib/model-cost');

test('tokens from every call add up, at that model\'s prices', () => {
  let u = emptyUsage('claude-opus-5');
  u = addUsage(u, { input_tokens: 100000, output_tokens: 10000 });
  u = addUsage(u, { input_tokens: 0, output_tokens: 10000, cache_read_input_tokens: 200000, cache_creation_input_tokens: 40000 });
  assert.equal(u.calls, 2);
  assert.equal(u.usd, 1.35); // 0.50 input + 0.50 output + 0.10 read + 0.25 write
});

test('an unpriced model reports no cost rather than a free one', () => {
  assert.equal(addUsage(emptyUsage('something-new'), { input_tokens: 5 }).usd, null);
});

test('the model the HOA engine uses has a price', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'api', '_lib', 'hoa-engine.js'), 'utf8');
  assert.ok(PRICES[/const HOA_MODEL = '([^']+)'/.exec(src)[1]]);
});
