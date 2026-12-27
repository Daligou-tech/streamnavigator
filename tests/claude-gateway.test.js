'use strict';
// CLAUDE_VIA=gateway sends the same request through Vercel AI Gateway; without
// it, nothing about how the site talks to Anthropic changes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Anthropic = require('@anthropic-ai/sdk').default;
const claude = require('../api/_lib/claude');
const health = require('../api/_lib/provider-health');
const { isProviderOutage } = require('../api/_lib/provider-outage');

const DIRECT = 'https://api.anthropic.com/v1/messages';
const GATEWAY = 'https://ai-gateway.vercel.sh/v1/messages';
const CONTEXT = Symbol.for('@vercel/request-context');
const init = () => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-api-key': 'old-key', 'anthropic-version': '2023-06-01' },
  body: JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 1, messages: [] }),
});
const reply = (status, body) => async () => ({ ok: status < 300, status, text: async () => body, json: async () => JSON.parse(body) });
const balance = (value) => reply(200, JSON.stringify({ balance: value }));

process.env.ANTHROPIC_API_KEY = 'old-key';
health.GATEWAY_READY.push('test');
test.beforeEach(() => {
  process.env.CLAUDE_VIA = 'gateway';
  claude._setGetToken(async () => 'site-token');
});

test('without the setting the request is passed on untouched', async () => {
  delete process.env.CLAUDE_VIA;
  const sent = init();
  let got;
  await claude.claudeFetch(DIRECT, sent, async (...args) => { got = args; });
  assert.equal(got[0], DIRECT);
  assert.equal(got[1], sent);
});

test('through the gateway: identity token, no key, Anthropic only, nothing retained', async () => {
  let got;
  await claude.claudeFetch(DIRECT, init(), async (...args) => { got = args; });
  assert.equal(got[0], GATEWAY);
  assert.equal(got[1].headers.get('authorization'), 'Bearer site-token');
  assert.equal(got[1].headers.get('x-api-key'), null);
  assert.equal(got[1].headers.get('anthropic-version'), '2023-06-01');
  assert.deepEqual(JSON.parse(got[1].body), {
    model: 'anthropic/claude-sonnet-5', max_tokens: 1, messages: [],
    providerOptions: { gateway: { only: ['anthropic'], zeroDataRetention: true } },
  });
});

test('the token comes from the running function, and is read again for every request', async () => {
  claude._setGetToken(() => require('@vercel/oidc').getVercelOidcToken());
  const jwt = (n) => `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, n })).toString('base64url')}.s`;
  const tokens = [jwt(1), jwt(2)]; // built once: the expiry inside changes every second
  const seen = [];
  try {
    for (const token of tokens) {
      globalThis[CONTEXT] = { get: () => ({ headers: { 'x-vercel-oidc-token': token } }) };
      await claude.claudeFetch(DIRECT, init(), async (_, i) => { seen.push(i.headers.get('authorization')); });
    }
  } finally { delete globalThis[CONTEXT]; }
  assert.deepEqual(seen, tokens.map((t) => `Bearer ${t}`));
});

