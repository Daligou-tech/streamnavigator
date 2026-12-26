'use strict';

// One place that decides how a Claude request leaves this site.
//
// By default it goes straight to Anthropic with ANTHROPIC_API_KEY, exactly as
// every engine wrote it. With CLAUDE_VIA=gateway the same request goes through
// Vercel AI Gateway instead, which signs in with the deployment's own identity
// token, so no API key has to be created, stored or rotated.
//
// claudeFetch is a drop-in for fetch, so the engines keep building an ordinary
// Anthropic request and the difference between the two routes stays here.
//
// The engines still refuse to start without ANTHROPIC_API_KEY. That variable
// must stay set in gateway mode, where its value is never sent.
//
// https://vercel.com/docs/ai-gateway/sdks-and-apis/anthropic-messages-api

const GATEWAY_URL = 'https://ai-gateway.vercel.sh/v1/messages';

const viaGateway = () => process.env.CLAUDE_VIA === 'gateway';

// Overridable for tests. Asked for on every request because the token expires.
let getToken = () => require('@vercel/oidc').getVercelOidcToken();
function _setGetToken(fn) { getToken = fn; }

async function claudeFetch(url, init, fetchImpl = fetch) {
  if (!viaGateway()) return fetchImpl(url, init);

  // A missing token is sent as an empty one, so it comes back as the gateway's
  // 401 and closes checkout, rather than looking like a passing network error.
  const token = await getToken().catch((err) => {
    console.error(`[claude] no Vercel identity token: ${err.message}`);
    return '';
  });
  const headers = new Headers(init.headers);
  headers.delete('x-api-key');
  headers.delete('content-length'); // the body below is longer than the original
  headers.set('authorization', `Bearer ${token}`);

  const body = JSON.parse(init.body);
  body.model = `anthropic/${body.model}`;
  // Anthropic only: the privacy policy names who reads customer documents.
  body.providerOptions = { gateway: { only: ['anthropic'], zeroDataRetention: true } };

  return fetchImpl(GATEWAY_URL, { ...init, headers, body: JSON.stringify(body) });
}

// How a document is handed to the model. The gateway has no Files API, so there
// the bytes travel inside the request, which Anthropic limits to 32 MB.
async function documentSource(client, { buffer, mediaType, toUpload }) {
  if (viaGateway()) {
    return { source: { type: 'base64', media_type: mediaType, data: buffer.toString('base64') }, fileId: null };
  }
  const uploaded = await client.files.upload({ file: await toUpload() });
  return { source: { type: 'file', file_id: uploaded.id }, fileId: uploaded.id };
}

// Runs one SDK request and returns the finished message.
//
// The gateway leaves citations out of a streamed answer but includes them in a
// whole one (tested 2026-12-26), and the HOA report is built on them. So there,
// a request with citations on waits for the whole answer. Node gives up on a
// response that has sent nothing for five minutes, hence the dispatcher.
let patient;
async function finalMessage(client, request) {
  const cites = request.messages.some((m) => Array.isArray(m.content)
    && m.content.some((b) => b.citations && b.citations.enabled));
  if (!viaGateway() || !cites) return client.messages.stream(request).finalMessage();
  patient = patient || new (require('undici').Agent)({ headersTimeout: 0, bodyTimeout: 0 });
  // Just inside the 800 seconds an HOA function may run. Not retried, because
  // an answer lost on the way back has already been charged for.
  return client.messages.create(request, { timeout: 780 * 1000, maxRetries: 0, fetchOptions: { dispatcher: patient } });
}

module.exports = { claudeFetch, documentSource, finalMessage, viaGateway, _setGetToken };
