// A visitor must learn that a report is not on sale before filling in the form,
// not after uploading their documents.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

async function load(reply, hidden = false) {
  const placed = [];
  const el = () => ({ style: {}, dataset: {}, setAttribute() {}, closest: () => (hidden ? {} : null), cloneNode: () => el(), after: (n) => placed.push(n.textContent) });
  const payBtn = { ...el(), dataset: { stripeLink: 'property-tax' } };
  let ready;
  const asked = [];
  const ctx = {
    document: {
      addEventListener: (_, fn) => { ready = fn; },
      querySelectorAll: () => [],
      querySelector: () => el(),
      getElementById: (id) => (id === 'pay-btn' ? payBtn : null),
      createElement: el,
    },
    window: {}, AbortSignal,
    fetch: async (url) => { asked.push(url); return { json: async () => reply() }; },
  };
  vm.runInNewContext(read('navigator-shared.js'), ctx);
  ready();
  await new Promise((r) => setTimeout(r, 10));
  return { placed, payBtn, asked };
}

test('a closed product says so and hides its pay button', async () => {
  const { placed, payBtn, asked } = await load(() => ({ available: false }));
  assert.deepEqual(asked, ['/api/report-availability?product=property-tax']);
  assert.equal(placed.length, 2);
  assert.ok(placed.every((t) => /no longer for sale/.test(t)));
  assert.equal(payBtn.style.display, 'none');
});

test('an open product, or a check that fails, changes nothing', async () => {
  for (const reply of [() => ({ available: true }), () => { throw new Error('offline'); }]) {
    const { placed, payBtn } = await load(reply);
    assert.equal(placed.length, 0);
    assert.equal(payBtn.style.display, undefined);
  }
});

test('a page that keeps its pay button hidden gets no notice', async () => {
  const { placed, asked } = await load(() => ({ available: false }), true);
  assert.deepEqual([placed, asked], [[], []]);
});

test('every page with a pay button has what the notice needs', () => {
  const pages = fs.readdirSync(ROOT).filter((f) => f.endsWith('.html') && read(f).includes('id="pay-btn"'));
  assert.ok(pages.length >= 12);
  for (const f of pages) {
    const html = read(f);
    assert.match(html, /<header/, f);
    assert.match(html, /src="\/?navigator-shared\.js"/, f);
    assert.match(/<a [^>]*id="pay-btn"/.exec(html)[0], /data-stripe-link="/, f);
  }
});
