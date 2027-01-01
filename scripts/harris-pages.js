#!/usr/bin/env node
// Turns data/harris-protests.json into the Harris County protest pages: one
// page to look up a ZIP code, one page for each ZIP code, and their sitemap
// lines. The output is plain files, so any host can serve them.
//
// The partner link in data/harris-partner.json is off. When it is on, it comes
// after the free way to file and says beside the link that we are paid. Before
// turning it on, add "Links that may pay us" to privacy-policy.html: the tests
// fail without it. Wording: Maya's partner report, December 30, 2026.
//
// Run: node scripts/harris-pages.js
'use strict';

const fs = require('fs');
const path = require('path');
const { MIN_ZIP, MIN_HOOD } = require('./harris-count');

const ROOT = path.join(__dirname, '..');
const SITE = 'https://www.streamnavigator.ai';
const SLUG = 'harris-county-protest-results';
const GUIDE = '/property-tax-protest-harris-county';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const count = (n) => n.toLocaleString('en-US');
const share = (n, of) => `${Math.round((100 * n) / of)}%`;
const pct = (x) => (x === null ? 'n/a' : `${(100 * x).toFixed(1)}%`);

// The county writes names in capitals. Words with a digit or a slash are its own shorthand.
const nice = (s) => s.replace(/`/g, "'").replace(/\s+/g, ' ').trim().split(' ')
  .map((w) => (/\d/.test(w) ? w : w.replace(/[A-Z][A-Z']*/gi, (p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()))).join(' ');

/** The county's rule: May 15, or the next business day if that is a weekend. */
function deadline(year) {
  const d = new Date(Date.UTC(year, 4, 15));
  while (d.getUTCDay() % 6 === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function shell({ slug, title, desc, body }) {
  const url = `${SITE}/${slug}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}" />
<link rel="canonical" href="${url}" />
<meta property="og:type" content="website">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${SITE}/share.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Newsreader:ital,wght@0,400;0,500;0,600;1,400&family=IBM+Plex+Sans:wght@400;500;600&display=swap" media="print" onload="this.media='all'">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="shortcut icon" href="/favicon.ico">
<link rel="stylesheet" href="/guide.css">
<script src="/navigator-funnel.js" defer></script>
<script src="/harris-lookup.js" defer></script>
</head>
<body>
<header class="nav">
  <div class="inner">
    <a class="brand" href="/">StreamNavigator</a>
  </div>
</header>

<main>
  <div class="wrap">
${body}
  </div>
</main>

<footer>
  <div class="wrap">© 2026 StreamNavigator LLC · <a href="/">Free tools</a> · <a href="/privacy-policy">Privacy</a> · <a href="/terms">Terms</a></div>
