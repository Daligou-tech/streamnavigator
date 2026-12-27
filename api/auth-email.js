// Sign-up confirmation and password-reset emails. dashboard.html calls this
// instead of Supabase's own signUp / resetPasswordForEmail (see
// api/_lib/account-email.js for why).
//
// The link signs its holder in, so it only ever goes to the inbox: it is never
// returned or logged. The answer is the same whether or not the address already
// has an account.

'use strict';

const { getSupabaseAdmin } = require('./_lib/supabaseAdmin');
const { hashIp, clientIp } = require('./_lib/rate-limit');
const { DASHBOARD_URL, sendAccountEmail } = require('./_lib/account-email');

const HOUR = 60 * 60 * 1000;
const LIMITS = { EMAIL_PER_HOUR: 5, IP_PER_HOUR: 15, GLOBAL_PER_DAY: 300 };

// Counts this request before checking, so a burst sent at once is still caught.
async function overLimit(admin, emailHash, ipHash) {
  const hourAgo = new Date(Date.now() - HOUR).toISOString();
  const dayAgo = new Date(Date.now() - 24 * HOUR).toISOString();
  const table = () => admin.from('auth_email_requests');
  const count = () => table().select('id', { count: 'exact', head: true });

  const inserted = await table().insert({ email_hash: emailHash, ip_hash: ipHash });
  if (inserted.error) throw new Error(inserted.error.message);
  const results = await Promise.all([
    count().eq('email_hash', emailHash).gte('created_at', hourAgo),
    count().eq('ip_hash', ipHash).gte('created_at', hourAgo),
    count().gte('created_at', dayAgo),
    table().delete().lt('created_at', dayAgo),
  ]);
  const failed = results.find((r) => r.error);
  if (failed) throw new Error(failed.error.message);
  const [byEmail, byIp, today] = results.map((r) => r.count);
  if (today > LIMITS.GLOBAL_PER_DAY) console.error('[auth-email] daily limit reached: new customers cannot sign up');
  return byEmail > LIMITS.EMAIL_PER_HOUR || byIp > LIMITS.IP_PER_HOUR || today > LIMITS.GLOBAL_PER_DAY;
}

// Returns null when a reset is asked for an address with no account.
async function createLink(admin, params) {
  const { data, error } = await admin.auth.admin.generateLink(params);
  if (error) {
    if (params.type === 'recovery' && error.code === 'user_not_found') return null;
    throw error;
  }
  return data.properties.action_link;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method not allowed' });
    return;
  }
  const body = req.body || {};
  const signup = body.action === 'signup';
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!signup && body.action !== 'recovery') {
    res.status(400).json({ ok: false, error: 'Unknown action.' });
    return;
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ ok: false, error: 'Enter a valid email address.' });
    return;
  }
  // 72 bytes is the most Supabase accepts.
  if (signup && (password.length < 6 || Buffer.byteLength(password) > 72)) {
    res.status(400).json({ ok: false, error: 'Use a password of 6 to 72 characters.' });
    return;
  }

  try {
    const admin = getSupabaseAdmin();
    if (await overLimit(admin, hashIp(email), hashIp(clientIp(req)))) {
      res.status(429).json({ ok: false, error: 'Too many requests. Please wait an hour and try again, or email hello@streamnavigator.ai.' });
      return;
    }

    const options = { redirectTo: DASHBOARD_URL };
    const resetLink = await createLink(admin, { type: 'recovery', email, options });
    if (!signup) {
      if (resetLink) {
        await sendAccountEmail(email, 'Reset your StreamNavigator password', [
          'Use this link to choose a new password:',
          resetLink,
          '',
          'The link works once and expires soon. If you did not ask for this, ignore this email and your password stays the same.',
        ]);
      }
    } else if (resetLink) {
      // The address has an account already, confirmed or not. Whoever typed this
      // password may not own the inbox, so it is not saved: the owner picks one.
      await sendAccountEmail(email, 'Your StreamNavigator account', [
        'Someone, probably you, tried to sign up with this email address. It already has an account.',
        '',
        'Use this link to confirm it is you and choose a password:',
        resetLink,
        '',
        `If you know your password, log in at ${DASHBOARD_URL}`,
        '',
        'The link works once and expires soon. If this was not you, ignore this email and nothing changes.',
      ]);
    } else {
      const firstName = String(body.first_name || '').trim().slice(0, 60);
      const link = await createLink(admin, {
        type: 'signup', email, password,
        options: firstName ? { ...options, data: { first_name: firstName } } : options,
      });
      await sendAccountEmail(email, 'Confirm your StreamNavigator account', [
        'Welcome to StreamNavigator. Use this link to confirm your email address and open your account:',
        link,
        '',
        'The link works once and expires soon. If you did not sign up, ignore this email.',
      ]);
    }
    res.status(200).json({ ok: true });
  } catch (err) {
    if (err.code === 'weak_password') {
      res.status(400).json({ ok: false, error: err.message });
      return;
    }
    console.error(`[auth-email] ${body.action} failed:`, err.code || err.message);
    res.status(502).json({ ok: false, error: 'We could not send the email. Please try again in a few minutes, or email hello@streamnavigator.ai.' });
  }
};
