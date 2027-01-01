#!/usr/bin/env node
'use strict';

/**
 * quality-check.js — checks the LIVE site from outside, as a customer meets it.
 *
 * Every other check in this repo reads files or stubs the network. This one
 * asks production, because production has broken while the suite was green: a
 * dead payment link for six days, and report generation down for three months.
 *
 *   node scripts/quality-check.js pages   every page loads, runs without script
 *                                         errors, links to things that exist, and
 *                                         shows the price and checkout link it should
 *   node scripts/quality-check.js hoa     runs the free HOA check on two documents
 *                                         with known answers and marks the result
 *
 * Exit codes: 0 = working, 1 = a problem, 2 = the HOA check is closed on purpose
 * (the site said 503 because the model provider is unavailable, and it sends its
 * own alert for that).
 *
 * SITE_URL overrides the site. Run by .github/workflows/quality-check.yml.
 *
 * Never places an order and never opens a Stripe checkout: opening a payment
 * link creates a checkout session, which would pollute the sales figures.
 * Whether Stripe charges what the page says is check-prices.js's job.
 */

const fs = require('fs');
const path = require('path');
const { extractDisplayedPrices, visibleBodyText } = require('./check-prices');

const ROOT = path.resolve(__dirname, '..');
const SITE = (process.env.SITE_URL || 'https://www.streamnavigator.ai').replace(/\/$/, '');
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'prices.config.json'), 'utf8'));

// .invalid can never be a real mailbox, and test-submissions.js marks the row is_test.
const TEST_EMAIL = 'quality-check@internal.invalid';

// The $19.99/year plan is no longer sold, so no page has to carry its link.
const STREAMING_LINK = '9B68wP7cgbaA4W81BuabK0n';

// Reached from other pages, so not in the sitemap.
const EXTRA_PAGES = ['/dashboard', '/navigator-status', '/contractor-report'];

const dollars = (text) => (String(text || '').match(/\$\s*[\d,]+(?:\.\d+)?/g) || [])
  .map((m) => Number(m.replace(/[$,\s]/g, '')));
const near = (text, value, tolerance = 1) => dollars(text).some((n) => Math.abs(n - value) <= tolerance);

const sitemapPages = () => (fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8').match(/<loc>[^<]+/g) || [])
  .map((l) => new URL(l.slice(5)).pathname);

// ---------- pages ----------

/** Same-site paths a page links to or loads, and the payment links it carries. */
function linksIn(html, pagePath) {
  const markup = html.replace(/<!--[\s\S]*?-->/g, '');
  const local = new Set();
  // Only real tags: the scripts on these pages build markup from strings, and
  // href="' + url + '" inside one is not a link.
  const tags = markup.replace(/(<script\b[^>]*>)[\s\S]*?<\/script>/gi, '$1');
  for (const [, ref] of tags.matchAll(/\s(?:href|src)="([^"#][^"]*)"/g)) {
    const url = new URL(ref, SITE + pagePath);
    if (url.hostname.replace(/^www\./, '') === new URL(SITE).hostname.replace(/^www\./, '')) {
      local.add(url.pathname);
    }
  }
  const stripe = new Set([...markup.matchAll(/buy\.stripe\.com\/([A-Za-z0-9]+)/g)]
    .map((m) => m[1]).filter((id) => !/^x+$/.test(id)));
  return { local: [...local], stripe: [...stripe] };
}

/** Compares one live page with prices.config.json. Returns a list of problems. */
function priceProblems(pagePath, html, config = CONFIG) {
  const problems = [];
  const { stripe } = linksIn(html, pagePath);
  const known = new Set(Object.values(config.pages).map((p) => p.stripeLinkId).concat(STREAMING_LINK));
  for (const id of stripe) {
    if (!known.has(id)) problems.push(`carries an unknown payment link (${id})`);
  }

  const spec = config.pages[`${pagePath.slice(1)}.html`];
  if (spec) {
    const shown = extractDisplayedPrices(html);
    if (!shown.includes(spec.expectedPriceCents)) {
      problems.push(`shows ${shown.map((c) => `$${c / 100}`).join(', ') || 'no price'}, expected $${spec.expectedPriceCents / 100}`);
    }
    if (!spec.checkoutPage && !stripe.includes(spec.stripeLinkId)) problems.push('has lost its checkout link');
  }
  // check-prices.js does not read this page's button, and it is where the free
  // check turns into a sale.
  if (pagePath === '/hoa-scorecard') {
    const hoa = config.pages['hoa.html'];
    if (!stripe.includes(hoa.stripeLinkId)) problems.push('has lost its checkout link');
    if (!near(visibleBodyText(html), hoa.expectedPriceCents / 100, 0)) problems.push(`does not show $${hoa.expectedPriceCents / 100}`);
  }
  if (pagePath === '/closing-scorecard' && !stripe.includes(config.pages['closing.html'].stripeLinkId)) {
    problems.push('has lost its checkout link');
  }
  return problems;
}

// One retry after a pause, so a single dropped connection is not an alert.
async function get(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (r.status < 500 || attempt === 2) return { status: r.status, url: r.url, text: await r.text() };
    } catch (err) {
      if (attempt === 2) return { status: 0, text: '' };
    }
    await new Promise((r) => { setTimeout(r, 10000); });
  }
}

