#!/usr/bin/env node
// Tells the search engines that take IndexNow (Bing and others, not Google)
// which pages a deploy changed. Needs no account: the key file in the site root
// is the proof of ownership, and it is public by design.
//
// Run: node scripts/notify-search.js index.html hoa.html ...
//      node scripts/notify-search.js --all
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const HOST = 'www.streamnavigator.ai';

const sitemapUrls = () => (fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8').match(/<loc>[^<]+/g) || [])
  .map((m) => m.slice('<loc>'.length));

// Only pages in the sitemap are ever submitted, so a private page cannot be.
function urlsFor(files) {
  const all = sitemapUrls();
  if (files.includes('--all')) return all;
  const changed = files.map((f) => `https://${HOST}/${f.replace(/\.html$/, '').replace(/^index$/, '')}`);
  return all.filter((u) => changed.includes(u));
}

async function main() {
  const urlList = urlsFor(process.argv.slice(2));
  if (!urlList.length) return console.log('No public page changed.');
  const key = fs.readdirSync(ROOT).find((f) => /^[0-9a-f]{32}\.txt$/.test(f)).replace('.txt', '');
  const res = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host: HOST, key, urlList }),
  });
  console.log(`IndexNow answered ${res.status} for:\n${urlList.join('\n')}`);
  if (!res.ok) process.exit(1);
}

if (require.main === module) main();
module.exports = { urlsFor, sitemapUrls };