</footer>
</body>
</html>
`;
}

const limits = `    <h2>What this doesn’t tell you</h2>
    <ul>
      <li><strong>This is not your chance of winning.</strong> Only homes whose owners chose to protest are counted, and they may have had better reasons to file than others.</li>
      <li><strong>We don’t know why values were cut.</strong> The county’s files don’t show what evidence anyone used, and some owners may have had help that wasn’t recorded.</li>
      <li><strong>A lower market value may not lower your bill.</strong> If you have a homestead exemption, the value you’re taxed on may already be below market value.</li>
      <li><strong>One owner can hold many homes.</strong> A single owner of a condo building or rentals can move a small area’s figures.</li>
    </ul>`;

const howToFile = (year) => `    <h2>If you protest, you can file it yourself</h2>
    <p>The county’s filing instructions we read list no fee. You need the account number and iFile number from your value notice, then you can file at <a href="https://owners.hcad.org">owners.hcad.org</a>. Our <a href="${GUIDE}">guide to protesting in Harris County</a> has each step.</p>
    <p>By the county’s usual rule, the deadline for ${year} values falls on <strong>${deadline(year)}</strong>. If your notice is mailed after April 15, it is 30 days after the date on the notice. <strong>Go by the deadline on your own notice.</strong></p>`;

// The wording comes from the config with the link, because the fee and when we
// are paid differ by partner. The disclosure sits in the same box as the link.
function partnerBlock(partner) {
  if (!partner.enabled) return '';
  const { name, url, offer, disclosure } = partner;
  if (!name || !offer || !disclosure || !/^https:\/\/[^\s"<>]+$/.test(url)) {
    throw new Error('data/harris-partner.json is on but needs a name, an https address, the offer and the disclosure');
  }
  return `
    <div class="panel">
      <p><strong>Don’t want to do it yourself?</strong> ${esc(offer)} You can also file yourself and keep all of the savings.</p>
      <p><a href="${esc(url)}" rel="sponsored nofollow noopener">See ${esc(name)} (paid link)</a></p>
      <p><em>${esc(disclosure)}</em></p>
    </div>`;
}

const source = (data) => `    <p class="muted">Source: our counts from the <a href="https://hcad.org/pdata/pdata-property-downloads.html">Harris Central Appraisal District’s public files</a> dated ${data.filesDated}. We count homes the county classes as single-family, which includes some condos, with a protest result where the county lists the owner, not an agent, as the person who filed. “Lower” means a fall of more than 0.1%. “Typical” is the middle value. This is general information, not legal or tax advice. StreamNavigator is not connected to the appraisal district.</p>`;

function resultsTable(columns) {
  const row = (label, of) => `        <tr><td>${label}</td>${columns.map(([, s]) => `<td>${of(s)}</td>`).join('')}</tr>`;
  return `    <div class="scroll"><table>
      <thead><tr><th>Owner-filed protests</th>${columns.map(([h]) => `<th>${h}</th>`).join('')}</tr></thead>
      <tbody>
${row('Homes', (s) => count(s.homes))}
${row('Ended with a lower market value', (s) => share(s.cut, s.homes))}
${row('Ended with a lower appraised value, the one your tax is based on before exemptions', (s) => share(s.taxedCut, s.homes))}
${row('Typical market value cut, among homes that got one', (s) => pct(s.typicalCut))}
${row('Recorded as a no-show with the value unchanged', (s) => `${count(s.noShow)} (${share(s.noShow, s.homes)})`)}
      </tbody>
    </table></div>`;
}

function hoodTable(z, years) {
  if (!z.hoods.length) {
    return `    <h2>Neighborhoods</h2>
    <p>No neighborhood in ${z.zip} had ${MIN_HOOD} or more owner-filed protests over the two years, so we don’t break this ZIP code down further.</p>`;
  }
  return `    <h2>Neighborhoods in ${z.zip}</h2>
    <p>Both years together, ${years[1]} and ${years[0]}, for the part of each neighborhood in this ZIP code. These are the appraisal district’s own neighborhoods and names, so yours may be listed under another one. A home protested in both years counts twice. We leave out any with fewer than ${MIN_HOOD} owner-filed protests.</p>
    <div class="panel" id="hood-filter" hidden><label for="hood">Find a neighborhood</label><input id="hood" type="search" autocomplete="off"></div>
    <div class="scroll"><table id="hoods">
      <thead><tr><th>Neighborhood</th><th>Protests</th><th>Lower market value</th><th>Typical cut</th><th>No-shows</th></tr></thead>
      <tbody>
${z.hoods.map((h) => `        <tr><td>${esc(nice(h.name) || 'Unnamed')} <span class="muted">${esc(h.code)}</span></td><td>${count(h.homes)}</td><td>${share(h.cut, h.homes)}</td><td>${pct(h.typicalCut)}</td><td>${count(h.noShow)}</td></tr>`).join('\n')}
      </tbody>
    </table></div>`;
}

function zipPage(z, data, partner) {
  const [y, prev] = data.years;
  const s = z.years[y];
  const place = `${nice(z.city)} ${z.zip}`;
  return shell({
    slug: `${SLUG}/${z.zip}`,
    title: `${place} Property Tax Protest Results`,
    desc: `${count(s.homes)} homes in ${z.zip} had an owner-filed protest result in ${y}, and ${share(s.cut, s.homes)} ended with a lower market value. See results by neighborhood.`,
    body: `    <p class="muted"><a href="/${SLUG}">All Harris County ZIP codes</a></p>
    <h1>How property tax protests ended in ${esc(place)}</h1>
    <p class="lede">In ${y}, ${count(s.homes)} homes here had a result from a protest the owner filed. Of those, ${count(s.cut)} (${share(s.cut, s.homes)}) ended with a lower market value. Across Harris County it was ${share(data.county[y].cut, data.county[y].homes)}.</p>
