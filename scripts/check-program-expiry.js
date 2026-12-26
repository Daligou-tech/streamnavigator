#!/usr/bin/env node
// Flags programs in data/government-programs.json that need a person to look
// at them: a credit about to end, one that ended long enough ago to remove,
// or a catalogue nobody has re-read against irs.gov for six months.
//
// The six-month rule is the one that matters most. In 2026 the catalogue
// offered five credits that had ended, and no date in it could have said so,
// because Congress ended them early. Only re-reading the source catches that.
//
// Deliberately NOT part of scripts/ci.sh: it depends on the calendar, and
// ci.sh gates deploys, so it would block every deployment on a date nobody
// chose. .github/workflows/program-expiry.yml runs it weekly and opens an issue.
//
// Run: node scripts/check-program-expiry.js [YYYY-MM-DD]

'use strict';

const WARN_DAYS = 90;
const REVIEW_DAYS = 183;

const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);

function flags(catalogue, today) {
  const out = [];
  if (daysBetween(catalogue.asOf, today) > REVIEW_DAYS) {
    out.push(`The catalogue was last checked on ${catalogue.asOf}. Re-read every federal program on irs.gov, `
      + 'then update asOf and any end dates.');
  }
  for (const p of catalogue.programs) {
    if (!p.ends) continue;
    const { on, verified, reviewOn, source } = p.ends;
    const left = daysBetween(today, on);
    if (today >= reviewOn) {
      out.push(`${p.id} ended on ${on} and is due for removal or rewriting (review date ${reviewOn}). ${source}`);
    } else if (left >= 0 && left <= WARN_DAYS && daysBetween(verified, today) > WARN_DAYS) {
      out.push(`${p.id} ends on ${on}, in ${left} days, and was last verified on ${verified}. ${source}`);
    }
  }
  return out;
}

module.exports = { flags };

if (require.main === module) {
  const catalogue = require('../data/government-programs.json');
  const today = process.argv[2] || new Date().toISOString().slice(0, 10);
  for (const p of catalogue.programs) {
    if (p.ends) console.log(`${p.ends.on < today ? 'ended' : 'ends '}  ${p.ends.on}  ${p.id}`);
  }
  const found = flags(catalogue, today);
  console.log(found.length ? `\nNeeds attention:\n${found.map((f) => `- ${f}`).join('\n')}` : '\nNothing needs attention.');
  process.exitCode = found.length ? 1 : 0;
}