async function post(pathname, body, timeoutMs = 30000) {
  const r = await fetch(SITE + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}

/** Runs fn over items a few at a time and returns the results in order. */
async function eachOf(items, fn, size = 5) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(fn)));
  return out;
}

/** Opens each page in Chrome and reports uncaught script errors. */
async function scriptErrors(pages) {
  const { chromium } = require('playwright'); // installed by the workflow
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const found = await eachOf(pages, async (p) => {
      const page = await browser.newPage();
      const errors = new Set();
      page.on('pageerror', (e) => errors.add(`script error: ${String(e.message).split('\n')[0]}`));
      // Our own visits must not reach the API: no rows, no visitor counts.
      await page.route('**/api/**', (route) => route.fulfill({ json: { ok: true } }));
      try {
        await page.goto(SITE + p, { waitUntil: 'load', timeout: 30000 });
        await page.waitForTimeout(500);
      } catch (err) {
        errors.add('did not finish loading in a browser');
      }
      await page.close();
      return [...errors].map((e) => `${p}: ${e}`);
    });
    return found.flat();
  } finally {
    await browser.close();
  }
}

/** Pages we took down must send people on, with or without a slash on the end. */
async function retiredPageProblems() {
  const { redirects } = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const paths = redirects.flatMap((r) => [r.source, `${r.source}/`].map((from) => ({ from, to: r.destination })));
  const answers = await eachOf(paths, ({ from }) => get(SITE + from));
  return paths.flatMap(({ from, to }, i) => (answers[i].status === 200 && new URL(answers[i].url).pathname === to
    ? [] : [`${from}: should lead to ${to}, got ${answers[i].url || 'no answer'} (${answers[i].status})`]));
}

