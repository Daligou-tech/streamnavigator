// This page carries the site's own visit counter and no other script, no form
// and nothing for sale. It must tell readers to go by the deadline on their own notice.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const slug = 'property-tax-protest-harris-county';

test('the Harris County page is linked, sourced and carries no other script, form or sale', () => {
  const page = read(`${slug}.html`);
  assert.ok(read('sitemap.xml').includes(`https://www.streamnavigator.ai/${slug}<`));
  assert.ok(read('index.html').includes(`slug:'/${slug}'`));
  assert.ok(page.includes(`rel="canonical" href="https://www.streamnavigator.ai/${slug}"`));
  assert.match(page, /<h2>Sources<\/h2>/);
  assert.match(page, /Go by the deadline on your own notice/);
  assert.deepStrictEqual(page.match(/<script[^>]*>/g), ['<script src="/navigator-funnel.js" defer>']);
  assert.doesNotMatch(page, /<form|<input|stripe|href="\/property-tax"/i);
});
