// Free, pre-payment Closing Disclosure scorecard.
//
// This is the top of the funnel: the customer uploads their CD, we extract it,
// run every deterministic check that needs no other document, and hand back
// headline figures and counts. No fee is named and no dollar impact is shown —
// that is what the $59 report is for.
//
// It runs BEFORE payment on purpose. The old flow took $59 and only then
// discovered whether the upload was legible, or even a Closing Disclosure. Now
// an unreadable or mislabelled document is caught while it is still free, and
// the customer is told what to do about it.
//
// The extraction is stored on the submission, so the paid report reuses it
// instead of paying to read the same PDF twice.

const { getSupabaseAdmin } = require('./_lib/supabaseAdmin');
const {
  extractClosingDisclosure,
  runClosingAudit,
  buildScorecard,
  ACCEPTED_DOCUMENT_TYPES,
  DOCUMENT_LABELS,
  classifyDocuments,
  determineTier,
  PRIMARY_TYPES,
  extractLoanEstimate,
  toLoanEstimateRecord,
  extractPurchaseContract,
  toContractTerms,
  checkTransactionMatch,
} = require('./_lib/closing-extract');
const { canTakePaidWork } = require('./_lib/provider-health');
const { checkScorecardRateLimit, hashIp, clientIp } = require('./_lib/rate-limit');
const { runDocumentAudit } = require('./_lib/closing-service');
const { isTestEmail } = require('./_lib/test-submissions');
const { emailScorecardLink } = require('./_lib/scorecard-link');
const {
  MAX_CLOSING_FILE_BYTES,
  MAX_CLOSING_TOTAL_BYTES,
  isStagingPath,
} = require('./_lib/upload-limits');

// Uploads arrive base64-encoded in a JSON body. Vercel caps a function request
// body at 4.5MB and returns 413 FUNCTION_PAYLOAD_TOO_LARGE above it — at the
// edge, before this handler runs, so the friendly errors below never fire for
// an oversized request. base64 inflates bytes by 4/3, so the real ceiling on
// raw file bytes is ~3.2MB. The previous 6MB/9MB values were unreachable: a
// single 5MB scan died with a generic client-side error and no retry could fix
// it. Keep in step with navigator-shared.js.
const VERCEL_BODY_LIMIT_BYTES = 4.5 * 1024 * 1024;
const BASE64_INFLATION = 4 / 3;
const JSON_ENVELOPE_MARGIN = 0.94;
const MAX_TOTAL_BYTES = Math.floor((VERCEL_BODY_LIMIT_BYTES / BASE64_INFLATION) * JSON_ENVELOPE_MARGIN);
const MAX_FILE_BYTES = MAX_TOTAL_BYTES;
const MAX_TOTAL_MB = Math.round((MAX_TOTAL_BYTES / (1024 * 1024)) * 10) / 10;
const MAX_FILES = 12;

// What the page actually advertises now. Uploads take the direct route to
// Storage, so the constants above bound only the legacy fallback; this is the
// ceiling a customer meets, and it comes from the size of the single
// classification request every attached document is read in. See
// api/_lib/upload-limits.js.
const MAX_CLOSING_TOTAL_MB = Math.round((MAX_CLOSING_TOTAL_BYTES / (1024 * 1024)) * 10) / 10;

// Mirrors TIERS.basic in _lib/closing-extract.js. Pricing is flat: the id says
// which analysis ran, not what the customer is charged.
const TIERS_BASIC = { id: 'basic', price_cents: 5900, price_label: '$59' };

// Contract terms read below this confidence are discarded, not used.
const CONTRACT_CONF_THRESHOLD = 0.85;

