// Records one funnel step in public.funnel_events. Called by navigator-funnel.js.
//
// Stores no IP address: the caller's address is used in memory to rate-limit
// and is never written down. Every field is checked against a narrow pattern,
// so an email address or a sentence pasted into a utm tag is dropped rather
// than stored. "Paid" and "delivered" are not accepted here, because a browser
// must not be able to claim them — they are read from navigator_submissions.

const { getSupabaseAdmin, ALLOWED_PRODUCTS } = require('./_lib/supabaseAdmin');
const { clientIp } = require('./_lib/rate-limit');

const EVENTS = ['view', 'check_started', 'check_completed', 'check_unavailable', 'checkout', 'visitor_role'];
const ROLES = ['buyer', 'agent', 'association', 'lender', 'attorney', 'other'];
const PATH_RE = /^\/[a-z0-9-]{0,64}(\/[0-9]{5})?$/; // the second part is a Harris County ZIP page
const TAG_RE = /^[A-Za-z0-9._-]{1,64}$/;
const HOST_RE = /^[a-z0-9.-]{1,100}$/;
const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const BOT_RE = /bot|crawl|spider|slurp|preview|headless|lighthouse|monitor/i;

const MAX_PER_MINUTE = 60;
// Per warm instance, which is enough to stop one runaway tab or a simple loop.
let windowStart = 0;
let counts = new Map();

function overLimit(ip, now = Date.now()) {
  if (now - windowStart > 60000) { windowStart = now; counts = new Map(); }
  const n = (counts.get(ip) || 0) + 1;
  counts.set(ip, n);
  return n > MAX_PER_MINUTE;
}

function match(re, value) {
  return typeof value === 'string' && re.test(value) ? value : null;
}

// /hoa-scorecard and /closing-scorecard are steps of the hoa and closing
// products; /streaming and /dashboard sell the yearly plan.
function productFor(path) {
  const slug = path.slice(1).replace(/-scorecard$/, '');
  if (slug === 'streaming' || slug === 'dashboard') return 'streaming';
  return ALLOWED_PRODUCTS.includes(slug) ? slug : null;
}

// Returns the row to insert, or null when the request is not a funnel step.
function toRow(body) {
  if (!body || !EVENTS.includes(body.event)) return null;
  const path = match(PATH_RE, body.path);
  if (!path) return null;
  const product = productFor(path);
  const isRole = body.event === 'visitor_role';
  if (isRole ? !ROLES.includes(body.visitor_role) : !product && body.event !== 'view') return null;
  return {
    event: body.event,
    path,
    product,
    is_landing: body.is_landing === true,
    landing_path: match(PATH_RE, body.landing_path),
    referrer_host: match(HOST_RE, body.referrer_host),
    utm_source: match(TAG_RE, body.utm_source),
    utm_medium: match(TAG_RE, body.utm_medium),
    utm_campaign: match(TAG_RE, body.utm_campaign),
    utm_content: match(TAG_RE, body.utm_content),
    internal: body.internal === true,
    submission_id: body.event === 'checkout' ? match(UUID_RE, body.submission_id) : null,
    ...(isRole && { visitor_role: body.visitor_role }),
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { res.status(405).end(); return; }
  // Preview deployments share the production database.
  if (process.env.VERCEL_ENV !== 'production') { res.status(204).end(); return; }
  if (BOT_RE.test(req.headers['user-agent'] || '')) { res.status(204).end(); return; }
  if (overLimit(clientIp(req))) { res.status(429).end(); return; }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (err) { body = null; }
  }
  const row = toRow(body);
  if (!row) { res.status(400).end(); return; }

  const { error } = await getSupabaseAdmin().from('funnel_events').insert(row);
  if (error) {
    console.error('[funnel] insert failed:', error.message);
    res.status(500).end();
    return;
  }
  res.status(204).end();
};
module.exports.toRow = toRow;
module.exports.overLimit = overLimit;
module.exports.MAX_PER_MINUTE = MAX_PER_MINUTE;
