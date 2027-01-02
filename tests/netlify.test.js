// The published copy of the site.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const { build } = require('../scripts/build-site');

test('every address in the sitemap, and every file a page loads, is in the copy', () => {
  const out = build(true);
  const has = (p) => fs.existsSync(path.join(out, p)) || fs.existsSync(path.join(out, `${p}.html`));
  for (const [, url] of read('sitemap.xml').matchAll(/<loc>https:\/\/www\.streamnavigator\.ai\/([^<]*)/g)) {
    assert.ok(url === '' || has(url), url);
  }
  for (const f of ['unsubscribe', 'robots.txt', 'sitemap.xml', 'release.txt']) assert.ok(has(f), f);
  assert.ok(fs.readdirSync(out).some((f) => /^[0-9a-f]{32}\.txt$/.test(f)), 'the IndexNow key');
  assert.match(fs.readFileSync(path.join(out, 'index.html'), 'utf8'), /google-site-verification/);
  for (const page of fs.readdirSync(out).filter((f) => f.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(out, page), 'utf8');
    for (const [, src] of html.matchAll(/<(?:script|link|img)\b[^>]*?(?:src|href)="\/?([^":?#]+\.[a-z]+)"/g)) assert.ok(has(src), `${page}: ${src}`);
  }
  for (const f of ['api', 'docs', 'package.json', 'closing.html', 'dashboard.html', 'streaming.html']) assert.ok(!fs.existsSync(path.join(out, f)), f);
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

test('the copy needs no server: pages call only the two database functions, which the public key may run', () => {
  const out = build(true);
  const sql = read('data/migrations/2027-01-02-public-site-calls.sql');
  const called = new Set();
  for (const f of fs.readdirSync(out).filter((n) => /\.(html|js)$/.test(n))) {
    const code = fs.readFileSync(path.join(out, f), 'utf8');
    assert.doesNotMatch(code, /['"`]\/api\//, f);
    for (const [, name] of code.matchAll(/\/rest\/v1\/rpc\/([a-z_]+)'/g)) called.add(name);
  }
  assert.deepEqual([...called].sort(), ['log_visit', 'unsubscribe']);
  for (const name of called) assert.match(sql, new RegExp(`grant execute [^;]*public\\.${name}\\([^;]* to anon;`));
});
