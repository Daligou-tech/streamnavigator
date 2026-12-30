#!/usr/bin/env node
// Counts how owner-filed protests ended in each Harris County ZIP code and
// neighborhood, from the appraisal district's public files, and writes
// data/harris-protests.json. scripts/harris-pages.js turns that into pages.
//
// Only totals leave this script. It never reads the owner or mailing columns,
// and no area with fewer than MIN_HOOD protests is written.
//
// It refuses to write anything when a check fails, so a bad download leaves the
// live pages as they were. .github/workflows/harris-protests.yml runs it.
//
// Run: node scripts/harris-count.js <year>=<folder with that year's zips> ...
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const OUT = path.join(__dirname, '..', 'data', 'harris-protests.json');
// A page needs 100 homes in each year: at that size one home moves a figure by
// a point at most. A neighborhood row pools both years and needs 50 protests, which also
// keeps any one home from being recognizable.
const MIN_ZIP = 100;
const MIN_HOOD = 50;
const CUT = 0.001; // a fall of 0.1% or less is rounding, not a cut
const HOUSE = 'A1'; // the county's class for a single-family home

/** Calls onRow with the wanted columns of one tab-separated file inside a zip. */
async function readTable(zip, file, columns, onRow) {
  const unzip = spawn('unzip', ['-p', zip, file]);
  unzip.stdout.setEncoding('latin1');
  const done = new Promise((resolve, reject) => {
    unzip.on('error', reject);
    unzip.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`unzip ${file} ended with ${code}`))));
  });
  done.catch(() => {}); // reported by the await below
  let at = null;
  for await (const line of readline.createInterface({ input: unzip.stdout, crlfDelay: Infinity })) {
    const cells = line.split('\t');
    if (!at) {
      const head = cells.map((c) => c.trim().toLowerCase());
      at = columns.map((c) => head.indexOf(c.toLowerCase()));
      const missing = columns.filter((c, i) => at[i] < 0);
      if (missing.length) throw new Error(`${file} has no column ${missing.join(', ')}`);
    } else {
      onRow(...at.map((i) => (cells[i] || '').trim()));
    }
  }
  await done;
}

const sortDate = (mdy) => { const [m, d, y] = mdy.split('/'); return y ? `${y}${m}${d}` : '99999999'; };
const amount = (s) => (s === '' ? NaN : Number(s));

/** One record per home whose protest the owner filed: { zip, city, hood, cut, taxedCut, noShow }. */
async function ownerProtests(dir) {
  const hearings = path.join(dir, 'Hearing_files.zip');
  const filedBy = new Map();
  await readTable(hearings, 'arb_protest_real.txt', ['acct', 'protested_by'], (acct, by) => {
    filedBy.set(acct, filedBy.has(acct) && filedBy.get(acct) !== by ? 'both' : by);
  });

  const results = new Map();
  await readTable(hearings, 'arb_hearings_real.txt', ['acct', 'State_Class_Code', 'Letter_Type', 'Release_Date',
    'Initial_Market_Value', 'Final_Market_Value', 'Initial_Appraised_Value', 'Final_Appraised_Value'],
  (acct, cls, code, released, ...values) => {
    if (cls !== HOUSE || filedBy.get(acct) !== 'Owner') return;
    if (!results.has(acct)) results.set(acct, []);
    results.get(acct).push({ on: sortDate(released), code, values: values.map(amount) });
  });

  const homes = new Map();
  for (const [acct, rows] of results) {
    rows.sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));
    // More than one result in a year: first starting value, last final value.
    const first = (i) => (rows.find((r) => !Number.isNaN(r.values[i])) || { values: [] }).values[i];
    const last = (i) => (rows.findLast((r) => !Number.isNaN(r.values[i])) || { values: [] }).values[i];
    const [market, marketEnd, taxed, taxedEnd] = [first(0), last(1), first(2), last(3)];
    if (!(market > 0 && marketEnd > 0)) continue;
    homes.set(acct, {
      cut: 1 - marketEnd / market,
      taxedCut: taxed > 0 ? 1 - taxedEnd / taxed : 0,
      noShow: rows.some((r) => r.code === 'NN'), // the county's "no-show, value not changed"
    });
  }

  await readTable(path.join(dir, 'Real_acct_owner.zip'), 'real_acct.txt',
    ['acct', 'site_addr_2', 'site_addr_3', 'Neighborhood_Code'], (acct, city, zip, hood) => {
      const home = homes.get(acct);
      if (home) Object.assign(home, { city, zip, hood });
    });
  return [...homes.values()];
}

