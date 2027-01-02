// What a search engine reads on each public page. /closing shipped with no
// canonical address and every title led with an internal product name, and
// nothing noticed. A new page gets the same checks by being added to the sitemap.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { urlsFor, sitemapUrls } = require('../scripts/notify-search');

const ROOT = path.join(__dirname, '..');
const SITE = 'https://www.streamnavigator.ai';
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const fileFor = (url) => (url.slice(SITE.length + 1) || 'index') + '.html';
const isNoindex = (html) => /<meta name="robots" content="noindex/.test(html);
const LEGAL = ['privacy-policy.html', 'terms.html'];
const { PUBLISHED } = require('../scripts/build-site');

const pages = sitemapUrls().map((url) => ({ url, file: fileFor(url), html: read(fileFor(url)) }));
const attr = (html, re) => (html.match(re) || [])[1];
const titleOf = (html) => attr(html, /<title>([^<]*)<\/title>/);
const descOf = (html) => attr(html, /<meta name="description" content="([^"]*)"/);

// A closed page stays in the repository and is not published.
test('every published page is in the sitemap or marked noindex, never both', () => {
  const listed = pages.map((p) => p.file);
  assert.equal(new Set(listed).size, listed.length, 'duplicate sitemap line');
  for (const file of PUBLISHED.filter((f) => f.endsWith('.html'))) {
    assert.notEqual(listed.includes(file), isNoindex(read(file)), `${file}: list it in sitemap.xml or mark it noindex`);
  }
});

test('noindex pages are not blocked in robots.txt, or the noindex is never read', () => {
  const blocked = [...read('robots.txt').matchAll(/^Disallow: (\S+)/gm)].map((m) => m[1]);
  assert.deepEqual(blocked, ['/api/']);
});

test('titles and descriptions are unique', () => {
  for (const of of [titleOf, descOf]) {
    const all = pages.map((p) => of(p.html));
    assert.deepEqual(all.filter((v, i) => all.indexOf(v) !== i), []);
  }
});

for (const { url, file, html } of pages) {
  test(`${file} has working search tags`, () => {
    assert.equal(attr(html, /<link rel="canonical" href="([^"]*)"/), url);
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'one h1');
    for (const block of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) JSON.parse(block[1]);
    if (LEGAL.includes(file)) return;

    const title = titleOf(html);
    const desc = descOf(html);
    assert.ok(title.length <= 65, `title is ${title.length} characters`);
    assert.ok(desc.length >= 70 && desc.length <= 170, `description is ${desc.length} characters`);
    assert.equal(attr(html, /<meta property="og:url" content="([^"]*)"/), url);
    assert.ok(attr(html, /<meta property="og:title" content="([^"]*)"/));
    const image = attr(html, /<meta property="og:image" content="([^"]*)"/);
    assert.ok(image && fs.existsSync(path.join(ROOT, image.slice(SITE.length + 1))), 'share image exists');
  });
}

test('every public page is linked from another one', () => {
  for (const { url, file } of pages) {
    const href = `href="${url.slice(SITE.length)}"`;
    assert.ok(pages.some((p) => p.file !== file && p.html.includes(href)), `nothing links to ${file}`);
  }
});

test('only public pages are submitted to search engines', () => {
  assert.deepEqual(urlsFor(['hoa.html', 'streaming.html', 'terms.html', 'index.html']), [`${SITE}/`, `${SITE}/terms`]);
});
