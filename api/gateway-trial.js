'use strict';
// Preview-only trial of the gateway with invented documents. Never merge.
const Anthropic = require('@anthropic-ai/sdk').default;
const { claudeFetch, documentSource } = require('./_lib/claude');
const { PACKAGES } = require('../scripts/hoa-quality/packages');
const { pdf } = require('../scripts/hoa-quality-set');

const client = () => new Anthropic({ apiKey: 'unused', fetch: claudeFetch, maxRetries: 0 });
const ask = (request) => client().messages.stream(request).finalMessage();
const user = (content) => [{ role: 'user', content }];

const RUNS = {
  async pdf() {
    const buffer = await pdf(PACKAGES['approved-assessment'].documents.study);
    const { source } = await documentSource(null, { buffer, mediaType: 'application/pdf' });
    return ask({ model: 'claude-opus-5', max_tokens: 1000, messages: user([
      { type: 'document', source, title: 'Study', citations: { enabled: true } },
      { type: 'text', text: 'What is the reserve balance and the fully funded balance? One sentence.' }]) });
  },
  async structured() {
    const r = await claudeFetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'unused', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 500,
        tools: [{ name: 'record', description: 'Record the figures', input_schema: { type: 'object', properties: { units: { type: 'number' }, monthly: { type: 'number' } }, required: ['units', 'monthly'] } }],
        tool_choice: { type: 'tool', name: 'record' },
        messages: user('The association has 96 units and charges $600 a month.') }),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`${r.status} ${text}`);
    return JSON.parse(text);
  },
  code: () => ask({ model: 'claude-opus-5', max_tokens: 2000,
    tools: [{ type: 'code_execution_20260521', name: 'code_execution' }],
    messages: user('Use the code execution tool to compute 1104000 / 2400000 and 864000 / 96. Reply with the two results.') }),
  // Raw answers, to see whether citations survive the gateway in any form.
  async cite(q) {
    const buffer = await pdf(PACKAGES['approved-assessment'].documents.study);
    const r = await claudeFetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'unused', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: q.model || 'claude-sonnet-5', max_tokens: 400, stream: q.stream === '1', messages: user([
        { type: 'document', title: 'Study', citations: { enabled: true }, source: q.text
          ? { type: 'text', media_type: 'text/plain', data: PACKAGES['approved-assessment'].documents.study.join('\n') }
          : { type: 'base64', media_type: 'application/pdf', data: buffer.toString('base64') } },
        { type: 'text', text: 'Quote the reserve balance line, with its citation. One sentence.' }]) }),
    });
    return { content: (await r.text()).match(/[^]{1,590}/g) };
  },
  search: () => ask({ model: 'claude-sonnet-5', max_tokens: 1500,
    tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: 1 }],
    messages: user('Search the web once: what is the current Energy Star certification requirement page for refrigerators? One sentence.') }),
};

// Long runs answer at once, keep working, and leave their result in storage.
// The marker is written first, so a repeated request cannot spend twice.
process.env.ANTHROPIC_API_KEY ||= 'unused-in-gateway-mode'; // the engines check that it is set
const { check, report } = require('../scripts/hoa-dry-run');
const { getSupabaseAdmin } = require('./_lib/supabaseAdmin');
const LONG = {
  check: () => check('failed-inspection'),
  report: () => report('failed-inspection', { limitUsd: 8 }),
};
const bucket = () => getSupabaseAdmin().storage.from('navigator-uploads');
const at = (name, id) => `ops/gateway-trial/${name}-${id}.json`;
const body = (o) => [JSON.stringify(o), { contentType: 'application/json', cacheControl: '0' }];

module.exports = async function handler(req, res) {
  const { run: name, start, result, id = '1' } = req.query;
  if (process.env.VERCEL_ENV !== 'preview' || !/^[a-z0-9]{1,10}$/.test(id)) return res.status(404).end();
  const started = Date.now();
  if (Object.hasOwn(LONG, result || '')) {
    const { data, error } = await bucket().download(at(result, id));
    return res.status(200).send(error ? JSON.stringify({ error: 'nothing yet' }) : await data.text());
  }
  if (Object.hasOwn(LONG, start || '')) {
    const [text, options] = body({ running: true, since: new Date().toISOString() });
    const { error } = await bucket().upload(at(start, id), text, options);
    if (error) return res.status(200).json({ refused: error.message });
    globalThis[Symbol.for('@vercel/request-context')].get().waitUntil((async () => {
      const out = await LONG[start]().catch((err) => ({ error: String(err.stack).slice(0, 4000) }));
      const [t, o] = body({ run: start, seconds: Math.round((Date.now() - started) / 1000), ...out });
      const { error: e } = await bucket().upload(at(start, id), t, { ...o, upsert: true });
      console.log(`[gateway-trial] ${start} finished`, e ? e.message : '');
    })());
    return res.status(202).json({ started: start });
  }
  if (!Object.hasOwn(RUNS, name || '')) return res.status(404).end();
  try {
    const m = await RUNS[name](req.query);
    const out = { run: name, ms: Date.now() - started, model: m.model, stop: m.stop_reason, usage: m.usage, content: m.content };
    res.status(200).json(JSON.parse(JSON.stringify(out, (k, v) => (typeof v === 'string' && v.length > 600 ? `${v.slice(0, 600)}…` : v))));
  } catch (err) {
    res.status(200).json({ run: name, ms: Date.now() - started, error: String(err.message).slice(0, 2000) });
  }
};
