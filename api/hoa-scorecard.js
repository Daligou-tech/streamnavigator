// Free HOA Reserve Health Check.
//
// Mirrors the free pre-payment scorecard that already fronts Closing
// Navigator (api/closing-scorecard.js): show a real, cited result first, then
// ask for money. The two nearest competitors both give a buyer their first
// report free; this product was asking $79 from an unknown brand before the
// customer had seen anything at all.
//
// WHAT THE FREE CHECK READS: exactly two documents — the reserve study and
// the budget. Not a design compromise, three deliberate reasons:
//
//   * Cost. This endpoint is unauthenticated and pre-payment. A full package
//     is 200+ pages and roughly a dollar of model input per run; two
//     documents is a fraction of that, and the rate limits below bound the
//     rest.
//   * Availability. Those two are in essentially every resale package in
//     every state, so the free check works for everyone rather than only for
//     buyers whose seller was generous.
//   * It teaches. Naming the two documents that matter most is useful to a
//     buyer even if they never pay.
//
// WHAT IT DELIBERATELY WITHHOLDS: per-unit exposure, every concern after the
// first, the questions to send the HOA, and the pre-contingency checklist.
//
// A buyer may attach the rest of their package at the same time. Those files
// are stored on the submission but not read by the free check, which does two
// things: the "we have not read these" line becomes a fact about their actual
// documents rather than a marketing line, and paying converts THIS submission
// rather than starting a new one — so nobody re-uploads a 30MB reserve study
// to buy the report. The Stripe webhook flips this same row to 'paid' and the
// job worker then reads everything attached to it.

'use strict';

const { getSupabaseAdmin } = require('./_lib/supabaseAdmin');
const { checkScorecardRateLimit, hashIp, clientIp, LIMITS } = require('./_lib/rate-limit');
const { canTakePaidWork } = require('./_lib/provider-health');
const { claudeFetch, documentSource } = require('./_lib/claude');
const { isStagingPath, MAX_DIRECT_FILE_BYTES } = require('./_lib/upload-limits');
const {
  runToCompletion,
  harvestCitations,
  displayName,
  guessMediaType,
  HOA_MODEL,
  HOA_RUBRIC,
  HONESTY_RULES,
} = require('./_lib/hoa-engine');

const {
  known, usd, pct, reserveFields, NO_ARITHMETIC, reserveStrings, fillPlaceholders, reserveTest,
} = require('./_lib/hoa-figures');
const { isTestEmail } = require('./_lib/test-submissions');
const { emailScorecardLink } = require('./_lib/scorecard-link');

const AnthropicSDK = require('@anthropic-ai/sdk');
const Anthropic = AnthropicSDK.default || AnthropicSDK;
const { toFile } = AnthropicSDK;

// Tighter than the Closing scorecard's. A reserve study is a much larger
// document than a Closing Disclosure, so each free HOA check costs several
// times more to run. Worst case at these numbers is a bounded daily spend
// rather than an open tab.
const HOA_SCORECARD_LIMITS = {
  EMAIL_PER_HOUR: 3,
  EMAIL_PER_DAY: 6,
  IP_PER_HOUR: 6,
  IP_PER_DAY: 12,
  GLOBAL_PER_DAY: 80,
};

// One pass, so effort is lower than the paid report's xhigh. It copies figures
// and api/_lib/hoa-figures.js does the arithmetic, so the depth that matters for the paid analysis is not needed here.
const SCORECARD_EFFORT = 'medium';
const MAX_TOKENS = 16000;
const MAX_DOCS = 2;

