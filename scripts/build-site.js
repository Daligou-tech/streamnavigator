#!/usr/bin/env node
// Builds dist/, the site as Netlify serves it: only the files a visitor needs,
// with the redirects and headers from vercel.json so there is one list of each.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'dist');

// Pages for reading a bought report. Nobody outside the company ever bought one.
const RETIRED = ['/navigator-status', '/contractor-report'];

const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));

function redirects() {
  const all = [...vercel.redirects, ...RETIRED.map((source) => ({ source, destination: '/' }))];
  const lines = [];
  for (const { source, destination, permanent } of all) {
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
  // Shows which host is answering www: see netlify/node-handler.mjs and publish.yml.
  list.push('  X-Host: netlify');
  // Only the real site belongs in search results.
  if (!production) list.push('  X-Robots-Tag: noindex');
  return `/*\n${list.join('\n')}\n`;
}

function build(production = process.env.CONTEXT === 'production') {
  const gone = new Set([...vercel.redirects.map((r) => r.source), ...RETIRED].map((s) => `${s.slice(1)}.html`));
  const files = fs.readdirSync(ROOT, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(html|css|js|png|ico|svg|txt|xml)$/.test(e.name) && !gone.has(e.name))
    .map((e) => e.name);

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT);
  for (const f of [...files, 'harris-county-protest-results']) {
    fs.cpSync(path.join(ROOT, f), path.join(OUT, f), { recursive: true });
  }
  fs.writeFileSync(path.join(OUT, '_redirects'), redirects());
  fs.writeFileSync(path.join(OUT, '_headers'), headers(production));
  return OUT;
}

if (require.main === module) console.log(`Built ${build()}`);
module.exports = { build };