// The media types the model can actually read. Anything else has to be turned
// away HERE, by name, with something the customer can act on.
//
// This used to end in `return 'image/jpeg'`, so a .docx was sent to the API
// labelled as a JPEG and a .heic was sent as image/heic, which the API does not
// accept either. Both came back as a 400, and a 400 was classed as our fault
// (see the extraction catch below), so the customer was told "this is on our
// side, not your document -- try again in a few minutes". Retrying an iPhone
// photo produces the same 400 forever, and HEIC is what an iPhone camera
// produces by default on a page that invites photographing the document.
const SUPPORTED_MEDIA_TYPES = {
  pdf: 'application/pdf',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
};

function fileExtension(filename) {
  const parts = String(filename).toLowerCase().split('.');
  return parts.length > 1 ? parts.pop() : '';
}

function guessMediaType(filename) {
  return SUPPORTED_MEDIA_TYPES[fileExtension(filename)] || null;
}

// Names the offending file and says what to do about it. HEIC gets its own
// wording because it is the common case and because "convert your file" is
// useless advice to someone who does not know their phone chose the format.
function unsupportedFileMessage(filename) {
  const ext = fileExtension(filename);
  const name = String(filename).slice(0, 120);
  if (ext === 'heic' || ext === 'heif') {
    return `${name} is an iPhone HEIC photo, which we cannot read. On your iPhone open the photo, `
      + 'tap Share, choose Copy Photo, and paste it into an email to yourself — that converts it to '
      + 'JPEG. Or set Settings ▸ Camera ▸ Formats to "Most Compatible" and retake it. Best of all, '
      + 'ask your lender for the original PDF.';
  }
  return `${name} is a ${ext ? '.' + ext + ' file' : 'file type'} we cannot read. Please upload a `
    + 'PDF, JPG, PNG or WEBP — the original PDF from your lender works best.';
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method not allowed' });
    return;
  }

  // Mirrors the whitelist in api/closing-answers.js. Anything not on it is
  // ignored rather than stored, so a hand-crafted request cannot inject a
  // property type the audit does not understand.
  const PROPERTY_TYPES = ['single_family', 'condo', 'other_attached', 'investment', 'other'];
  const PROVIDER_LIST_ANSWERS = ['yes', 'no', 'dont_know'];

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  body = body || {};

  const email = typeof body.email === 'string' ? body.email.trim().slice(0, 320) : '';
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ ok: false, error: 'That email address doesn’t look right.' });
    return;
  }

  // Two routes in. uploadedPaths is the current one: the browser already PUT
  // each file to Storage with a signed URL and sends only the resulting staging
  // path. files[] is the legacy base64 fallback, kept because a browser holding
  // a cached copy of navigator-shared.js will keep using it.
  // Which affiliate sent them, if any. Stored on the submission so a paid row
  // can be attributed later; validated to the same narrow shape the browser
  // uses, because this arrives from a request body like everything else here.
  const referralCode = /^[A-Za-z0-9_-]{2,32}$/.test(String(body.referral_code || ''))
    ? String(body.referral_code)
    : null;

  const files = Array.isArray(body.files) ? body.files.slice(0, MAX_FILES) : [];
  const uploadedPaths = Array.isArray(body.uploadedPaths)
    ? body.uploadedPaths.filter((p) => typeof p === 'string').slice(0, MAX_FILES)
    : [];

  if (!files.length && !uploadedPaths.length) {
    res.status(400).json({ ok: false, error: 'Please attach your Closing Disclosure to continue.' });
    return;
  }

  // Only paths this server issued may be claimed -- anything else is a
  // traversal attempt or a pointer at someone else's submission.
  if (uploadedPaths.some((p) => !isStagingPath(p))) {
    res.status(400).json({ ok: false, error: 'We could not verify that upload. Please attach your documents again.' });
    return;
  }

  // Turned away by name here, before the row is inserted and before a token is
  // spent -- the same courtesy the base64 route below gets.
  for (const p of uploadedPaths) {
    const objectName = p.slice(p.lastIndexOf('/') + 1);
    const originalName = objectName.split('__').slice(1).join('__') || objectName;
    if (!guessMediaType(originalName)) {
      res.status(400).json({ ok: false, error: unsupportedFileMessage(originalName) });
      return;
    }
  }

  let totalBytes = 0;
  for (const f of files) {
    if (!f || typeof f.dataBase64 !== 'string' || !f.name) {
      res.status(400).json({ ok: false, error: 'Malformed file upload.' });
      return;
    }
    // Turned away here, before the row is inserted and before a single token is
    // spent. The alternative is a 400 from the API twenty-five seconds later,
    // dressed up as an outage the customer is invited to wait out.
    if (!guessMediaType(f.name)) {
      res.status(400).json({ ok: false, error: unsupportedFileMessage(f.name) });
      return;
    }
    const approxBytes = Math.ceil((f.dataBase64.length * 3) / 4);
    if (approxBytes > MAX_FILE_BYTES) {
      res.status(400).json({ ok: false, error: `${f.name} is larger than the ${MAX_TOTAL_MB}MB limit. Try the original PDF from your lender rather than a photo.` });
      return;
    }
    totalBytes += approxBytes;
  }
  if (totalBytes > MAX_TOTAL_BYTES) {
    res.status(400).json({ ok: false, error: `Those files together are too large — the limit is ${MAX_TOTAL_MB}MB total. Upload the Closing Disclosure now and add the rest afterwards.` });
    return;
  }

  const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
  if (!ANTHROPIC_API_KEY) {
    res.status(500).json({ ok: false, error: 'Analysis is temporarily unavailable. Please try again shortly.' });
    return;
  }

  // Said before anything is stored: a check we cannot run should not cost the
  // customer one of their attempts.
  const health = await canTakePaidWork();
  if (!health.ok) {
    res.status(503).json({ ok: false, error: 'The free check is temporarily unavailable. This is on our side, not your documents. Please try again later.' });
    return;
  }

  const admin = getSupabaseAdmin();

  // Checked BEFORE the row is inserted and before the model is called, so a
  // blocked request costs nothing and leaves no record to inflate the next count.
  const ipHash = hashIp(clientIp(req));
  const limit = await checkScorecardRateLimit(admin, { email: email || null, ipHash });
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterMinutes * 60));
    res.status(429).json({ ok: false, error: limit.message });
    return;
  }

  const { data: submission, error: insertError } = await admin
    .from('navigator_submissions')
    .insert({
      product: 'closing',
      email: email || null,
      // Analytics marker only — see api/_lib/test-submissions.js. Nothing
      // downstream reads it, and nothing may: the moment a test row takes a
      // different path it stops describing reality.
      is_test: isTestEmail(email),
      form_data: {
        stage: 'scorecard',
        ip_hash: ipHash,
        referral_code: referralCode,
      },
    })
    .select('id, access_token')
    .single();

  if (insertError || !submission) {
    res.status(500).json({ ok: false, error: 'Could not save your submission. Please try again.' });
    return;
  }

  // Store the files first. If extraction fails afterwards, the customer's
  // upload is still on the record and the paid path can retry against it.
  const filePaths = [];
  const contentBlocks = [];
  for (const f of files) {
    const safeName = String(f.name).replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120);
    const path = `closing/${submission.id}/${Date.now()}-${safeName}`;
    const buffer = Buffer.from(f.dataBase64, 'base64');
    const { error: uploadError } = await admin.storage
      .from('navigator-uploads')
      .upload(path, buffer, { contentType: f.type || 'application/octet-stream', upsert: false });
    if (!uploadError) filePaths.push(path);

    const mediaType = guessMediaType(f.name);
    contentBlocks.push(
      mediaType === 'application/pdf'
        ? { type: 'document', source: { type: 'base64', media_type: mediaType, data: f.dataBase64 } }
        : { type: 'image', source: { type: 'base64', media_type: mediaType, data: f.dataBase64 } }
    );
  }

  // Claim the files the browser uploaded straight to Storage. Sizes are read
  // back from the bucket rather than trusted from the request: what the client
  // declared when it asked for a signed URL is a claim, and the stored object is
  // the only authority on what was actually written.
  let directBytes = 0;
  const tooLarge = [];
  for (const stagedPath of uploadedPaths) {
    const objectName = stagedPath.slice(stagedPath.lastIndexOf('/') + 1);
    // The staging name is "<uuid>__<already sanitized original name>"; keep the
    // readable half so citations name the document rather than a UUID.
    const originalName = objectName.split('__').slice(1).join('__') || objectName;
    const destination = `closing/${submission.id}/${Date.now()}-${originalName}`;

    const { error: moveError } = await admin.storage
      .from('navigator-uploads')
      .move(stagedPath, destination);
    if (moveError) continue; // never uploaded, already claimed, or already swept
    filePaths.push(destination);

    const { data: blob, error: downloadError } = await admin.storage
      .from('navigator-uploads')
      .download(destination);
    if (downloadError || !blob) continue;

    const buffer = Buffer.from(await blob.arrayBuffer());

    // Named, not silently dropped. A customer whose purchase contract vanished
    // from the analysis with no explanation cannot act on that, and the checks
    // it unlocks would simply be reported as "needs another document" -- for a
    // document they did upload.
    if (buffer.length > MAX_CLOSING_FILE_BYTES
      || directBytes + buffer.length > MAX_CLOSING_TOTAL_BYTES) {
      tooLarge.push(originalName);
      continue;
    }
    directBytes += buffer.length;

    const mediaType = guessMediaType(originalName);
    const dataBase64 = buffer.toString('base64');
    contentBlocks.push(
      mediaType === 'application/pdf'
        ? { type: 'document', source: { type: 'base64', media_type: mediaType, data: dataBase64 } }
        : { type: 'image', source: { type: 'base64', media_type: mediaType, data: dataBase64 } }
    );
  }

  await admin
    .from('navigator_submissions')
    .update({ file_paths: filePaths, updated_at: new Date().toISOString() })
    .eq('id', submission.id);

  // Nothing readable survived. The files are still on the record, so say what
  // happened rather than letting extraction fail on an empty message.
  if (!contentBlocks.length) {
    res.status(200).json({
      ok: true,
      id: submission.id,
      token: submission.access_token,
      scorecard: null,
      error_message: tooLarge.length
        ? `${tooLarge.join(', ')} ${tooLarge.length === 1 ? 'is' : 'are'} too large to audit — the `
          + `limit is ${MAX_CLOSING_TOTAL_MB}MB across everything you attach. Upload your Closing `
          + 'Disclosure on its own first, then add the rest. Nothing has been charged.'
        : 'We could not retrieve the documents you uploaded. Please attach them again — nothing has been charged.',
    });
    return;
  }

  // With several files we classify first — one small call — then fully extract
  // only the Closing Disclosure. Extracting every document at the free stage
  // would multiply the cost of an unauthenticated endpoint, and the Loan
  // Estimates and contract are not needed until the paid analysis runs.
  let documents = [{ index: 0, document_type: null }];
  let primaryIndex = 0;
  if (contentBlocks.length > 1) {
    try {
      documents = await classifyDocuments(ANTHROPIC_API_KEY, contentBlocks);
      const primary = documents.find((d) => PRIMARY_TYPES.includes(d.document_type));
      if (primary) primaryIndex = primary.index;
    } catch (err) {
      // Classification failing is not fatal — fall back to treating the first
      // file as the Closing Disclosure, which is what the single-file path does.
      // Logged anyway: a persistent failure here silently sends multi-file
      // uploads down the single-file path, and nothing else would show it.
      console.error('[closing-scorecard] document classification failed:', err && err.message);
      documents = [{ index: 0, document_type: null }];
    }
  }

  let extraction;
  try {
    extraction = await extractClosingDisclosure(ANTHROPIC_API_KEY, [contentBlocks[primaryIndex]]);
  } catch (err) {
    // This catch used to swallow the error entirely. It is the single failure
    // the customer sees most often and the one with the least information
    // behind it: when `temperature: 0` was shipped, every extraction failed for
    // forty minutes and this message was the only symptom, so the cause was
    // invisible in the logs. Never silent again.
    console.error('[closing-scorecard] extraction failed:', err && err.message);

    // "It may be a scan quality issue" is actively wrong when the API returned
    // 401, 429 or 500 — the customer rescans a perfectly good document, fails
    // again, and concludes the product does not work. The extractor puts the
    // HTTP status in the message, so tell them the truth about whose problem
    // it is.
    // Nearly any HTTP status back from the API is our problem. A 400 usually
    // means we sent a malformed request — which is precisely what `temperature:
    // 0` was, and for forty minutes it told customers holding perfect PDFs to
    // go and find a better scan.
    //
    // But not EVERY 400. A 400 that names the image or document is the API
    // telling us the bytes the customer sent cannot be decoded: a corrupt PDF,
    // a truncated scan, a file whose extension lies about its contents.
    // Sweeping those into "temporarily unavailable, try again in a few minutes"
    // sends the customer round a loop that cannot terminate — the same file
    // fails the same way forever, and we told them to keep trying it. That is
    // what happened to every iPhone HEIC photo uploaded here. Unsupported
    // formats no longer reach this point (they are refused by name at upload),
    // so what is left is a bad file rather than a bad file type.
    const msg = String((err && err.message) || '');
    const hadStatus = /Anthropic API error \d{3}/.test(msg);
    const badRequest = /Anthropic API error 400/.test(msg);
    const blamesTheFile =
      /\b(image|document|media[_ ]type|base64|decode|unsupported|could not process)\b/i.test(msg);
    const ourFault = hadStatus && !(badRequest && blamesTheFile);

    res.status(200).json({
      ok: true,
      id: submission.id,
      token: submission.access_token,
      scorecard: null,
      error_message: ourFault
        ? 'Our document reader is temporarily unavailable. This is on our side, not your '
          + 'document \u2014 please try again in a few minutes. Nothing has been charged.'
        : 'We could not read that document automatically. It may be a scan quality issue, or the '
          + 'file may be damaged. Try uploading a clearer copy, or the original PDF from your '
          + 'lender rather than a photo. Nothing has been charged.',
    });
    return;
  }

  // The customer uploaded something we cannot audit. Say so now, for free,
  // rather than after taking their money. An ALTA Settlement Statement IS
  // accepted — it is the title company's own form and is routinely mistaken for
  // the Closing Disclosure, so turning it away would lose customers who are
  // holding a perfectly usable document.
  if (!ACCEPTED_DOCUMENT_TYPES.includes(extraction.document_type)) {
    await admin
      .from('navigator_submissions')
      .update({
        // referral_code is repeated in every one of these writes because they
        // REPLACE form_data rather than merge into it. Drop it from one and the
        // affiliate stops being paid for that customer, silently.
        form_data: { stage: 'scorecard', ip_hash: ipHash, referral_code: referralCode, extraction, wrong_document: true },
        updated_at: new Date().toISOString(),
      })
      .eq('id', submission.id);

    res.status(200).json({
      ok: true,
      id: submission.id,
      token: submission.access_token,
      scorecard: null,
      error_message:
        (DOCUMENT_LABELS[extraction.document_type]
          // Named type: tell them what we think it is.
          ? `That looks like a ${DOCUMENT_LABELS[extraction.document_type]}, which we cannot audit on its own. `
          // Unrecognised: say we could not identify it, rather than the previous
          // "That looks like a document, which we cannot audit" — which was both
          // broken English and unhelpful.
          : 'We could not identify that document. ') +
        'We need either your Closing Disclosure — the five-page form headed "Closing Disclosure" that ' +
        'your lender sends at least three business days before closing — or your settlement agent\'s ' +
        'ALTA Settlement Statement. Upload either and we will take another look.',
    });
    return;
  }

  // The classifier only saw the other files; make sure the primary reflects what
  // full extraction actually found, so the tier is based on real types.
  const classified = documents.map((d) =>
    d.index === primaryIndex ? { ...d, document_type: extraction.document_type } : d);
  const tier = determineTier(classified);

  // Tolerance testing runs HERE, in the free scorecard, when Loan Estimates were
  // uploaded — not only in the paid report.
  //
  // The flag count is the entire basis of the purchase decision. A count that
  // silently excludes the analysis the customer is paying extra for is not a
  // basis, it is a guess. Extracting the Loan Estimates costs a model call each,
  // which is why this is limited to people who actually uploaded them — a fair
  // proxy for intent — and the rate limiter still caps the exposure.
  //
  // The records are stored so the paid report reuses them instead of paying to
  // read the same PDFs twice.
  let loanEstimates = null;
  let leAddressMismatch = null;
  const leIndexes = classified
    .filter((d) => d.document_type === 'loan_estimate')
    .map((d) => d.index)
    .filter((i) => typeof i === 'number' && contentBlocks[i]);

  if (leIndexes.length) {
    const records = [];
    for (const i of leIndexes) {
      try {
        const raw = await extractLoanEstimate(ANTHROPIC_API_KEY, contentBlocks[i]);
        if (raw && raw.is_loan_estimate !== false && (raw.charges || []).length) {
          records.push(toLoanEstimateRecord(raw, `LE${records.length + 1}`));
        }
      } catch (err) {
        console.error('[closing-scorecard] loan estimate extraction failed:', err.message);
      }
    }

    // The address check runs on every Loan Estimate we managed to read,
    // including the ones dropped below for having no issue date.
    //
    // A customer uploaded a Closing Disclosure for 2526 Heath Place, Reston VA
    // alongside a Loan Estimate for 17709 Sunrise Dr, Lutz FL. The estimate was
    // dropped for want of an issue date, so the identity comparison never ran
    // and the page told them we "could not read your Loan Estimate clearly
    // enough" — sending them off to hunt for a better scan of a document for
    // the wrong house. The engine could not have told them: it never saw the
    // record. Wrong document is a different problem from unreadable document,
    // and it is the one the customer can actually fix.
    //
    // Reported only when EVERY estimate read disagrees with the Closing
    // Disclosure. One matching estimate among several means the right document
    // is present and the comparison can run.
    const addressMismatches = records
      .map((r) => checkTransactionMatch(extraction, r).mismatches
        .find((m) => m.field === 'property address' && m.hard))
      .filter(Boolean);
    if (records.length && addressMismatches.length === records.length) {
      leAddressMismatch = {
        cd: addressMismatches[0].cd || null,
        le: addressMismatches[0].le || null,
      };
    }

    // selectBaseline orders revisions by issue date. Without one we cannot
    // establish which Loan Estimate governs, and guessing a baseline is worse
    // than declining to test.
    const dated = records.filter((r) => r.dateIssued);
    if (dated.length) loanEstimates = dated;
  }

  // The purchase contract, extracted here for the same reason the Loan Estimates
  // are: the flag count must include the analysis the $59 tier is sold on.
  // Before this, contract_terms was read in three places and written in none.
  let contractTerms = null;
  let contractMismatch = null;
  let contractLowConfidence = 0;
  // True once a contract has been parsed AND matched to this Closing Disclosure.
  // A parsed contract with no terms is empty, not unreadable, and the two must
  // not be told to the customer in the same words.
  let contractParsed = false;
  const contractIndexes = classified
    .filter((d) => d.document_type === 'purchase_contract')
    .map((d) => d.index)
    .filter((i) => typeof i === 'number' && contentBlocks[i]);

  for (const i of contractIndexes) {
    try {
      const raw = await extractPurchaseContract(ANTHROPIC_API_KEY, contentBlocks[i]);
      if (!raw || raw.is_purchase_contract === false) continue;

      // Same identity guard as the Loan Estimates. A contract for a different
      // property would report every negotiated credit as missing.
      const match = checkTransactionMatch(extraction, {
        propertyAddress: raw.property_address || null,
        lenderName: null,
        borrowerNames: raw.buyer_names || null,
      });
      if (!match.sameTransaction) {
        contractMismatch = match.mismatches.filter((m) => m.hard);
        continue;
      }
      contractParsed = true;

      // A barely legible scan still yields SOME terms, and a misread seller
      // credit becomes a confident "your credit is missing" finding — money
      // invented out of a bad photograph. That is the worst thing this product
      // can do, so terms read with low confidence are dropped and the customer
      // is told the contract could not be used rather than charged for it.
      const terms = toContractTerms(raw).filter((t) => {
        const c = typeof t.confidence === 'number' ? t.confidence : 1;
        if (c < CONTRACT_CONF_THRESHOLD) { contractLowConfidence += 1; return false; }
        return true;
      });
      if (terms.length) contractTerms = [...(contractTerms || []), ...terms];
    } catch (err) {
      console.error('[closing-scorecard] purchase contract extraction failed:', err.message);
    }
  }

  // Answers the customer has ALREADY given travel with the upload.
  //
  // They used to be read only from stored form_data, which is empty on every
  // new submission — and adding a Loan Estimate creates a new submission. So a
  // customer who answered the property-type question, then uploaded their LE,
  // was told the question was still unanswered and two checks were still
  // blocked on it. Re-posting the answers afterwards patched the symptom and
  // left the race; accepting them here means the first scorecard rendered is
  // already correct.
  const stored = (submission.form_data || {}).answers || {};
  const answers = { ...stored };
  if (PROPERTY_TYPES.includes(body.property_type)) answers.property_type = body.property_type;
  if (PROVIDER_LIST_ANSWERS.includes(body.provider_list)) answers.provider_list = body.provider_list;
  // The document-only service. It runs the same engine with benchmarking
  // absent rather than merely disabled, adds the page 5 loan-math checks, and
  // returns a scorecard whose denominator is CHECKS rather than fees with rate
  // data. The tier it computes is ignored here: the block below already has
  // richer downgrade reasons because it can see which uploads were unusable.
  // Read fine, matched this closing, nothing discarded for low confidence, and
  // no terms in it. That is a contract with no seller credits -- an ordinary
  // outcome, not a failed upload.
  const contractEmpty = Boolean(
    contractParsed && !contractTerms && !contractLowConfidence
    && !(contractMismatch && contractMismatch.length)
  );

  const audited = runDocumentAudit({
    extraction,
    answers,
    loanEstimates,
    contractTerms,
    unusableDocuments: [
      ...(leIndexes.length && !loanEstimates ? ['loan_estimate'] : []),
      // Only when the contract could not be USED. A contract that read cleanly
      // and states nothing is reported as empty below instead.
      ...(contractIndexes.length && !contractTerms && !contractEmpty
        ? ['purchase_contract'] : []),
    ],
    emptyDocuments: contractEmpty ? ['purchase_contract'] : [],
  });
  const { findings, skipped } = audited;

  // Tolerance testing needs charges on BOTH sides. Reading the Loan Estimates is
  // only half of it — if the Closing Disclosure has no charge lines (a page-1
  // excerpt, a scan missing page 2), 22 Loan Estimate charges get compared to an
  // empty list and produce nothing. Reporting that as "no fee rose beyond what
  // the rules permit" is a silent pass on a test that never ran, which is worse
  // than reporting nothing at all.
  const cdChargeCount = (extraction.line_items || []).length;

  // The audit refuses to compare documents describing different loans. That
  // refusal was recorded in checks_skipped but never surfaced, so a customer who
  // uploaded the wrong Loan Estimate saw an ordinary scorecard and no reason to
  // fix it. The check worked; the telling did not.
  const transactionMismatch = skipped.some((x) => /different loan/.test(x));
  const toleranceTested = Boolean(loanEstimates) && cdChargeCount > 0 && !transactionMismatch;
  const contractReconciled = Boolean(contractTerms && contractTerms.length);

  // The tier was decided by which document TYPES were uploaded, before anyone
  // knew whether those documents could be used. A Loan Estimate for a different
  // loan, or a contract we could not read, still moved the price to $59 — and
  // the scorecard then listed the very check being charged for under "checks we
  // could not run". Charge for analysis that ran, not for a file that arrived.
  const usableUpgrades = (toleranceTested ? 1 : 0) + (contractReconciled ? 1 : 0);
  const effectiveTier = usableUpgrades
    ? { ...tier, upgrade_documents: usableUpgrades }
    : {
        ...TIERS_BASIC,
        has_loan_estimate: tier.has_loan_estimate,
        has_purchase_contract: tier.has_purchase_contract,
        upgrade_documents: 0,
        // The page needs to distinguish "you uploaded nothing extra" from
        // "you uploaded something extra and it did not work", because the
        // second case needs an explanation and a way to fix it.
        downgraded_from_full: tier.id === 'full',
      };

  const scorecard = {
    ...audited.scorecard,
    coverage_by_group: audited.coverage_by_group,
    tier: effectiveTier,
    tolerance_tested: toleranceTested,
    // Ordered most specific first. An address that does not match is the one
    // reason the customer can act on without guessing, so it outranks both
    // "different loan" and "unreadable".
    tolerance_blocked_reason: leAddressMismatch
      ? 'different_address'
      : transactionMismatch
        ? 'different_loan'
        : (loanEstimates && !cdChargeCount)
          ? 'no_cd_charges'
          : (leIndexes.length && !loanEstimates ? 'le_unreadable' : null),
    address_mismatch: leAddressMismatch,
    // Surfaced so the page can tell the customer which checks did not run and
    // why, rather than leaving it to a silent count.
    checks_skipped_detail: skipped,
    contract_reconciled: contractReconciled,
    contract_terms_read: contractTerms ? contractTerms.length : 0,
    contract_uploaded: contractIndexes.length,
    contract_mismatch: contractMismatch,
    contract_low_confidence: contractLowConfidence,
    transaction_mismatch: transactionMismatch
      ? {
          fields: ((findings.find((f) => f.checkId === 'TRID_TRANSACTION_MISMATCH') || {}).detail || {}).mismatches || [],
          cd_lender: extraction.lender_name || null,
          le_lender: (loanEstimates && loanEstimates[0] && loanEstimates[0].lenderName) || null,
        }
      : null,
    loan_estimates_read: loanEstimates ? loanEstimates.length : 0,
    loan_estimates_uploaded: leIndexes.length,
    cd_charge_lines: cdChargeCount,
  };

  await admin
    .from('navigator_submissions')
    .update({
      form_data: {
        stage: 'scorecard',
        ip_hash: ipHash,
        referral_code: referralCode,
        extraction,
        scorecard,
        documents: classified,
        tier,
        loan_estimates: loanEstimates,
        contract_terms: contractTerms,
        answers,
      },
      updated_at: new Date().toISOString(),
    })
    .eq('id', submission.id);

  // A way back in, for the customer who closes the tab to think about it.
  //
  // Deliberately after the row is written and deliberately not awaited into the
  // response path: the scorecard is on screen either way, and an email problem
  // must never delay or fail the thing the customer is waiting for. Only sent
  // when they gave an address — a run without one stays tab-only, which is what
  // not typing an email means.
  emailScorecardLink(admin, {
    id: submission.id,
    access_token: submission.access_token,
    email,
    form_data: { stage: 'scorecard' },
  }).catch((err) => console.error('[closing-scorecard] resume link email failed:', err.message));

  res.status(200).json({
    ok: true,
    id: submission.id,
    token: submission.access_token,
    scorecard,
    // So the page can say "we have emailed you a link back to this" rather
    // than leaving the customer to discover it.
    resume_link_emailed: Boolean(email),
  });
};
