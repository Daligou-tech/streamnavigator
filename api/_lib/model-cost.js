// What a report cost us to write, from the token counts the API returns.
//
// Prices are US dollars per million tokens, read on 2026-12-26 from
// https://platform.claude.com/docs/en/about-claude/pricing. Token counts are
// stored next to the dollar figure, so a price change never makes an old row
// unusable. Code execution container time is billed separately and is not here.
'use strict';

const PRICES = {
  'claude-opus-5': { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  'claude-opus-5-5': { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  'claude-sonnet-5': { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 },
};

function emptyUsage(model) {
  return { model, calls: 0, input: 0, output: 0, cache_write: 0, cache_read: 0, usd: 0 };
}

// Adds one API response's usage to a running total for the same model.
function addUsage(total, usage) {
  const u = usage || {};
  const next = {
    model: total.model,
    calls: total.calls + 1,
    input: total.input + (u.input_tokens || 0),
    output: total.output + (u.output_tokens || 0),
    cache_write: total.cache_write + (u.cache_creation_input_tokens || 0),
    cache_read: total.cache_read + (u.cache_read_input_tokens || 0),
  };
  const p = PRICES[total.model];
  // Unknown price is null, not zero: a free-looking report would be believed.
  next.usd = p
    ? Number(((next.input * p.input + next.output * p.output
      + next.cache_write * p.cacheWrite + next.cache_read * p.cacheRead) / 1e6).toFixed(4))
    : null;
  return next;
}

module.exports = { PRICES, emptyUsage, addUsage };