${resultsTable([[`${z.zip}, ${y}`, s], [`${z.zip}, ${prev}`, z.years[prev]], [`Harris County, ${y}`, data.county[y]]])}

${hoodTable(z, data.years)}

${limits}

${howToFile(y + 1)}
${partnerBlock(partner)}
${source(data)}`,
  });
}

function hubPage(data, partner) {
  const [y, prev] = data.years;
  const c = data.county[y];
  return shell({
    slug: SLUG,
    title: 'Harris County Property Tax Protest Results by ZIP Code',
    desc: `Look up how homeowners’ own property tax protests ended in your Harris County ZIP code and neighborhood in ${prev} and ${y}. Free, from public files.`,
    body: `    <h1>How did protests end in your ZIP code?</h1>
    <p class="lede">In ${y}, ${count(c.homes)} Harris County homes had a result from a property tax protest the owner filed. Of those, ${share(c.cut, c.homes)} ended with a lower market value. Look up your area.</p>
    <form class="panel" id="zip-form" hidden>
      <label for="zip">Your ZIP code</label>
      <input id="zip" inputmode="numeric" autocomplete="postal-code" required>
      <button class="btn" type="submit">See results</button>
      <p id="zip-missing" role="alert" hidden>We don’t have a page for that ZIP code. It may be outside Harris County, or it had fewer than ${MIN_ZIP} owner-filed protests in one of the two years.</p>
    </form>

    <h2>Harris County as a whole</h2>
${resultsTable([[y, c], [prev, data.county[prev]]])}

${limits}

${howToFile(y + 1)}
${partnerBlock(partner)}
    <h2>All ZIP codes</h2>
    <p>We only make a page for a ZIP code with at least ${MIN_ZIP} owner-filed protests in each year. Below that, a few homes can swing the figures.</p>
    <div class="scroll"><table id="zips">
      <thead><tr><th>ZIP code</th><th>Homes, ${y}</th><th>Lower market value</th><th>Typical cut</th></tr></thead>
      <tbody>
${data.zips.map((z) => `        <tr><td><a href="/${SLUG}/${z.zip}">${z.zip}</a> ${esc(nice(z.city))}</td><td>${count(z.years[y].homes)}</td><td>${share(z.years[y].cut, z.years[y].homes)}</td><td>${pct(z.years[y].typicalCut)}</td></tr>`).join('\n')}
      </tbody>
    </table></div>
${source(data)}`,
  });
}

/** Every file the lookup is made of, as { path: text }. */
function build(data, partner) {
  const files = { [`${SLUG}.html`]: hubPage(data, partner) };
  for (const z of data.zips) files[`${SLUG}/${z.zip}.html`] = zipPage(z, data, partner);
  return files;
}

function sitemap(xml, data) {
  const line = (slug, priority) => `  <url><loc>${SITE}/${slug}</loc><changefreq>monthly</changefreq><priority>${priority}</priority></url>\n`;
  const lines = line(SLUG, '0.8') + data.zips.map((z) => line(`${SLUG}/${z.zip}`, '0.5')).join('');
  return xml.replace(new RegExp(`.*/${SLUG}.*\n`, 'g'), '').replace(/.*\/privacy-policy<.*\n/, (m) => lines + m);
}

function main() {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const data = JSON.parse(read('data/harris-protests.json'));
  const files = build(data, JSON.parse(read('data/harris-partner.json')));
  fs.rmSync(path.join(ROOT, SLUG), { recursive: true, force: true });
  fs.mkdirSync(path.join(ROOT, SLUG));
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(ROOT, f), text);
  fs.writeFileSync(path.join(ROOT, 'sitemap.xml'), sitemap(read('sitemap.xml'), data));
  console.log(`Wrote ${Object.keys(files).length} pages.`);
}

if (require.main === module) main();
module.exports = { build, sitemap, deadline, SLUG };
