// Retired products: off the site, while reports already sold still open.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

for (const slug of ['home-maintenance', 'government-money']) {
  test(`/${slug} is linked from nowhere and goes to the home page`, () => {
    const redirect = JSON.parse(read('vercel.json')).redirects.find((r) => r.source === `/${slug}`);
    assert.equal(redirect.destination, '/');
    const linking = fs.readdirSync(ROOT)
      .filter((f) => /\.(html|xml)$/.test(f) && f !== `${slug}.html` && !['home-maintenance.html', 'government-money.html'].includes(f))
      .filter((f) => new RegExp(`["'./a-z]/${slug}["'<]`).test(read(f)));
    assert.deepEqual(linking, []);
  });

  test(`a ${slug} report that was already sold can still be written and opened`, () => {
    assert.ok(require('../api/_lib/supabaseAdmin').ALLOWED_PRODUCTS.includes(slug));
    assert.ok(read('api/generate-paid-navigator.js').includes(`'${slug}'`));
  });
}
