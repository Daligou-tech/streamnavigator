// Reopening a free scorecard, and the link that gets you back to it.
//
// The scorecard used to live in one browser tab and nowhere else. Closing it —
// to think, or to show a spouse on a phone — meant re-uploading the largest
// document the customer will sign this decade, at exactly the moment they were
// deciding whether to pay. That is the most expensive friction in the product.
//
// What makes the way back safe is that it needs the submission's access token.
// A submission id alone must get nothing, because ids travel: in a URL a
// customer pastes into a chat, in a screenshot, in a support email. These tests
// are mostly about that.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { scorecardLink, emailScorecardLink, __internal } = require('../api/_lib/scorecard-link');

// --- the link ---------------------------------------------------------------

test('the link carries both the id and the access token', () => {
  const link = scorecardLink({ id: 'sub-123', access_token: 'tok-abc' });
  assert.match(link, /\/closing-scorecard\?/);
  assert.match(link, /id=sub-123/);
  assert.match(link, /t=tok-abc/);
});

test('the email says plainly that nothing has been charged', () => {
  // It is an unsolicited email about a free thing, arriving from a brand the
  // customer has not paid. Leading them to wonder whether they have been
  // billed is the fastest way to make it read as spam.
  const body = __internal.body('https://streamnavigator.ai/closing-scorecard?id=x&t=y');
  assert.match(body, /nothing has been charged/i);
  assert.match(body, /still free|is yours either way|free scorecard/i);
});

test('the email tells them to treat the link like the document', () => {
  const body = __internal.body('https://example.test/x');
  assert.match(body, /private/i);
});

test('an HOA link opens the HOA page, and its email never mentions closing', () => {
  assert.match(scorecardLink({ id: 'a', access_token: 'b', product: 'hoa' }), /\/hoa-scorecard\?id=a&t=b$/);
  assert.doesNotMatch(__internal.body('https://example.test/x', 'hoa'), /closing/i);
});

test('sending the link keeps the saved result it leads back to', async () => {
  // The marker is written into form_data. Closing used to pass a stub here,
  // which replaced the whole saved scorecard and left the link opening nothing.
  let written = null;
  const admin = { from: () => ({ update: (row) => { written = row; return { eq: async () => ({ error: null }) }; } }) };
  const before = [process.env.RESEND_API_KEY, process.env.RESEND_FROM_EMAIL, global.fetch];
  process.env.RESEND_API_KEY = 'x';
  process.env.RESEND_FROM_EMAIL = 'a@example.test';
  global.fetch = async () => ({ ok: true });
  try {
    const outcome = await emailScorecardLink(admin, {
      id: 'a', access_token: 'b', product: 'hoa', email: 'c@example.test', form_data: { scorecard: { band: 'Weak' } },
    });
    assert.equal(outcome, 'sent');
  } finally {
    global.fetch = before[2];
    for (const [i, k] of ['RESEND_API_KEY', 'RESEND_FROM_EMAIL'].entries()) {
      if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i];
    }
  }
  assert.deepEqual(written.form_data.scorecard, { band: 'Weak' });
  assert.ok(written.form_data[__internal.MARKER]);

  const source = require('node:fs').readFileSync(require.resolve('../api/closing-scorecard'), 'utf8');
  const call = source.slice(source.indexOf('  emailScorecardLink(admin'));
  assert.match(call.slice(0, 250), /form_data: formData,/);
});

// --- the endpoint -----------------------------------------------------------

function makeAdmin(row) {
  const calls = [];
  return {
    calls,
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        single() {
          calls.push('select');
          return Promise.resolve(row ? { data: row, error: null } : { data: null, error: new Error('not found') });
        },
      };
    },
  };
}