// The documents a complete HOA package normally contains. Returned to the
// customer as a checklist of what to make sure they have, which is useful to
// them whether or not they ever pay.
//
// Deliberately NOT framed as a legal entitlement. This list used to say it was
// "what a resale package is required to contain in Virginia, and largely in
// Maryland and DC" — a statement about three jurisdictions' law, made by a
// product that reads documents and knows nothing about where the property is.
// What the buyer is owed, and when, is their agent's or attorney's answer.
const RESALE_PACKAGE_ITEMS = [
  'Reserve study',
  'Current budget',
  'Financial statements',
  'Board meeting minutes',
  'Insurance summary or declarations page',
  'Special assessment and capital expenditure disclosure',
  'Litigation disclosure',
  'CC&Rs, bylaws and rules',
];

// Files beyond the two the free check reads are stored on the submission and
// analysed only if the customer buys the report.
const MAX_EXTRA_DOCS = 10;

const SCORECARD_TOOL_NAME = 'submit_reserve_health_check';

const SCORECARD_TOOL = {
  name: SCORECARD_TOOL_NAME,
  description: 'Submit the free reserve health check for this association.',
  strict: true,
  input_schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      ...reserveFields({ cited: false }),
      unit_count: { type: 'number', description: 'Units in the association, as printed, or -1.' },
      largest_project: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          year: { type: 'string' },
          cost: { type: 'number', description: 'Dollars as printed, or -1.' },
        },
        required: ['name', 'year', 'cost'],
      },
      top_concern: {
        type: 'object',
        additionalProperties: false,
        description: 'The single most important concern visible in these two documents. Shown free.',
        properties: {
          concern: { type: 'string' },
          detail: { type: 'string', description: 'Two or three sentences a homebuyer would understand.' },
        },
        required: ['concern', 'detail'],
      },
      further_concern_count: {
        type: 'integer',
        description: 'How many ADDITIONAL concerns you can see in these two documents beyond top_concern. Count honestly — 0 if there genuinely are none. Do not inflate it.',
      },
      quote: {
        type: 'string',
        description: 'One short line copied EXACTLY from one of the documents that most directly supports the percent funded or the funding gap. Checked against the source and discarded if it does not match.',
      },
      // The free check answers one question completely and, until this field
      // existed, said nothing about the questions it had not asked. A buyer
      // whose reserves look healthy was therefore given a free answer and no
      // reason to go further — while the documents that decide whether they can
      // rent the unit out, or whether the board has already discussed an
      // assessment, sat unread.
      //
      // This is not a sales hook. It is the honest shape of what two documents
      // can and cannot establish, and it happens to be the reason to read the
      // rest.
      open_questions: {
        type: 'array',
        description: 'Two to four specific questions that THESE TWO DOCUMENTS RAISE BUT CANNOT SETTLE, '
          + 'each naming the document that would settle it. Ground every one in something actually '
          + 'visible here — a component with no funding plan named, a contribution that changed, a '
          + 'reference to a study or a vote you cannot see. Never generic ("you should read the '
          + 'minutes"). If the two documents genuinely raise nothing further, return an empty array '
          + 'rather than inventing a question.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            question: { type: 'string', description: 'The question, in a homebuyer’s words.' },
            needs: { type: 'string', description: 'The document that would answer it, e.g. "the meeting minutes", "the bylaws".' },
            why: { type: 'string', description: 'One line on what prompted it, citing what you saw.' },
          },
          required: ['question', 'needs', 'why'],
        },
      },
    },
    required: [
      ...Object.keys(reserveFields({ cited: false })), 'unit_count', 'largest_project',
      'top_concern', 'further_concern_count', 'quote', 'open_questions',
    ],
  },
};

