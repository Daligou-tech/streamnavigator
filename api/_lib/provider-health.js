'use strict';

// Can the model provider take paid work right now?
//
// provider-outage.js makes a paid report survive a short outage and refunds it
// after 24 hours. That is the right answer for an outage that starts after the
// customer paid. It is the wrong answer for one that was already under way:
// from 2026-09-13 the Anthropic account was out of credit, and every customer
// who paid in that state would have waited a day for a refund of a report we
// knew we could not write. Checking before checkout turns that into a clear
// "not available right now, you have not been charged".
//
// A rejected API key closes it too. On 2026-12-26 the live key was answering
// 401 "invalid x-api-key", and because this only knew about billing, checkout
// was open for reports that could not be written.
//
// Only those two refusals close the gate. Rate limits, overloads and network
// errors are what the retry queue exists for, so they let the sale through, as
// does anything this check does not understand: a broken health check must not
// be able to stop the business taking orders.

const BILLING_PATTERNS = [
  /credit balance is too low/i,
  /\bbilling\b.*\b(limit|hard limit|spend)\b/i,
  /quota (?:exceeded|exhausted)/i,
  /insufficient (?:quota|credit|funds)/i,
];

const { claudeFetch, gatewayBalance, viaGateway } = require('./claude');

const HEALTHY_TTL_MS = 10 * 60 * 1000;
const UNHEALTHY_TTL_MS = 2 * 60 * 1000;
const PROBE_MODEL = 'claude-sonnet-5'; // the model the engines use

let cache = null;
let fetchImpl = (...args) => fetch(...args);

// For tests.
function _setFetch(fn) { fetchImpl = fn; cache = null; }

// The gateway's credit is prepaid and nothing tops it up, so new orders stop
// while enough is left to write the reports already paid for. A balance that
// cannot be read stops them too, but `unverified` keeps it from being emailed
// to the owner as an outage. $3 is about five of the dearest reports measured
// on long documents ($0.58, December 2026).
const RESERVE_USD = 3;

async function creditLeft() {
  try {
    const balance = await gatewayBalance(fetchImpl);
    return balance >= RESERVE_USD ? { ok: true } : { ok: false, reason: 'gateway_low' };
  } catch (err) {
    console.warn(`[provider-health] ${err.message}`);
    return { ok: false, reason: 'gateway_unread', unverified: true };
  }
}

async function probe() {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key && !viaGateway()) return { ok: true, unverified: true };
  try {
    const r = await claudeFetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key || '', 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: PROBE_MODEL, max_tokens: 1, messages: [{ role: 'user', content: 'ok' }] }),
      signal: AbortSignal.timeout(5000),
    }, fetchImpl);
    if (r.ok) return viaGateway() ? creditLeft() : { ok: true };
    if (viaGateway()) {
      console.warn(`[provider-health] gateway refused ${r.status}: ${(await r.text().catch(() => '')).slice(0, 300)}`);
      // 402 is no credit or a spent budget; 403 is a team not cleared to buy
      // this model, which credit also fixes.
      // https://vercel.com/docs/ai-gateway/faq
      if (r.status === 401) return { ok: false, reason: 'gateway_auth' };
      if (r.status === 402 || r.status === 403) return { ok: false, reason: 'gateway_billing' };
      return { ok: true, unverified: true };
    }
    if (r.status === 401) return { ok: false, reason: 'provider_auth' };
    const text = await r.text().catch(() => '');
    if (BILLING_PATTERNS.some((re) => re.test(text))) return { ok: false, reason: 'provider_billing' };
    return { ok: true, unverified: true };
  } catch (err) {
    return { ok: true, unverified: true };
  }
}

// Through the gateway a product takes orders only once a test report of its own
// has come out right there, so a working connection does not open all of them.
const GATEWAY_READY = [];

async function canTakePaidWork(product) {
  if (viaGateway() && !GATEWAY_READY.includes(product)) return { ok: false, reason: 'not_ready' };
  if (cache && Date.now() < cache.until) return cache.result;
  const result = await probe();
  cache = { result, until: Date.now() + (result.ok ? HEALTHY_TTL_MS : UNHEALTHY_TTL_MS) };
  return result;
}

module.exports = { canTakePaidWork, GATEWAY_READY, RESERVE_USD, probe, _setFetch, BILLING_PATTERNS };
