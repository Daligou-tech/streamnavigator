// The Netlify copy of the site: same addresses, and api/ handlers that run there.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const { build } = require('../scripts/build-site');
const context = { deploy: { context: 'production' }, ip: '203.0.113.9' };
const load = (f) => import(path.join(ROOT, 'netlify', f));

test('every address in the sitemap, and every file a page loads, is in the copy', () => {
  const out = build(true);
  const has = (p) => fs.existsSync(path.join(out, p)) || fs.existsSync(path.join(out, `${p}.html`));
  for (const [, url] of read('sitemap.xml').matchAll(/<loc>https:\/\/www\.streamnavigator\.ai\/([^<]*)/g)) {
    assert.ok(url === '' || has(url), url);
  }
  for (const f of ['dashboard', 'unsubscribe', 'robots.txt', 'sitemap.xml', 'release.txt']) assert.ok(has(f), f);
  assert.ok(fs.readdirSync(out).some((f) => /^[0-9a-f]{32}\.txt$/.test(f)), 'the IndexNow key');
  assert.match(fs.readFileSync(path.join(out, 'index.html'), 'utf8'), /google-site-verification/);
  for (const page of fs.readdirSync(out).filter((f) => f.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(out, page), 'utf8');
    for (const [, src] of html.matchAll(/<(?:script|link|img)\b[^>]*?(?:src|href)="\/?([^":?#]+\.[a-z]+)"/g)) assert.ok(has(src), `${page}: ${src}`);
  }
  for (const f of ['api', 'docs', 'package.json', 'closing.html']) assert.ok(!fs.existsSync(path.join(out, f)), f);
});

test('the redirects and headers are the ones in vercel.json', () => {
  const vercel = JSON.parse(read('vercel.json'));
  const out = build(true);
  const redirects = fs.readFileSync(path.join(out, '_redirects'), 'utf8').split('\n');
  for (const r of vercel.redirects) assert.ok(redirects.includes(`${r.source} ${r.destination} ${r.permanent ? 301 : 302}!`), r.source);
  const headers = fs.readFileSync(path.join(out, '_headers'), 'utf8');
  for (const h of vercel.headers[0].headers) assert.ok(headers.includes(`  ${h.key}: ${h.value}\n`), h.key);
  assert.match(headers, /X-Host: netlify/);
  assert.doesNotMatch(headers, /noindex/);
  assert.match(fs.readFileSync(path.join(build(false), '_headers'), 'utf8'), /X-Robots-Tag: noindex/);
});

test('every api address a page in the copy calls is answered', async () => {
  const out = build(true);
  const api = read('netlify/functions/api.mjs');
  for (const f of fs.readdirSync(out).filter((n) => /\.html$|^navigator-funnel\.js$/.test(n))) {
    const code = fs.readFileSync(path.join(out, f), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    for (const [, name] of code.matchAll(/fetch\(['"`]\/api\/([a-z-]+)/g)) assert.ok(api.includes(`api/${name}.js`), `${f}: ${name}`);
  }
  const res = await (await load('functions/api.mjs')).default(new Request('https://x/api/navigator-intake', { method: 'POST' }), context);
  assert.equal(res.status, 404);
});

test('a handler gets the body, the untouched bytes, and an address the caller cannot fake', async () => {
  const { run } = await load('node-handler.mjs');
  const text = '{"a": 1}';
  const request = new Request('https://x/api/y', { method: 'POST', body: text, headers: { 'content-type': 'application/json', 'x-forwarded-for': '1.1.1.1' } });
  const res = await run(async (req, r) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    r.status(201).json({ raw, a: req.body.a, ip: req.headers['x-forwarded-for'], host: req.headers.host });
  }, request, context);
  assert.equal(res.status, 201);
  assert.deepEqual(await res.json(), { raw: text, a: 1, ip: '203.0.113.9', host: 'x' });
});

test('a scheduled job runs only while Netlify serves the site, and a failed one is reported as failed', async (t) => {
  let host = 'netlify';
  t.mock.method(globalThis, 'fetch', async () => new Response('', { headers: host ? { 'x-host': host } : {} }));
  const { job } = await load('node-handler.mjs');
  const check = (req, res) => res.status(req.headers.authorization === `Bearer ${process.env.CRON_SECRET}` ? 200 : 401).json({});
  await job(check)(new Request('https://x/'), context);
  let ran = false;
  host = '';
  await job((req, res) => { ran = true; res.status(200).json({}); })(new Request('https://x/'), context);
  assert.equal(ran, false);
  host = 'netlify';
  await assert.rejects(job((req, res) => res.status(500).json({ ok: false }))(new Request('https://x/'), context), /500/);
});

test('the show check on Vercel stands down once Netlify serves the site', async (t) => {
  const handler = require('../api/refresh-shows');
  const before = { ...process.env };
  t.after(() => { process.env = before; });
  Object.assign(process.env, { VERCEL: '1', CRON_SECRET: 's' });
  delete process.env.SUPABASE_URL;
  const call = async (host) => {
    t.mock.method(globalThis, 'fetch', async () => new Response('', { headers: { 'x-host': host } }));
    let answer;
    const res = { status: (code) => ({ json: (body) => { answer = { code, ...body }; } }) };
    await handler({ headers: { authorization: 'Bearer s' } }, res);
    return answer;
  };
  assert.match((await call('netlify')).skipped, /Netlify/);
  // Past the check, it stops at the missing settings.
  assert.match((await call('')).error, /SUPABASE_URL/);
});

test('the daily jobs run when they do on Vercel', () => {
  const crons = JSON.parse(read('vercel.json')).crons;
  for (const f of fs.readdirSync(path.join(ROOT, 'netlify/functions')).filter((n) => n !== 'api.mjs')) {
    const { schedule } = crons.find((c) => c.path === `/api/${f.replace('.mjs', '')}`);
    assert.ok(read(`netlify/functions/${f}`).includes(`schedule: '${schedule}'`), f);
  }
});
