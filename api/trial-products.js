'use strict';
// Preview-only: runs every product's real order path with invented customers,
// against a database that exists only in memory. Never merge.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const mailKey = process.env.RESEND_API_KEY; // only the one test alert below may use it
delete process.env.RESEND_API_KEY; // no emails
process.env.ANTHROPIC_API_KEY ||= 'unused-in-gateway-mode';

const supa = require('./_lib/supabaseAdmin');
const realAdmin = supa.getSupabaseAdmin;
const rows = new Map(); const files = new Map(); const reports = new Map();
const fake = {
  from(table) {
    let op = 'select'; let payload; const eq = {};
    const run = () => {
      const ok = (data) => ({ data, error: null, count: 0 });
      if (op === 'insert') {
        if (table === 'navigator_submissions') {
          const row = { id: randomUUID(), access_token: randomUUID(), status: 'paid', created_at: new Date().toISOString(), generation_attempts: 0, ...payload, status: 'paid' };
          rows.set(row.id, row); return ok({ ...row });
        }
        if (payload.report_json) reports.set(payload.submission_id, payload.report_json);
        return ok(payload);
      }
      const row = table === 'navigator_submissions' ? rows.get(eq.id) : null;
      if (op === 'update') { if (row) Object.assign(row, payload); return ok(row ? { ...row } : null); }
      return ok(row ? structuredClone(row) : (chain.one ? null : []));
    };
    const chain = new Proxy({}, { get(t, k) {
      if (k === 'one') return t.one;
      if (k === 'then') return (a, b) => Promise.resolve().then(run).then(a, b);
      return (...args) => {
        if (k === 'insert' || k === 'update' || k === 'upsert') { op = k === 'upsert' ? 'insert' : k; payload = structuredClone(args[0]); }
        if (k === 'eq') eq[args[0]] = args[1];
        if (k === 'single' || k === 'maybeSingle') t.one = true;
        return chain;
      };
    } });
    return chain;
  },
  storage: { from: () => ({
    upload: async (p, b) => { files.set(p, Buffer.from(b)); return { data: {}, error: null }; },
    download: async (p) => (files.has(p) ? { data: new Blob([files.get(p)]), error: null } : { data: null, error: new Error('missing') }),
    remove: async () => ({ error: null }), list: async () => ({ data: [], error: null }),
  }) },
};
supa.getSupabaseAdmin = () => fake; // before the engines take their reference

const { GATEWAY_READY } = require('./_lib/provider-health');
const { gatewayBalance, claudeFetch } = require('./_lib/claude');
const intake = require('./navigator-intake');
const closingCheck = require('./closing-scorecard');
const { buildReportPdfBuffer } = require('./_lib/pdf-report');
const { toGenericReportShape } = require('./_lib/contractor-report-view');
const { generateNavigatorReport } = require('./_lib/navigator-engine');
const { generateContractorReport } = require('./_lib/contractor-engine');
const { generatePurchaseReport } = require('./_lib/purchase-engine');
GATEWAY_READY.push(...supa.ALLOWED_PRODUCTS);

