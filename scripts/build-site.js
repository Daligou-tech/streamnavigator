#!/usr/bin/env node
// Builds dist/, the site as Netlify serves it: only the files a visitor needs,
// with the redirects and headers from vercel.json so there is one list of each.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'dist');

// What the site still is. The closed tools stay in the repository, unpublished.
const PUBLISHED = [
  'index.html', 'privacy-policy.html', 'terms.html', 'unsubscribe.html',
  'property-tax-protest-harris-county.html', 'harris-county-protest-results.html', 'harris-county-protest-results', 'harris-lookup.js',
  'condo-reserve-requirement.html', 'condo-reserve-requirement.js', 'florida-condo-documents.html', 'reserve-study-guide.html',
  'guide.css', 'navigator-shared.css', 'navigator-funnel.js', 'share.png', 'share-hoa.png',
  'favicon.svg', 'favicon.ico', 'favicon-16.png', 'favicon-32.png', 'apple-touch-icon.png',
  'robots.txt', 'sitemap.xml', 'release.txt', '7114d6b845aa91e4897f9bf7d111705f.txt',
];

const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));

function redirects() {
  const lines = [];
  for (const { source, destination, permanent } of vercel.redirects) {
    // Netlify has no 307 or 308. The ! applies the rule even where a file matches.
    const status = `${permanent ? 301 : 302}!`;
    lines.push(`${source} ${destination} ${status}`, `${source}.html ${destination} ${status}`);
  }
  // A page that shares its name with a folder.
  for (const e of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (e.isDirectory() && fs.existsSync(path.join(ROOT, `${e.name}.html`))) lines.push(`/${e.name} /${e.name}.html 200`);
  }
  return `${lines.join('\n')}\n`;
}

function headers(production) {
  const list = vercel.headers.find((h) => h.source === '/(.*)').headers.map((h) => `  ${h.key}: ${h.value}`);
  // Vercel adds this one by itself.
  list.push('  Strict-Transport-Security: max-age=63072000');
  // Shows which host is answering www: see publish.yml.
  list.push('  X-Host: netlify');
  // Only the real site belongs in search results.
  if (!production) list.push('  X-Robots-Tag: noindex');
  return `/*\n${list.join('\n')}\n`;
}

function build(production = process.env.CONTEXT === 'production') {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT);
  for (const f of PUBLISHED) {
    fs.cpSync(path.join(ROOT, f), path.join(OUT, f), { recursive: true });
  }
  fs.writeFileSync(path.join(OUT, '_redirects'), redirects());
  fs.writeFileSync(path.join(OUT, '_headers'), headers(production));
  return OUT;
}

if (require.main === module) console.log(`Built ${build()}`);
module.exports = { build, PUBLISHED };
