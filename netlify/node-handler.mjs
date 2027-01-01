// Runs the handlers in api/ on Netlify without changing them. They are written
// for Vercel's (req, res); Netlify passes a web Request and wants a Response.
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

const env = process.env;
// None of these are secret, so nobody has to type them into Netlify.
env.SUPABASE_URL ||= 'https://xugqhyfdiwbbenclmpon.supabase.co';
env.RESEND_FROM_EMAIL ||= 'StreamNavigator <hello@send.streamnavigator.ai>';
env.PUBLIC_DASHBOARD_URL ||= 'https://www.streamnavigator.ai/dashboard';
env.ALERT_EMAIL_TO ||= 'hello@streamnavigator.ai';
// The scheduled jobs check this. Netlify gives them no public address, so it
// only has to match itself.
env.CRON_SECRET ||= randomUUID();
// Any value nobody can guess will do, as long as it stays the same.
if (env.SUPABASE_SERVICE_ROLE_KEY) {
  env.RATE_LIMIT_SALT ||= createHash('sha256').update(`salt:${env.SUPABASE_SERVICE_ROLE_KEY}`).digest('hex');
}

export async function run(handler, request, context) {
  // api/funnel.js counts visits in production only.
  env.VERCEL_ENV = context.deploy?.context === 'production' ? 'production' : 'preview';

  const raw = Buffer.from(await request.arrayBuffer());
  const req = Readable.from(raw.length ? [raw] : []);
  req.method = request.method;
  req.headers = Object.fromEntries(request.headers);
  // The rate limits count by address, so take Netlify's word and not the caller's.
  req.headers['x-forwarded-for'] = context.ip || '';
  req.headers.host ||= new URL(request.url).host;
  if ((req.headers['content-type'] || '').includes('application/json') && raw.length) {
    try { req.body = JSON.parse(raw); } catch { return Response.json({ ok: false, error: 'Invalid JSON' }, { status: 400 }); }
  } else {
    req.body = raw.length ? raw.toString() : undefined;
  }

  return new Promise((resolve, reject) => {
    let status = 200;
    const res = {
      status(code) { status = code; return res; },
      json(value) { resolve(Response.json(value, { status })); },
      end() { resolve(new Response(null, { status })); },
    };
    Promise.resolve(handler(req, res)).then(
      () => resolve(Response.json({ ok: false, error: 'No response' }, { status: 500 })),
      reject,
    );
  });
}

/**
 * A handler from api/ as a scheduled job. Throws on failure, so Netlify's log shows it as failed.
 * It waits until Netlify serves the site: Vercel runs the same jobs, and two
 * runs would email a subscriber twice.
 */
export const job = (handler) => async (request, context) => {
  const site = await fetch('https://www.streamnavigator.ai/release.txt');
  if (site.headers.get('x-host') !== 'netlify') { console.log('Skipped: the site is still on another host.'); return; }
  const call = new Request(request.url, { headers: { authorization: `Bearer ${env.CRON_SECRET}` } });
  const response = await run(handler, call, context);
  const text = await response.text();
  if (!response.ok) throw new Error(`${response.status} ${text}`);
  console.log(text);
};
