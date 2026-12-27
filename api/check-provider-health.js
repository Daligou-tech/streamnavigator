// Tells the owner when reports cannot be written, and again when they can.
//
// api/navigator-intake.js refuses checkout while the model provider is turning
// us away, which protects customers and hides the problem: no order means no
// failed report, and no failed report means no alert. From 2026-09-13 reports
// were down and nobody was emailed.
//
// One email per outage and one on recovery. "Per outage" needs a memory that
// outlives a function instance, so the open outage is a small JSON object in
// the private storage bucket. This cron is its only reader and writer.
//
//   - A change of cause (out of credit, then key rejected) is emailed as well,
//     because the fix is different.
//   - An inconclusive probe (timeout, overload, rate limit) changes nothing: it
//     is not an outage, and it is not evidence that one has ended.
//   - State is written only after the email is accepted, so a failed send is
//     retried on the next run rather than lost.
//
// Authenticated via CRON_SECRET like every other scheduled function here.

const { getSupabaseAdmin } = require('./_lib/supabaseAdmin');
const { probe } = require('./_lib/provider-health');
const { sendOutageAlert } = require('./_lib/alerts');

const BUCKET = 'navigator-uploads';
const FOLDER = 'ops';
const FILE = 'provider-outage.json';
const STATE_PATH = `${FOLDER}/${FILE}`;

// Listed before it is downloaded so that "no outage is open" cannot be confused
// with "storage did not answer". The second throws; treating it as the first
// would send the same alert again.
async function readOutage(bucket) {
  const { data: entries, error: listError } = await bucket.list(FOLDER, { search: FILE });
  if (listError) throw listError;
  if (!(entries || []).some((e) => e.name === FILE)) return null;
  const { data: blob, error } = await bucket.download(STATE_PATH);
  if (error) throw error;
  return JSON.parse(await blob.text());
}

module.exports = async function handler(req, res) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || req.headers.authorization !== `Bearer ${cronSecret}`) {
    res.status(401).json({ ok: false, error: 'Unauthorized' });
    return;
  }

  try {
    const health = await probe();
    const bucket = getSupabaseAdmin().storage.from(BUCKET);
    const open = await readOutage(bucket);
    let alerted = null;

    if (!health.ok && !health.unverified && (!open || open.reason !== health.reason)) {
      const outage = { reason: health.reason, since: open ? open.since : new Date().toISOString() };
      if (await sendOutageAlert(outage)) {
        const { error } = await bucket.upload(STATE_PATH, JSON.stringify(outage), {
          contentType: 'application/json', cacheControl: '0', upsert: true,
        });
        if (error) throw error;
        alerted = 'down';
      }
    } else if (health.ok && !health.unverified && open) {
      if (await sendOutageAlert({ recovered: true, ...open })) {
        const { error } = await bucket.remove([STATE_PATH]);
        if (error) throw error;
        alerted = 'recovered';
      }
    }

    res.status(200).json({ ok: true, health, alerted });
  } catch (err) {
    console.error('[check-provider-health]', err && err.message);
    res.status(500).json({ ok: false, error: String((err && err.message) || err).slice(0, 300) });
  }
};