const SYSTEM = `You are producing a FREE reserve health check for a homebuyer who is inside their HOA contingency period — often only three days long. They have given you at most two documents: a reserve study and a budget.

This is a free sample of a paid report. It must be genuinely useful on its own and completely honest. It must never overstate risk to sell the paid version, and it must never manufacture a concern that is not in these documents. If the association looks healthy, say so plainly — that is a real and valuable answer for a buyer.

${HOA_RUBRIC}

${HONESTY_RULES}

WHAT TO DO

Copy out the reserve position: what each reserve pool holds and its fully funded balance, what the budget actually contributes and what the study recommends, the budget's income from assessments, and the largest capital project ahead.

${NO_ARITHMETIC}

In the concern, write {{percent_funded}}, {{contribution_shortfall}} or {{largest_job_per_unit}} where you need one of those figures and the documents give what is behind it. Our code puts the number in.

You have seen two documents, not the building. Say what the study schedules, never that no major work is due: an inspection or the board minutes may say otherwise, and you have not seen either.

Then name the single most important concern these two documents show, and count honestly how many further concerns you can see. That count is shown to the customer as a number only.

Then fill open_questions. Two documents cannot settle everything, and saying so precisely is more useful to a buyer inside a three-day contingency than a clean-looking answer that quietly leaves the rest unasked. Ground each question in something you actually saw — a component listed with no funding plan, a contribution that changed between years, a reference to a vote or a study you cannot see. A question that would apply to any association at all is not worth their attention; leave the array empty rather than writing one.

BEFORE calling the tool, write two or three sentences quoting the exact lines you used for the reserve figures. Citations are enabled on the documents, so quoting attaches a verifiable source to this check — without it the customer has no way to confirm the numbers are real. Then call ${SCORECARD_TOOL_NAME}.`;

function checkRequest(documentBlocks, names) {
  return {
    system: SYSTEM,
    maxTokens: MAX_TOKENS,
    effort: SCORECARD_EFFORT,
    tools: [SCORECARD_TOOL],
    expectToolName: SCORECARD_TOOL_NAME,
    messages: [{
      role: 'user',
      content: [...documentBlocks, { type: 'text', text: `Documents provided for this free check: ${names.join(', ')}.` }],
    }],
  };
}

// Adds the worked-out figures under the names the page reads, which are the
// names results saved before this carried.
function scorecardFigures(sc) {
  const units = known(sc.unit_count) ? sc.unit_count : 0;
  const { pos, figures } = reserveStrings(sc, units);
  const job = sc.largest_project || {};
  figures.largest_job_per_unit = job.cost > 0 && units ? usd(job.cost / units) : '';
  fillPlaceholders(sc, figures);

  // Written here, because a model given only a study and a budget once told a
  // buyer that no major work was due, while the inspection it had not seen
  // ordered $1,440,000 of repairs.
  const cost = job.cost > 0 ? ` at ${usd(job.cost)}` : '';
  sc.headline = [
    pos.percent === null ? "These documents don't say how well funded the reserves are." : `The reserves are ${pct(pos.percent)} funded.`,
    job.name && `The largest job these documents list is ${job.name}${cost}${job.year ? `, planned for ${job.year}` : ''}.`,
    "We haven't seen a structural inspection or the board minutes, which can show work that isn't listed here.",
  ].filter(Boolean).join(' ');

  const weak = pos.weakest && pos.weakest.percent < 30 ? pos.weakest : null;
  sc.band = pos.percent === null && !weak ? 'Cannot assess'
    : weak || pos.percent < 30 ? 'Weak' : pos.percent <= 70 ? 'Fair' : 'Strong';
  sc.percent_funded_basis = [
    pos.percent === null ? 'These documents do not give both a reserve balance and a fully funded balance.'
      : pos.balance !== null && pos.fully ? `${usd(pos.balance)} held against a fully funded balance of ${usd(pos.fully)}.`
        : 'As printed in the documents.',
    weak && pos.percent >= 30 && `Rated Weak because the ${weak.name} pool is ${pct(weak.percent)} funded on its own.`,
    ...sc.notes,
  ].filter(Boolean).join(' ');
  sc.funding_gap = figures.contribution_shortfall && pos.recommended > pos.contributed
    ? `The budget puts in ${sc.annual_contribution} a year and the study recommends ${sc.recommended_contribution}: ${figures.contribution_shortfall} a year short.` : '';
  sc.units = units ? units.toLocaleString('en-US') : '';
  sc.largest_project = { name: job.name || '', year: job.year || '', cost: job.cost > 0 ? usd(job.cost) : '', per_unit: figures.largest_job_per_unit };
  const test = reserveTest(pos.contributed, sc.budget);
  sc.reserve_test = { result: test.result, share: test.share === null ? '' : pct(test.share) };
  return sc;
}