function median(list) {
  const s = [...list].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const round = (x) => Math.round(x * 1000) / 1000;

function summary(homes) {
  const cuts = homes.filter((h) => h.cut > CUT).map((h) => h.cut);
  return {
    homes: homes.length,
    cut: cuts.length,
    taxedCut: homes.filter((h) => h.taxedCut > CUT).length,
    noShow: homes.filter((h) => h.noShow).length,
    typicalCut: cuts.length ? round(median(cuts)) : null,
  };
}

function groupBy(list, key) {
  const out = new Map();
  for (const x of list) {
    if (!out.has(x[key])) out.set(x[key], []);
    out.get(x[key]).push(x);
  }
  return out;
}

function commonest(values) {
  const n = new Map();
  for (const v of values) if (v) n.set(v, (n.get(v) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([v]) => v)[0] || '';
}

/** byYear: { 2026: [home, ...], 2025: [...] }, hoodNames: Map of code to the county's description. */
function tally(byYear, hoodNames) {
  const years = Object.keys(byYear).map(Number).sort((a, b) => b - a);
  const zipsByYear = years.map((y) => groupBy(byYear[y], 'zip'));
  const county = Object.fromEntries(years.map((y) => [y, summary(byYear[y])]));
  const zips = [...zipsByYear[0].keys()]
    .filter((z) => /^77\d{3}$/.test(z) && zipsByYear.every((g) => (g.get(z) || []).length >= MIN_ZIP))
    .sort()
    .map((zip) => {
      const all = zipsByYear.flatMap((g) => g.get(zip));
      const hoods = [...groupBy(all, 'hood')]
        .filter(([code, homes]) => code && homes.length >= MIN_HOOD)
        .map(([code, homes]) => ({ code, name: hoodNames.get(code) || '', ...summary(homes) }))
        .sort((a, b) => b.homes - a.homes || (a.code < b.code ? -1 : 1));
      return {
        zip,
        city: commonest(all.map((h) => h.city)),
        years: Object.fromEntries(years.map((y, i) => [y, summary(zipsByYear[i].get(zip))])),
        hoods,
      };
    });
  return { years, county, zips };
}

/** Reasons not to publish these counts. `before` is what is live now. */
function problems(now, before) {
  const out = [];
  const share = (s) => s.cut / s.homes;
  for (const y of now.years) {
    const c = now.county[y];
    if (!(c.homes >= 40000 && c.homes <= 200000)) out.push(`${y}: ${c.homes} owner-filed homes, expected 40,000 to 200,000`);
    if (!(share(c) >= 0.5 && share(c) <= 0.97)) out.push(`${y}: ${share(c)} got a cut, expected 50% to 97%`);
    if (!(c.typicalCut >= 0.02 && c.typicalCut <= 0.2)) out.push(`${y}: typical cut ${c.typicalCut}, expected 2% to 20%`);
    if (!(c.noShow > 0 && c.noShow < c.homes / 2)) out.push(`${y}: ${c.noShow} no-shows`);
    if (!(c.taxedCut > 0 && c.taxedCut <= c.homes)) out.push(`${y}: ${c.taxedCut} taxed-value cuts`);
  }
  if (now.years.length !== 2 || now.years[0] !== now.years[1] + 1) out.push(`years are ${now.years}`);
  if (now.zips.length < 100) out.push(`only ${now.zips.length} ZIP codes`);
  if (now.zips.some((z) => !z.city)) out.push('a ZIP code has no city');
  const hoods = now.zips.flatMap((z) => z.hoods);
  if (hoods.filter((h) => h.name).length < hoods.length * 0.95) out.push('neighborhood names are missing');
  if (!before) return out;

  if (now.years[0] < before.years[0]) out.push(`newest year went back from ${before.years[0]} to ${now.years[0]}`);
  if (now.zips.length < before.zips.length * 0.9) out.push(`ZIP codes fell from ${before.zips.length} to ${now.zips.length}`);
  for (const y of now.years) {
    const old = before.county[y];
    // A year already published should barely move. A new one is compared with the newest live year.
    const [ref, limit] = old ? [old, 0.05] : [before.county[before.years[0]], 0.4];
    if (Math.abs(now.county[y].homes / ref.homes - 1) > limit) {
      out.push(`${y}: ${now.county[y].homes} homes against ${ref.homes} before, a bigger change than ${limit * 100}%`);
    }
    if (Math.abs(share(now.county[y]) - share(ref)) > (old ? 0.03 : 0.15)) out.push(`${y}: share with a cut moved from ${share(ref)}`);
  }
  return out;
}

async function main(args) {
  const byYear = {};
  const names = new Map();
  let filesDated = '';
  for (const [year, dir] of args.map((a) => a.split('='))) {
    byYear[year] = await ownerProtests(dir);
    await readTable(path.join(dir, 'Real_acct_owner.zip'), 'real_neighborhood_code.txt', ['cd', 'dscr'],
      (code, name) => { if (!names.has(code)) names.set(code, name); });
    const dated = fs.statSync(path.join(dir, 'Hearing_files.zip')).mtime.toISOString().slice(0, 10);
    if (dated > filesDated) filesDated = dated;
  }
  const now = tally(byYear, names);
  const before = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
  const bad = problems(now, before);
  if (bad.length) throw new Error(`Nothing was changed. Failed checks:\n- ${bad.join('\n- ')}`);

  if (before && JSON.stringify({ ...before, filesDated: 0 }) === JSON.stringify({ filesDated: 0, ...now })) {
    console.log('The county\'s counts have not changed.');
    return;
  }
  fs.writeFileSync(OUT, `${JSON.stringify({ filesDated, ...now }, null, 1)}\n`);
  console.log(`Wrote ${now.zips.length} ZIP codes and ${now.zips.flatMap((z) => z.hoods).length} neighborhoods.`, now.county);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((err) => { console.error(err.message); process.exit(1); });
}
module.exports = { readTable, ownerProtests, summary, tally, problems, main, MIN_ZIP, MIN_HOOD };