function makeRes() {
  return {
    statusCode: null,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
}

// The handler reaches for the real Supabase client, so it is loaded with the
// module cache primed the way the other API tests do it.
function loadHandler(row, name = 'closing-scorecard-resume') {
  const adminPath = require.resolve('../api/_lib/supabaseAdmin');
  const handlerPath = require.resolve(`../api/${name}`);
  delete require.cache[handlerPath];
  const previous = require.cache[adminPath];
  require.cache[adminPath] = {
    id: adminPath, filename: adminPath, loaded: true, exports: { getSupabaseAdmin: () => makeAdmin(row) },
  };
  const handler = require(handlerPath);
  if (previous) require.cache[adminPath] = previous; else delete require.cache[adminPath];
  return handler;
}

const ROW = {
  id: 'sub-1',
  access_token: 'tok-1',
  product: 'closing',
  status: 'scorecard',
  form_data: {
    scorecard: { flag_count: 0, checks_run: 18 },
    answers: { property_type: 'condo' },
  },
};

const call = async (handler, body) => {
  const res = makeRes();
  await handler({ method: 'POST', body }, res);
  return res;
};

test('the right id and token reopen the scorecard', async () => {
  const res = await call(loadHandler(ROW), { id: 'sub-1', token: 'tok-1' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.ok, true);
  assert.equal(res.payload.scorecard.checks_run, 18);
  assert.deepEqual(res.payload.answers, { property_type: 'condo' });
});

test('a correct id with the wrong token gets nothing', async () => {
  const res = await call(loadHandler(ROW), { id: 'sub-1', token: 'not-the-token' });
  assert.equal(res.statusCode, 404);
  assert.equal(res.payload.ok, false);
});

test('a missing token is refused rather than treated as absent', async () => {
  const res = await call(loadHandler(ROW), { id: 'sub-1' });
  assert.equal(res.statusCode, 400);
});

test('the wrong token and a missing submission give the same message', async () => {
  // Distinguishing them tells someone probing ids which half they got right.
  const wrongToken = await call(loadHandler(ROW), { id: 'sub-1', token: 'nope' });
  const noRow = await call(loadHandler(null), { id: 'sub-9', token: 'nope' });
  assert.equal(wrongToken.payload.error, noRow.payload.error);
});

test('a submission from another product cannot be reopened here', async () => {
  const hoaRow = { ...ROW, product: 'hoa' };
  const res = await call(loadHandler(hoaRow), { id: 'sub-1', token: 'tok-1' });
  assert.equal(res.statusCode, 404);
});

test('a row whose check never finished says so instead of returning an empty scorecard', async () => {
  const unfinished = { ...ROW, form_data: {} };
  const res = await call(loadHandler(unfinished), { id: 'sub-1', token: 'tok-1' });
  assert.equal(res.statusCode, 404);
  assert.match(res.payload.error, /did not finish/i);
});

test('an already-paid submission is flagged so the page does not sell it twice', async () => {
  const paid = { ...ROW, status: 'complete' };
  const res = await call(loadHandler(paid), { id: 'sub-1', token: 'tok-1' });
  assert.equal(res.payload.already_paid, true);
});

test('GET is refused', async () => {
  const res = makeRes();
  await loadHandler(ROW)({ method: 'GET' }, res);
  assert.equal(res.statusCode, 405);
});

// --- the HOA endpoint -------------------------------------------------------

const HOA_ROW = {
  id: 'sub-2',
  access_token: 'tok-2',
  product: 'hoa',
  status: 'pending_payment',
  file_paths: ['hoa/sub-2/study.pdf'],
  form_data: { ip_hash: 'private', scorecard: { band: 'Weak' }, evidence: [{ page_start: 4 }], quote_verified: true },
};
const reopenHoa = (row, token = 'tok-2') => call(loadHandler(row, 'hoa-scorecard-resume'), { id: 'sub-2', token });

test('an HOA link returns the stored result and nothing else from the row', async () => {
  const { statusCode, payload } = await reopenHoa(HOA_ROW);
  assert.equal(statusCode, 200);
  assert.deepEqual(payload.scorecard, { band: 'Weak' });
  assert.equal(payload.quote_verified, true);
  assert.equal(payload.already_paid, false);
  assert.equal(payload.documents_available, true);
  assert.doesNotMatch(JSON.stringify(payload), /private|ip_hash|study\.pdf/);
});

test('an HOA link needs its own token, product and a finished check', async () => {
  assert.equal((await reopenHoa(HOA_ROW, 'nope')).statusCode, 404);
  assert.equal((await reopenHoa({ ...HOA_ROW, product: 'closing' })).statusCode, 404);
  assert.equal((await reopenHoa({ ...HOA_ROW, form_data: { stage: 'scorecard' } })).statusCode, 404);
});

test('a reopened HOA result is not sold twice, or after its documents are deleted', async () => {
  assert.equal((await reopenHoa({ ...HOA_ROW, status: 'complete' })).payload.already_paid, true);
  assert.equal((await reopenHoa({ ...HOA_ROW, file_paths: [] })).payload.documents_available, false);
});