async function checkPages() {
  const pages = sitemapPages().concat(EXTRA_PAGES);
  const problems = [];
  const linked = new Map();

  const loaded = await eachOf(pages, (p) => get(SITE + p));
  pages.forEach((p, i) => {
    const { status, text } = loaded[i];
    if (status !== 200) { problems.push(`${p}: did not load (${status || 'no answer'})`); return; }
    problems.push(...priceProblems(p, text).map((x) => `${p}: ${x}`));
    for (const l of linksIn(text, p).local) if (!pages.includes(l) && !linked.has(l)) linked.set(l, p);
  });
  const targets = [...linked.keys()];
  const answers = await eachOf(targets, (l) => get(SITE + l));
  targets.forEach((l, i) => {
    const { status } = answers[i];
    if (status !== 200) problems.push(`${linked.get(l)}: links to ${l}, which did not load (${status || 'no answer'})`);
  });
  problems.push(...await retiredPageProblems());
  problems.push(...await scriptErrors(pages));

  // An empty form writes no row, and the answer says whether orders are open:
  // 400 = open and validating, 503 = closed because reports can't be written,
  // 404 = a host that no longer takes orders at all (netlify/functions/api.mjs).
  try {
    const intake = await post('/api/navigator-intake', { product: 'home-maintenance', formData: {} });
    if (intake.status === 503) console.log('Orders are closed: the site says reports are temporarily unavailable.');
    else if (intake.status !== 400 && intake.status !== 404) problems.push(`order form: an empty order got ${intake.status}, expected 400`);
    if (intake.status !== 404) {
      const upload = await post('/api/navigator-upload-url', {
        product: 'hoa', filename: 'quality-check.pdf', contentType: 'application/pdf', size: 1000,
      });
      if (!upload.json.ok || !upload.json.signedUrl) problems.push(`uploads: the site did not accept a PDF (${upload.status})`);
    }
  } catch (err) {
    problems.push('order form or uploads: the server did not answer');
  }
  return { problems };
}

// ---------- the free HOA check ----------

/**
 * Marks a scorecard against the documents in hoa-staging-smoke.js, whose
 * answers are known: 25% funded, $96,000 of a recommended $198,000 a year, and
 * a $940,000 roof across 88 units.
 */
function scorecardProblems(s) {
  const problems = [];
  const expect = (ok, what, got) => { if (!ok) problems.push(`${what}, got "${got || 'nothing'}"`); };
  expect(Math.abs(parseFloat(s.percent_funded) - 25) <= 0.5, 'percent funded should be 25%', s.percent_funded);
  expect(s.band === 'Weak', 'band should be Weak', s.band);
  expect(near(s.reserve_balance, 412500), 'reserve balance should be $412,500', s.reserve_balance);
  expect(near(s.annual_contribution, 96000), 'annual contribution should be $96,000', s.annual_contribution);
  expect(near(s.recommended_contribution, 198000), 'recommended contribution should be $198,000', s.recommended_contribution);
  expect(near(s.funding_gap, 102000), 'funding gap should state $102,000', s.funding_gap);
  const project = s.largest_project || {};
  expect(/roof/i.test(project.name), 'largest project should be the roof', project.name);
  expect(near(project.per_unit, 940000 / 88, 5), 'roof cost per unit should be about $10,682', project.per_unit);
  return problems;
}

async function checkHoa() {
  const { DOCS, makePdf, uploadOne } = require('./hoa-staging-smoke');
  const uploadedPaths = [];
  for (const d of DOCS) uploadedPaths.push(await uploadOne(d.name, await makePdf(d.lines), SITE));
  const { status, json } = await post('/api/hoa-scorecard', { email: TEST_EMAIL, uploadedPaths }, 600000);
  if (status === 503) return { problems: [], closed: true };
  if (status !== 200 || !json.ok) return { problems: [`the free check failed (${status}): ${json.error || 'no message'}`] };
  console.log(JSON.stringify(json.scorecard, null, 2));
  return { problems: scorecardProblems(json.scorecard || {}) };
}

// ---------- main ----------

async function main() {
  const check = { pages: checkPages, hoa: checkHoa }[process.argv[2]];
  if (!check) throw new Error('usage: quality-check.js pages|hoa');
  const { problems, closed } = await check().catch((err) => ({ problems: [`the check could not finish: ${err.message}`] }));

  if (problems.length) {
    console.error(`${problems.length} problem(s) on ${SITE}:\n${problems.map((p) => `  ${p}`).join('\n')}`);
    process.exitCode = 1;
  } else if (closed) {
    console.log('Not checked: the site says the free check is temporarily unavailable.');
    process.exitCode = 2;
  } else {
    console.log(`All good on ${SITE}.`);
  }
}

if (require.main === module) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}

module.exports = { linksIn, priceProblems, scorecardProblems };
