// The Harris County protest lookup. The pages must match the counts they were
// built from, leave out small areas, put the free way to file first, and a bad
// county download must not get past the checks.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tally, problems, MIN_ZIP, MIN_HOOD } = require('../scripts/harris-count');
const { build, sitemap, deadline, SLUG } = require('../scripts/harris-pages');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const data = JSON.parse(read('data/harris-protests.json'));
const partner = JSON.parse(read('data/harris-partner.json'));
const clone = (x) => JSON.parse(JSON.stringify(x));

test('the pages and sitemap are exactly what the counts produce', () => {
  const files = build(data, partner);
  for (const [f, text] of Object.entries(files)) assert.equal(read(f), text, `${f}: run node scripts/harris-pages.js`);
  assert.equal(fs.readdirSync(path.join(ROOT, SLUG)).length, data.zips.length);
  assert.equal(sitemap(read('sitemap.xml'), data), read('sitemap.xml'));
});

test('no small area is published, and nothing about a single home', () => {
  for (const z of data.zips) {
    for (const y of data.years) assert.ok(z.years[y].homes >= MIN_ZIP, `${z.zip} ${y}`);
    for (const h of z.hoods) assert.ok(h.homes >= MIN_HOOD, `${z.zip} ${h.code}`);
  }
  assert.doesNotMatch(JSON.stringify(data), /"(acct|owner|address|mail\w*)"/i);
});

const home = (zip, hood, cut = 0, noShow = false) => ({ zip, hood, cut, taxedCut: 0, noShow, city: 'HOUSTON' });
const homes = (n, ...args) => Array.from({ length: n }, () => home(...args));

test('counting: thresholds, shares and the middle cut', () => {
  const y1 = [...homes(60, '77001', 'A', 0.1), ...homes(40, '77001', 'B', 0, true), ...homes(99, '77002', 'C', 0.2)];
  const y0 = [...homes(50, '77001', 'A', 0.0005), ...homes(50, '77001', 'A', 0.04), ...homes(500, '77002', 'C')];
  const t = tally({ 2025: y0, 2026: y1 }, new Map([['A', 'ALPHA']]));
  assert.deepEqual(t.years, [2026, 2025]);
  assert.deepEqual(t.zips.map((z) => z.zip), ['77001'], '77002 has 99 homes in one year');
  assert.deepEqual(t.zips[0].years[2026], { homes: 100, cut: 60, taxedCut: 0, noShow: 40, typicalCut: 0.1 });
  assert.equal(t.zips[0].years[2025].cut, 50, 'a 0.05% fall is not a cut');
  assert.deepEqual(t.zips[0].hoods.map((h) => [h.code, h.name, h.homes]), [['A', 'ALPHA', 160]], 'B has 40 homes');
});

test('the live counts pass the checks, and a broken file does not', () => {
  assert.deepEqual(problems(data, data), []);
  const [y] = data.years;
  const broken = {
    'half the homes': (d) => { d.county[y].homes /= 2; d.county[y].cut /= 2; },
    'nobody got a cut': (d) => { d.county[y].cut = 0; },
    'no-shows gone': (d) => { d.county[y].noShow = 0; },
    'ZIP codes gone': (d) => { d.zips = d.zips.slice(0, 60); },
    'an older year': (d) => { d.years = [y - 1, y - 2]; d.county[y - 2] = d.county[y - 1]; },
    'names gone': (d) => { d.zips.forEach((z) => z.hoods.forEach((h) => { h.name = ''; })); },
  };
  for (const [name, breakIt] of Object.entries(broken)) {
    const d = clone(data);
    breakIt(d);
    assert.notDeepEqual(problems(d, data), [], name);
  }
});

const setUp = {
  enabled: true, name: 'Firm & Co', url: 'https://example.com/x?a=1&b=2', offer: 'It charges 25%.', disclosure: 'We get a fee if you sign up through this link.',
};

test('a partner link follows the free way to file and says beside it that we are paid', () => {
  for (const text of Object.values(build(data, { enabled: false }))) assert.doesNotMatch(text, /sponsored|paid link/);
  for (const text of Object.values(build(data, setUp))) {
    assert.ok(text.indexOf('you can file it yourself') < text.indexOf('sponsored'));
    const box = text.match(/<div class="panel">\n {6}<p><strong>Don’t want[\s\S]*?<\/div>/)[0];
    assert.match(box, /rel="sponsored nofollow noopener">See Firm &amp; Co \(paid link\)<\/a>/);
    assert.ok(box.includes(setUp.disclosure));
  }
  for (const missing of ['name', 'url', 'offer', 'disclosure']) assert.throws(() => build(data, { ...setUp, [missing]: '' }), missing);
});

test('the partner link is not live unless the privacy policy covers it', () => {
  if (partner.enabled) assert.match(read('privacy-policy.html'), /Links that may pay us/);
});

test('neighborhood rows count protests, because they add two years together', () => {
  const page = build(data, partner)[`${SLUG}/${data.zips.find((z) => z.hoods.length).zip}.html`];
  assert.match(page, /A home protested in both years counts twice\.[\s\S]*<th>Neighborhood<\/th><th>Protests<\/th>/);
});

test('neighborhood names keep their capitals after a comma, a slash or a bracket', () => {
  const page = read('harris-county-protest-results/77005.html');
  assert.match(page, /West U,Mathews Pl\/Others/);
  assert.match(page, /West U,Southeast/);
});

test('no page tells a reader to protest', () => {
  for (const text of Object.values(build(data, partner))) assert.doesNotMatch(text, /you should (protest|file)|worth protesting|your (home|chance)[^.<]*(is|are) (likely|high)/i);
});

test('no page loads anyone else\'s script', () => {
  for (const text of Object.values(build(data, partner))) {
    assert.deepEqual(text.match(/<script[^>]*>/g),
      ['<script src="/navigator-funnel.js" defer>', '<script src="/harris-lookup.js" defer>']);
  }
});

test('the deadline follows the county\'s weekend rule', () => {
  assert.equal(deadline(2027), 'Monday, May 17, 2027');
  assert.equal(deadline(2028), 'Monday, May 15, 2028');
});

test('the guide links to the lookup', () => {
  assert.ok(read('property-tax-protest-harris-county.html').includes(`href="/${SLUG}"`));
});
