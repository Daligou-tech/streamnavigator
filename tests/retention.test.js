// Run: node tests/retention.test.js
//
// The job that deleted uploaded documents after 90 days. Uploads and the job's
// schedule ended when the products closed in January 2027.

'use strict';

const fs = require('fs');
const path = require('path');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(`${name}\n    ${err.message.split('\n')[0]}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

const root = path.join(__dirname, '..');
const job = fs.readFileSync(path.join(root, 'api', 'cleanup-expired-documents.js'), 'utf8');
const staging = fs.readFileSync(path.join(root, 'api', 'cleanup-staging-uploads.js'), 'utf8');

// --------------------------------------------------------------- the job itself

// Unauthenticated, this endpoint deletes customers' financial documents.
test('the job refuses a request without the cron secret', () => {
  assert(/CRON_SECRET/.test(job), 'cleanup-expired-documents.js does not check CRON_SECRET');
  assert(/401/.test(job), 'the unauthorized path does not return 401');
  assert(/Bearer \$\{cronSecret\}/.test(job), 'the secret is not compared against the Authorization header');
  // Same guard as the sweep that already existed, so one cannot be hardened
  // without noticing the other.
  assert(/CRON_SECRET/.test(staging), 'cleanup-staging-uploads.js lost its CRON_SECRET check');
});

test('only rows past the cutoff are selected', () => {
  assert(/\.lt\('created_at', cutoff\)/.test(job),
    'the sweep does not filter on created_at — it would delete documents inside the retention window');
  assert(/\.is\('files_deleted_at', null\)/.test(job),
    'the sweep does not skip rows it has already swept');
});

// file_paths pointing at objects that are gone is a row that lies about what
// it has, and the engines read that column.
test('file_paths is emptied in the same update that stamps the deletion', () => {
  assert(/file_paths: \[\][\s\S]{0,80}files_deleted_at/.test(job),
    'file_paths and files_deleted_at are not written together');
});

// Stamping a row whose objects are still in the bucket records a deletion that
// did not happen — worse than recording nothing, because it is never retried.
// Sliced by index rather than matched with a lazy regex: the body contains
// `${row.id}`, so a non-greedy scan for the closing brace stops inside the
// template literal and never reaches the `continue`.
test('a failed storage delete does not get stamped as deleted', () => {
  const start = job.indexOf('if (removeError)');
  assert(start !== -1, 'no error branch around the storage remove');
  const end = job.indexOf('filesDeleted +=', start);
  assert(end !== -1, 'the success path does not count deleted files');
  assert(job.slice(start, end).includes('continue'),
    'a failed remove falls through to the update instead of leaving the row for the next run');
});

// The report is what the customer paid for. Deleting it along with the source
// documents would turn a retention policy into data loss.
test('the sweep touches only navigator_submissions', () => {
  const tables = [...job.matchAll(/\.from\('([a-z_]+)'\)/g)].map((m) => m[1]);
  const unexpected = tables.filter((t) => t !== 'navigator_submissions' && t !== 'navigator-uploads');
  assert(unexpected.length === 0,
    `the sweep also writes to ${unexpected.join(', ')} — reports and payment records must survive it`);
  assert(!/navigator_reports/.test(job), 'the sweep references the reports table');
});

// ------------------------------------------------------------------- results

if (failures.length) {
  console.log(`\n${passed}/${passed + failures.length} passed\n`);
  for (const f of failures) console.log('  x ' + f);
  console.log('');
  process.exit(1);
}
console.log(`${passed}/${passed} passed`);