const doc = (name) => ({ name: path.basename(name), type: 'application/pdf', dataBase64: fs.readFileSync(path.join(process.cwd(), 'trial-docs', name)).toString('base64') });
const ORDERS = {
  closing: async () => ({ files: [doc('closing-disclosure.pdf'), doc('loan-estimate.pdf')], property_type: 'single_family', provider_list: 'yes', transaction_type: 'purchase' }),
  insurance: async () => ({ formData: { category: 'Home' }, files: [doc('insurance-renewal-notice.pdf'), doc('insurance-prior-policy.pdf')] }),
  'home-savings': async () => ({ files: [doc('xfinity-internet-sept-2026.pdf'), doc('verizon-wireless-sept-2026.pdf')], formData: { bills: [
    { kind: 'internet', provider: 'Xfinity', monthly: 75, equipmentRental: false }, { kind: 'mobile', provider: 'Verizon', monthly: 120 }] } }),
  'property-tax': async () => ({ formData: { address: '123 Main St, Springfield, IL', new_assessed_value: 360000, prior_assessed_value: 300000, physical_changes: false, factual_errors: true, tax_rate_pct: 2.1,
    description: 'The notice says 2,450 sq ft and 4 bedrooms. The house is 2,050 sq ft with 3 bedrooms. My appeal deadline is 30 days from the notice date, January 5, 2027. My neighbor got a new roof and thinks that raised my value.',
    comparables: [{ address: '119 Main St', assessed_value: 298000 }, { address: '131 Main St', assessed_value: 305000 }, { address: '140 Oak Ln', assessed_value: 372000 }, { address: '127 Main St', assessed_value: 310000 }] } }),
  subscriptions: async () => ({ formData: { description: 'Card statement was a mess, these are what I found.', lines: [
    { name: 'Hulu', price: 18.99, period: 'monthly', lastUsed: 'never', wouldMiss: 'not-at-all', usedBy: 'just-me', status: 'active' },
    { name: 'Netflix', price: 19.99, period: 'monthly', lastUsed: 'this-week', wouldMiss: 'a-lot', usedBy: 'someone-else-too', status: 'active' },
    { name: 'Adobe Creative Cloud', price: 59.99, period: 'monthly', lastUsed: '6-plus-months', wouldMiss: 'a-bit', usedBy: 'just-me', status: 'active', holdsData: true },
    { name: 'iCloud 2TB', price: 9.99, period: 'monthly', lastUsed: 'never', wouldMiss: 'a-bit', usedBy: 'someone-else-too', status: 'active', holdsData: true },
    { name: 'Gym', price: 44, period: 'monthly', lastUsed: '6-plus-months', wouldMiss: 'not-at-all', usedBy: 'just-me', status: 'active' },
    { name: 'NYT', price: 4, period: 'monthly', lastUsed: 'this-month', wouldMiss: 'a-bit', usedBy: 'just-me', status: 'active', promoRate: true },
    { name: 'Amazon Prime', price: 139, period: 'annual', lastUsed: 'this-week', wouldMiss: 'a-lot', usedBy: 'someone-else-too', status: 'active', renewalDate: '2027-02-10', prepaid: true },
    { name: 'Peacock', price: 10.99, period: 'monthly', lastUsed: '2-3-months', wouldMiss: 'a-bit', usedBy: 'just-me', status: 'active' }] } }),
  'government-money': async () => ({ formData: { state: 'IL', tenure: 'own', householdSize: 4, incomeBand: '50-75k', taxLiability: 'yes', actionsDone: ['heat-pump', 'insulation'], actionsWhen: { 'heat-pump': '2025-10', insulation: '2026-03' }, events: ['paid-childcare', 'turned-65'], description: 'Father, 66, lives with us. Heat pump installed October 2025, $11,400. Attic insulation March 2026, $2,900. Daycare $9,600 a year.' } }),
  'home-maintenance': async () => ({ formData: { category: 'HVAC', system_age_years: 14, symptoms: ['declining_performance'], repair_quote: 1900, replacement_quote: 11200, already_repaired_before: true, description: 'Compressor contactor and a coil leak. Tech said R-22 is illegal so I must replace it this week. Two repairs in the last 3 years.' } }),
  landlord: async () => ({ formData: { properties: [
    { label: 'Ravenna duplex', city: 'Seattle', state: 'WA', year_built: '1924', units: '2', registered: 'no', child_under_six: 'yes', lead_disclosure_on_file: 'no', deposit_held: 'commingled', lease_ends: '2027-03-31', planned_work: 'replacing original windows in April' },
    { label: 'Condo', city: 'Philadelphia', state: 'PA', year_built: '1999', units: '1', registered: 'yes', registration_expires: '2027-01-31', child_under_six: 'yes', lead_disclosure_on_file: 'no', deposit_held: 'separate', lease_ends: '2027-06-30' },
    { label: 'Cedar St house', city: 'Boise', state: 'ID', year_built: '1971', units: '1', deposit_held: 'none' }] } }),
  buying: async () => ({ formData: { category: 'appliance', item_description: 'LG 33-inch French door refrigerator', price_value: '2400', financing: 'cash', ownership_years: '8', location: '30301', timeline: 'this_month', size_constraints: '33-inch opening', configuration: 'French door', must_have_features: 'ice maker, counter depth' } }),
  contractor: async () => ({ formData: { state: 'CA', home_sqft: 1850, quoted_at_home: 'yes', category: 'HVAC', description: 'Replace the AC. The salesperson came to the house.' }, files: [doc('comfort-kings-proposal.pdf'), doc('valley-air-estimate.pdf')] }),
  rental: async () => ({ formData: { description: 'Fourplex, managed. Cash flow keeps shrinking.' }, files: [doc('owner-statement.pdf'), doc('maintenance-log.pdf'), doc('mortgage-and-insurance.pdf')] }),
};
// Longer documents with hidden traps: used when the run id starts with "l".
const LONG = {
  closing: async () => ({ files: ['closing-disclosure-2027-01-08', 'loan-estimate-2026-12-02', 'loan-estimate-revised-2026-12-15', 'purchase-contract-addendum'].map(long), property_type: 'single_family', provider_list: 'yes', transaction_type: 'purchase' }),
  insurance: async () => ({ formData: { category: 'Home' }, files: ['okafor-renewal-packet-2027', 'okafor-policy-2026'].map(long) }),
  contractor: async () => ({ formData: { state: 'CA', home_sqft: 2050, quoted_at_home: 'yes', category: 'Roofing', description: 'Whole roof, one existing layer. Which one should I pick? Bayline says going over the old roof is fine.' }, files: ['1-summit-ridge-proposal', '2-bayline-estimate', '3-ortega-and-daughters-bid'].map(long) }),
  rental: async () => ({ formData: { description: 'Six units, managed. I feel like the manager is charging me more than they should but I cannot prove it.' }, files: ['buckeye-owner-packet-dec25-nov26', 'management-agreement', 'mortgage-statement-dec-2026'].map(long) }),
};
const long = (n) => doc(`long/${n}.pdf`);
const orderFor = (product, id) => (String(id).startsWith('l') && LONG[product] ? LONG : ORDERS)[product]();
const ENGINE = { contractor: generateContractorReport, buying: generatePurchaseReport };

