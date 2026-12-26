// Reopens a free HOA reserve check from the private link we emailed.
//
// The counterpart of api/closing-scorecard-resume.js, and safe for the same
// reason: the row's access token is needed, so an id alone gets nothing. The
// stored result is returned as it was, because rebuilding it would mean paying
// the model to read the documents again.

'use strict';

const { getSupabaseAdmin } = require('./_lib/supabaseAdmin');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method not allowed' });
    return;
  }

  const body = req.body || {};
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  if (!id || !token) {
    res.status(400).json({ ok: false, error: 'That link is incomplete.' });
    return;
  }

  const { data: submission, error } = await getSupabaseAdmin()
    .from('navigator_submissions')
    .select('id, access_token, product, status, form_data, file_paths')
    .eq('id', id)
    .single();

  // One message for every failure, so nobody probing ids learns which half
  // they got right.
  if (error || !submission
      || submission.access_token !== token
      || submission.product !== 'hoa') {
    res.status(404).json({ ok: false, error: 'That link is no longer valid. Run the free check again. It is still free.' });
    return;
  }

  const saved = submission.form_data || {};
  if (!saved.scorecard) {
    res.status(404).json({ ok: false, error: 'That check did not finish. Run it again. It is still free.' });
    return;
  }

  res.status(200).json({
    ok: true,
    id: submission.id,
    token: submission.access_token,
    scorecard: saved.scorecard,
    evidence: saved.evidence || [],
    quote_verified: Boolean(saved.quote_verified),
    not_analysed: saved.not_analysed || [],
    resale_package_checklist: saved.resale_package_checklist || [],
    already_paid: submission.status !== 'pending_payment',
    // Uploads are deleted after 90 days (api/cleanup-expired-documents.js).
    // The paid report reads them, so it cannot be sold once they are gone.
    documents_available: (submission.file_paths || []).length > 0,
  });
};
