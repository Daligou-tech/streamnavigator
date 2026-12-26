// Status/report endpoint polled by every Navigator product page after a
// customer returns from Stripe. Takes { id, token } (both handed back by
// api/navigator-intake.js and stashed in the browser's localStorage), and
// returns where things stand.
//
// For Contractor Navigator specifically: the first time this is called for
// a submission that Stripe has marked "paid" and that doesn't have a
// report yet, it triggers the actual analysis (api/_lib/contractor-engine)
// right here and waits for it — a lazy trigger, rather than doing that
// work inside the Stripe webhook, so the webhook stays fast and simple and
// Stripe never has to wait on an AI call. Subsequent polls just return the
// finished report.

const { getSupabaseAdmin } = require('./_lib/supabaseAdmin');
const { generateContractorReport } = require('./_lib/contractor-engine');
const { generateNavigatorReport, PRODUCT_CONFIGS } = require('./_lib/navigator-engine');
const { generatePurchaseReport } = require('./_lib/purchase-engine');
// HOA has been lifted out of the shared generic engine into its own staged,
// citation-verified pipeline — see api/_lib/hoa-engine.js for why. Nothing
// is imported from it here: generation is driven by api/hoa-job.js on a cron,
// not by this request. HOA reports still land in navigator_reports and still
// render through navigator-status.html, so the fetch path below is unchanged.

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method not allowed' });
    return;
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (err) { body = {}; }
  }
  body = body || {};

  const id = String(body.id || '');
  const token = String(body.token || '');
  if (!id || !token) {
    res.status(400).json({ ok: false, error: 'Missing id or token' });
    return;
  }

  const admin = getSupabaseAdmin();

  const { data: submission, error } = await admin
    .from('navigator_submissions')
    .select('id, product, status, access_token, error, created_at, updated_at, generation_attempts')
    .eq('id', id)
    .maybeSingle();

  if (error || !submission || submission.access_token !== token) {
    res.status(404).json({ ok: false, error: 'Not found' });
    return;
  }

  // A submission can get stuck at 'processing' if Vercel's function
  // execution limit kills a Purchase Navigator generation attempt mid-flight
  // (the platform does this outside this codebase's own try/catch, so the
  // row is left exactly as it was). Treat a 'processing' buying submission
  // whose last update is older than this function's own maxDuration (see
  // vercel.json — 300s on Vercel Pro as of 2026-08-31, was 60s on Hobby) as
  // abandoned and eligible for the next attempt, rather than leaving the
  // customer's page polling a status that will never change. Kept a bit
  // above the actual maxDuration so an attempt still legitimately finishing
  // right at the wire isn't raced.
  //
  // Briefly 820s while HOA's analysis ran inside this function and its
  // maxDuration was raised to 800. HOA now runs in its own staged worker
  // (api/hoa-job.js), so this function is back to 300s and this threshold is
  // back to the 320s that matches it — which also restores the faster inline
  // recovery for a stuck buying submission.
  const STUCK_PROCESSING_MS = 320 * 1000;
  const isStuckProcessing = submission.product === 'buying'
    && submission.status === 'processing'
    && submission.updated_at
    && (Date.now() - new Date(submission.updated_at).getTime()) > STUCK_PROCESSING_MS;

  if (submission.product === 'contractor' && submission.status === 'paid') {
    try {
      await generateContractorReport(submission.id);
    } catch (err) {
      // Swallow here — the submission row now carries status:'failed' and
      // an error message via contractor-engine's own catch block, which is
      // what the response below reports back to the browser.
    }
  } else if (submission.product === 'buying' && (submission.status === 'paid' || isStuckProcessing)) {
    // Purchase Navigator has its own dedicated engine (api/_lib/
    // purchase-engine.js) — same lazy-trigger pattern, but a bespoke schema
    // that guarantees all six promised report sections are present (see
    // that file's isReportComplete) rather than the generic engine's
    // free-form sections. This submission would not have reached "paid" in
    // the first place without passing the pre-payment sufficiency gate in
    // navigator-buying-rules.js, enforced both client-side on buying.html
    // and server-side in api/navigator-intake.js.
    try {
      await generatePurchaseReport(submission.id);
    } catch (err) {
      // Swallow — status is now 'failed' with an error message via
      // purchase-engine's own catch block, reported back below.
    }
  } else if (submission.product === 'hoa') {
    // Deliberately does no work. HOA generation is staged across separate
    // invocations and driven by the cron in api/hoa-job.js — a single reserve
    // study took 654 seconds of the 800 this function is allowed, and a full
    // package would not have finished at all. The cron picks a 'paid'
    // submission up within a minute and advances it one document at a time.
    //
    // This branch still has to exist: 'hoa' is in PRODUCT_CONFIGS, so without
    // it the submission falls through to the generic engine below and gets
    // the old uncited Sonnet report instead of the one it paid for.
  } else if (PRODUCT_CONFIGS[submission.product] && submission.status === 'paid') {
    // Same lazy-trigger pattern as Contractor Navigator, generalized to the
    // other 11 products (see api/_lib/navigator-engine.js) — this used to
    // be a no-op for every product except Contractor, meaning a paid
    // submission for any of these would sit at "paid" forever with no
    // report ever generated. Fixed as part of closing out D-03/D-12.
    try {
      await generateNavigatorReport(submission.id);
    } catch (err) {
      // Swallow — status is now 'failed' with an error message via
      // navigator-engine's own catch block, reported back below.
    }
  }

  const { data: fresh } = await admin
    .from('navigator_submissions')
    .select('id, product, status, error, job_state, form_data')
    .eq('id', id)
    .single();

  const result = { ok: true, status: fresh.status, product: fresh.product, error: fresh.error || null };

  // HOA reads each document in its own stage, so how far along it is is a
  // real, knowable fact rather than a guess. Showing it beats a spinner and a
  // rotating message written for a two-minute job: a full package takes up to
  // an hour, and someone who has just paid $79 needs to see the thing
  // moving. Named documents, because "reading your minutes, 4 of 7" tells a
  // customer their upload arrived and is being used.
  if (fresh.product === 'hoa' && fresh.job_state) {
    const job = fresh.job_state;
    const docs = Array.isArray(job.docs) ? job.docs : [];
    const read = Number(job.docIndex || 0);
    result.progress = {
      stage: job.stage || null,
      documents_read: read,
      documents_total: docs.length,
      current_document: job.stage === 'synthesis' ? null : (docs[read] && docs[read].title) || null,
      // A billing pause is not a stall, and the page should say so rather
      // than let the customer watch a number that has stopped moving.
      paused: Boolean(job.paused_until && Date.parse(job.paused_until) > Date.now()),
    };
  }

  if (fresh.product === 'contractor' && fresh.status === 'complete') {
    const { data: report } = await admin
      .from('contractor_reports')
      .select('report_json, negotiation_email, created_at')
      .eq('submission_id', id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (report) {
      result.report = report.report_json;
      result.negotiation_email = report.negotiation_email;
    }
  } else if (PRODUCT_CONFIGS[fresh.product] && fresh.status === 'complete') {
    const { data: report } = await admin
      .from('navigator_reports')
      .select('report_json, created_at')
      .eq('submission_id', id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (report) {
      result.report = report.report_json;
      // HOA only, and only if the buyer gave one: the report counts down to it.
      result.cancellation_date = (fresh.form_data || {}).cancellation_date || null;
    }
  }

  res.status(200).json(result);
};