async function call(handler, body) {
  let status = 200; let sent;
  const res = { status(c) { status = c; return res; }, json(b) { sent = b; return res; }, setHeader() {}, end() {} };
  await handler({ method: 'POST', headers: { 'x-forwarded-for': '192.0.2.1' }, body, query: {}, socket: {} }, res);
  if (status !== 200) throw new Error(`intake ${status}: ${JSON.stringify(sent)}`);
  return sent;
}

async function run(product, id0) {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const t = Date.now(); const r = await realFetch(url, init);
    if (String(url).includes('ai-gateway') && String(url).endsWith('/messages')) {
      const b = await r.clone().json().catch(() => ({}));
      const u = b.usage || {};
      calls.push({ model: b.model, status: r.status, ms: Date.now() - t, stop: b.stop_reason, in: u.input_tokens, out: u.output_tokens, cache_read: u.cache_read_input_tokens, cache_write: u.cache_creation_input_tokens, tools: u.server_tool_use, output: (b.content || []).filter((c) => c.type === 'tool_use').map((c) => JSON.stringify(c.input)).join('\n').slice(0, 60000), error: r.ok ? undefined : JSON.stringify(b).slice(0, 500) });
    }
    return r;
  };
  const out = { product, before: await gatewayBalance() };
  const t0 = Date.now();
  try {
    const order = await orderFor(product, id0);
    const placed = await call(product === 'closing' ? closingCheck : intake, { product, email: product === 'closing' ? '' : 'trial@internal.invalid', ...order });
    out.scorecard = placed.scorecard; out.message = placed.error_message;
    out.intake_s = Math.round((Date.now() - t0) / 1000);
    const id = placed.id;
    rows.get(id).status = 'paid';
    try {
      // Buying works in steps; in production the page and a cron call it again.
      for (let i = 0; i < 6 && !reports.has(id) && rows.get(id).status !== 'failed'; i++) await (ENGINE[product] || generateNavigatorReport)(id);
    } finally { const { file_paths, form_data, ...row } = rows.get(id); out.row = row; }
    out.report = reports.get(id);
  } catch (err) { out.error = String(err.stack).slice(0, 3000); }
  globalThis.fetch = realFetch;
  out.seconds = Math.round((Date.now() - t0) / 1000);
  out.calls = calls;
  await new Promise((r) => setTimeout(r, 5000));
  out.after = await gatewayBalance();
  return out;
}