function normalize(v) {
  return String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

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

  const email = typeof body.email === 'string' ? body.email.trim().slice(0, 320) : '';
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ ok: false, error: 'That email address doesn’t look right.' });
    return;
  }

  const uploadedPaths = Array.isArray(body.uploadedPaths)
    ? body.uploadedPaths.filter((p) => typeof p === 'string').slice(0, MAX_DOCS)
    : [];

  if (!uploadedPaths.length) {
    res.status(400).json({ ok: false, error: 'Attach your reserve study to run the free check.' });
    return;
  }
  if (uploadedPaths.some((p) => !isStagingPath(p))) {
    res.status(400).json({ ok: false, error: 'One of those uploads could not be verified. Please re-attach your files.' });
    return;
  }

  // Stored on the submission, not read by the free check.
  const extraPaths = Array.isArray(body.extraPaths)
    ? body.extraPaths.filter((p) => typeof p === 'string').slice(0, MAX_EXTRA_DOCS)
    : [];
  if (extraPaths.some((p) => !isStagingPath(p))) {
    res.status(400).json({ ok: false, error: 'One of those uploads could not be verified. Please re-attach your files.' });
    return;
  }

  const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
  if (!ANTHROPIC_API_KEY) {
    res.status(500).json({ ok: false, error: 'The free check is temporarily unavailable. Please try again shortly.' });
    return;
  }

  // Said before anything is stored: a check we cannot run should not cost the
  // customer one of their attempts.
  const health = await canTakePaidWork('hoa');
  if (!health.ok) {
    res.status(503).json({ ok: false, error: 'The free check is temporarily unavailable. This is on our side, not your documents. Please try again later.' });
    return;
  }

  const admin = getSupabaseAdmin();

  // Checked before the row is inserted and before the model is called, so a
  // blocked request costs nothing and leaves no record to inflate the next
  // count.
  const ipHash = hashIp(clientIp(req));
  const limit = await checkScorecardRateLimit(
    admin,
    { email: email || null, ipHash, product: 'hoa' },
    Object.assign({}, LIMITS, HOA_SCORECARD_LIMITS),
  );
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterMinutes * 60));
    res.status(429).json({ ok: false, error: limit.message });
    return;
  }

  const { data: submission, error: insertError } = await admin
    .from('navigator_submissions')
    .insert({
      product: 'hoa',
      email: email || null,
      // Analytics marker only — see api/_lib/test-submissions.js.
      is_test: isTestEmail(email),
      // stage:'scorecard' keeps this row out of the paid pipeline. The HOA
      // job worker only claims rows at status 'paid', and this row stays at
      // its default, so the cron will never pick it up and bill for it.
      form_data: { stage: 'scorecard', ip_hash: ipHash },
    })
    .select('id, access_token')
    .single();

  if (insertError || !submission) {
    res.status(500).json({ ok: false, error: 'Could not save your submission. Please try again.' });
    return;
  }

  const client = new Anthropic({ apiKey: ANTHROPIC_API_KEY, fetch: claudeFetch });
  const uploadedFileIds = [];
  const filePaths = [];

  try {
    // Claims a staged upload onto this submission. Everything the customer
    // attached is claimed, including the files the free check will not read —
    // they are what the paid report analyses if this submission is bought.
    async function claim(stagedPath) {
      const objectName = stagedPath.slice(stagedPath.lastIndexOf('/') + 1);
      const originalName = objectName.split('__').slice(1).join('__') || objectName;
      const destination = `hoa/${submission.id}/${Date.now()}-${originalName}`;
      const { error: moveError } = await admin.storage
        .from('navigator-uploads')
        .move(stagedPath, destination);
      if (moveError) return null;
      filePaths.push(destination);
      return { destination, originalName };
    }

    const notAnalysed = [];
    for (const stagedPath of extraPaths) {
      const claimed = await claim(stagedPath);
      if (claimed) notAnalysed.push(displayName(claimed.destination));
    }

    const documentBlocks = [];
    for (const stagedPath of uploadedPaths) {
      const claimed = await claim(stagedPath);
      if (!claimed) continue;
      const { destination, originalName } = claimed;

      const { data: blob, error: downloadError } = await admin.storage
        .from('navigator-uploads')
        .download(destination);
      if (downloadError || !blob) continue;

      const buffer = Buffer.from(await blob.arrayBuffer());
      if (buffer.length > MAX_DIRECT_FILE_BYTES) continue;

      const mediaType = guessMediaType(destination);
      const title = displayName(destination);
      const { source, fileId } = await documentSource(client, {
        buffer, mediaType, toUpload: () => toFile(buffer, originalName, { type: mediaType }),
      });
      if (fileId) uploadedFileIds.push(fileId);

      documentBlocks.push(
        mediaType === 'application/pdf'
          ? { type: 'document', source, title, citations: { enabled: true } }
          : { type: 'image', source },
      );
    }

    if (filePaths.length) {
      await admin
        .from('navigator_submissions')
        .update({ file_paths: filePaths, updated_at: new Date().toISOString() })
        .eq('id', submission.id);
    }

    if (!documentBlocks.length) {
      res.status(400).json({ ok: false, error: 'Could not read those documents. Try the original PDF rather than a photo of it.' });
      return;
    }

    const { toolInput, response, usage } = await runToCompletion(client, checkRequest(documentBlocks, filePaths.map(displayName)));

    const evidence = harvestCitations(response.content);

    // Same guarantee as the paid report: a quote the model wrote is only
    // shown if it appears verbatim in text the citation system returned.
    const scorecard = scorecardFigures(toolInput || {});
    const haystack = evidence.map((c) => normalize(c.cited_text)).join('   ');
    const needle = normalize(scorecard.quote);
    const quoteVerified = Boolean(needle) && haystack.includes(needle);
    if (!quoteVerified) scorecard.quote = '';

    // Everything the page needs to draw the result, stored so that
    // api/hoa-scorecard-resume.js can return the same thing later.
    const result = {
      scorecard,
      evidence: evidence.slice(0, 3),
      quote_verified: quoteVerified,
      documents_analysed: documentBlocks.length,
      not_analysed: notAnalysed,
      resale_package_checklist: RESALE_PACKAGE_ITEMS,
    };
    const formData = {
      stage: 'scorecard', ip_hash: ipHash, ...result, model_usage: { free_check: usage },
    };
    const { error: saveError } = await admin
      .from('navigator_submissions')
      .update({ form_data: formData, updated_at: new Date().toISOString() })
      .eq('id', submission.id);

    // Awaited, so the page only says "we emailed you" when we did. It never
    // throws, and it is skipped when there is no saved result to come back to.
    const emailed = saveError ? 'not_saved' : await emailScorecardLink(admin, {
      id: submission.id,
      access_token: submission.access_token,
      product: 'hoa',
      email,
      form_data: formData,
    });

    res.status(200).json({
      ok: true,
      id: submission.id,
      token: submission.access_token,
      ...result,
      resume_link_emailed: emailed === 'sent',
    });
  } catch (err) {
    console.error('[hoa-scorecard]', err.message);
    res.status(500).json({ ok: false, error: 'The free check could not be completed. Please try again in a few minutes.' });
  } finally {
    await Promise.all(uploadedFileIds.map((id) =>
      client.files.delete(id).catch(() => {}),
    ));
  }
};

module.exports.__internal = { checkRequest, scorecardFigures, SCORECARD_TOOL };