test('the SDK the HOA engine uses streams through the gateway', async () => {
  const events = [
    { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'read' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
    { type: 'message_stop' },
  ].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  const realFetch = global.fetch;
  let got;
  global.fetch = async (...args) => { got = args; return new Response(events, { headers: { 'content-type': 'text/event-stream' } }); };
  try {
    const client = new Anthropic({ apiKey: 'old-key', fetch: claude.claudeFetch });
    const message = await client.messages.stream({ model: 'claude-opus-5', max_tokens: 9, messages: [{ role: 'user', content: 'x' }] }).finalMessage();
    assert.equal(message.content[0].text, 'read');
  } finally { global.fetch = realFetch; }
  assert.equal(got[0], GATEWAY);
  assert.equal(got[1].headers.get('x-api-key'), null);
  assert.equal(JSON.parse(got[1].body).model, 'anthropic/claude-opus-5');
});

test('a request with citations waits for the whole answer, because a streamed one loses them', async () => {
  const cited = [{ type: 'text', text: 'x', citations: [{ type: 'page_location', cited_text: 'y', start_page_number: 1 }] }];
  const realFetch = global.fetch;
  let sent;
  global.fetch = async (_, i) => {
    sent = i;
    return new Response(JSON.stringify({ type: 'message', role: 'assistant', content: cited, stop_reason: 'end_turn', usage: {} }), { headers: { 'content-type': 'application/json' } });
  };
  try {
    const client = new Anthropic({ apiKey: 'old-key', fetch: claude.claudeFetch });
    // Above the size the SDK refuses to send without streaming unless told how long to wait.
    const message = await claude.finalMessage(client, { model: 'claude-opus-5', max_tokens: 32000, messages: [{ role: 'user', content: [
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERg==' }, citations: { enabled: true } }] }] });
    assert.deepEqual(message.content, cited);
  } finally { global.fetch = realFetch; }
  assert.ok(!JSON.parse(sent.body).stream);
  assert.ok(sent.dispatcher, 'the five-minute limit is still on');
});

test('without citations, or straight to Anthropic, it streams as before', async () => {
  const client = { messages: { stream: () => ({ finalMessage: async () => 'streamed' }) } };
  const ask = (content) => claude.finalMessage(client, { messages: [{ role: 'user', content }] });
  assert.equal(await ask('no documents'), 'streamed');
  delete process.env.CLAUDE_VIA;
  assert.equal(await ask([{ type: 'document', citations: { enabled: true } }]), 'streamed');
});

test('documents go inside the request, because the gateway has no file store', async () => {
  const file = { buffer: Buffer.from('%PDF'), mediaType: 'application/pdf', toUpload: async () => 'f' };
  const client = { files: { upload: async () => ({ id: 'file_1' }) } };
  assert.deepEqual(await claude.documentSource(client, file), {
    source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERg==' }, fileId: null,
  });
  delete process.env.CLAUDE_VIA;
  assert.deepEqual(await claude.documentSource(client, file), {
    source: { type: 'file', file_id: 'file_1' }, fileId: 'file_1',
  });
});

test('no credit, a spent budget or a refused sign-in closes checkout', async () => {
  for (const [status, reason] of [[402, 'gateway_billing'], [403, 'gateway_billing'], [401, 'gateway_auth']]) {
    health._setFetch(reply(status, '{}'));
    assert.deepEqual(await health.canTakePaidWork('test'), { ok: false, reason });
  }
  health._setFetch(reply(529, 'overloaded'));
  assert.equal((await health.canTakePaidWork('test')).ok, true);
});

test('through the gateway only products that have been tested there take orders', async () => {
  const { ALLOWED_PRODUCTS } = require('../api/_lib/supabaseAdmin');
  health._setFetch(balance('18.70'));
  assert.deepEqual(await health.canTakePaidWork('test'), { ok: true });
  assert.deepEqual(await health.canTakePaidWork('hoa'), { ok: false, reason: 'not_ready' });
  assert.deepEqual(health.GATEWAY_READY.filter((p) => p !== 'test' && !ALLOWED_PRODUCTS.includes(p)), []);
  delete process.env.CLAUDE_VIA;
  assert.deepEqual(await health.canTakePaidWork('hoa'), { ok: true });
});

test('orders stop while there is still credit for the reports already paid for', async () => {
  for (const [value, want] of [
    ['5.00', { ok: true }],
    ['4.99', { ok: false, reason: 'gateway_low' }],
    ['-0.10', { ok: false, reason: 'gateway_low' }],
    [undefined, { ok: false, reason: 'gateway_unread', unverified: true }],
  ]) {
    health._setFetch(balance(value));
    assert.deepEqual(await health.canTakePaidWork('test'), want, value);
  }
  const asked = [];
  health._setFetch(async (url, i) => {
    asked.push(url);
    if (url === GATEWAY) return reply(200, '{}')();
    assert.equal(i.headers.authorization, 'Bearer site-token');
    return reply(500, 'down')();
  });
  assert.equal((await health.canTakePaidWork('test')).ok, false);
  assert.deepEqual(asked, [GATEWAY, 'https://ai-gateway.vercel.sh/v1/credits']);
});

test('the gateway is checked even where no Anthropic key is set', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  try {
    health._setFetch(reply(402, '{}'));
    assert.equal((await health.canTakePaidWork('test')).ok, false);
  } finally { process.env.ANTHROPIC_API_KEY = 'old-key'; }
});

test('a missing identity token closes checkout instead of looking like a network error', async () => {
  claude._setGetToken(async () => { throw new Error('no token'); });
  health._setFetch(async (_, i) => reply(i.headers.get('authorization').trim() === 'Bearer' ? 401 : 200, '{}')());
  assert.deepEqual(await health.canTakePaidWork('test'), { ok: false, reason: 'gateway_auth' });
});

test('running out of gateway credit mid-report waits rather than refunds', () => {
  assert.equal(isProviderOutage(new Error('Anthropic API error 402: {"error":"x"}')), true);
});

test('the owner is told how to fix each gateway outage', async () => {
  Object.assign(process.env, { RESEND_API_KEY: 'r', RESEND_FROM_EMAIL: 'a@example.com', ALERT_EMAIL_TO: 'b@example.com' });
  const { sendOutageAlert } = require('../api/_lib/alerts');
  const realFetch = global.fetch;
  const texts = [];
  global.fetch = async (_, i) => { texts.push(JSON.parse(i.body).text); return { ok: true }; };
  try {
    for (const reason of ['gateway_billing', 'gateway_auth', 'gateway_low']) assert.equal(await sendOutageAlert({ reason, since: 'now' }), true);
  } finally { global.fetch = realFetch; }
  assert.match(texts[0], /add credit/);
  assert.match(texts[1], /OIDC/);
  assert.match(texts[2], /kept for reports already paid for/);
  assert.doesNotMatch(texts[2], /No report can be written/);
});

test('no engine calls Anthropic around the switch', () => {
  const root = path.join(__dirname, '..', 'api');
  for (const file of fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(src, /\bfetch\('https:\/\/api\.anthropic\.com/, file);
    assert.doesNotMatch(src, /opts\.fetch \|\| fetch\b/, file);
    for (const [call] of src.matchAll(/new Anthropic\([^)]*\)/g)) assert.match(call, /claudeFetch/, file);
  }
});