// The control: the same model, the same inputs, none of our instructions.
const PROMPT = "I'm about to make a decision based on these documents. What should I know, what's wrong, what will it cost me, and what should I do?";
async function chat(product, id) {
  const { files: docs = [], ...rest } = await orderFor(product, id);
  const before = await gatewayBalance(); const t0 = Date.now();
  const r = await claudeFetch('https://api.anthropic.com/v1/messages', { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': 'unused', 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 12000, messages: [{ role: 'user', content: [
      ...docs.map((d) => ({ type: 'document', title: d.name, source: { type: 'base64', media_type: 'application/pdf', data: d.dataBase64 } })),
      { type: 'text', text: `${JSON.stringify(rest, null, 1)}\n\n${PROMPT}` }] }] }) });
  const b = await r.json();
  return { product, before, status: r.status, seconds: Math.round((Date.now() - t0) / 1000), usage: b.usage, stop: b.stop_reason, model: b.model, answer: (b.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n'), error: r.ok ? undefined : b };
}

const at = (name, id) => `ops/gateway-trial/${name}-${id}.json`;
const bodyOf = (o) => [JSON.stringify(o), { contentType: 'application/json', cacheControl: '0' }];
module.exports = async function handler(req, res) {
  const { start, result, id = '1', balance, bundle } = req.query;
  if (process.env.VERCEL_ENV !== 'preview' || !/^[a-z0-9]{1,10}$/.test(id)) return res.status(404).end();
  const bucket = realAdmin().storage.from('navigator-uploads');
  if (req.query.alert === 'once') { // one test alert to our own mailbox, once
    const { error } = await bucket.upload('ops/gateway-trial/alert-2.json', ...bodyOf({ at: new Date().toISOString() }));
    if (error) return res.status(200).json({ refused: error.message });
    if (!mailKey) return res.status(200).json({ keyPresent: false, fromPresent: !!process.env.RESEND_FROM_EMAIL });
    const real = globalThis.fetch; let reply = null;
    globalThis.fetch = async (...a) => { const r = await real(...a); if (String(a[0]).includes('api.resend.com')) reply = { status: r.status, body: await r.clone().text() }; return r; };
    process.env.RESEND_API_KEY = mailKey;
    try { await require('./_lib/alerts').sendFailureAlert({ submissionId: 'TEST-2', product: 'none', error: 'Test alert, no action needed' }); }
    finally { delete process.env.RESEND_API_KEY; globalThis.fetch = real; }
    let state = null;
    try {
      await new Promise((r) => setTimeout(r, 8000));
      const g = await real(`https://api.resend.com/emails/${JSON.parse(reply.body).id}`, { headers: { Authorization: `Bearer ${mailKey}` } });
      const b = await g.json(); state = { status: g.status, last_event: b.last_event, message: b.message };
    } catch (e) { state = e.message; }
    return res.status(200).json({ fromDomain: String(process.env.RESEND_FROM_EMAIL || '').split('@').pop(), reply, state });
  }
  if (balance) return res.status(200).json({ balance: await gatewayBalance().catch((e) => e.message) });
  if (Object.hasOwn(ORDERS, result || '')) {
    const { data, error } = await bucket.download(at(result, id));
    if (error) return res.status(200).json({ error: 'nothing yet' });
    const o = JSON.parse(await data.text());
    return res.status(200).json(o);
  }
  if (Object.hasOwn(ORDERS, bundle || '')) { // padded, so that the reader saves it as a file
    const get = async (n) => { const { data } = await bucket.download(at(n, id)); return data ? JSON.parse(await data.text()) : null; };
    const o = await get(bundle);
    const shaped = o && o.report && (bundle === 'contractor' ? toGenericReportShape(o.report) : o.report);
    const pdfFile = shaped ? (await buildReportPdfBuffer(shaped, { generatedAt: 'December 27, 2026' })).toString('base64') : null;
    return res.status(200).json({ run: o, chat: await get(`chat-${bundle}`), order: { ...(await orderFor(bundle, id)), files: undefined }, commit: process.env.VERCEL_GIT_COMMIT_SHA, pdf: pdfFile, pad: '.'.repeat(400000) });
  }
  const plain = String(start || '').replace(/^chat-/, '');
  if (!Object.hasOwn(ORDERS, plain)) return res.status(404).end();
  const { error } = await bucket.upload(at(start, id), ...bodyOf({ running: true, since: new Date().toISOString() }));
  if (error) return res.status(200).json({ refused: error.message });
  globalThis[Symbol.for('@vercel/request-context')].get().waitUntil((async () => {
    const out = await (plain === start ? run(start, id) : chat(plain, id)).catch((err) => ({ error: String(err.stack).slice(0, 3000) }));
    const [t, o] = bodyOf(out);
    const { error: e } = await bucket.upload(at(start, id), t, { ...o, upsert: true });
    console.log(`[trial] ${start} finished`, e ? e.message : '');
  })());
  return res.status(202).json({ started: start });
};
module.exports._test = { run, call, ORDERS, rows, files };
