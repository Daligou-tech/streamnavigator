// Sends account emails (confirm, reset, invite) through Resend. Supabase's own
// mailer allows two emails an hour for the whole project and is not meant for
// production, so the third new customer in an hour could not sign up.

'use strict';

const REPLY_TO = 'hello@streamnavigator.ai';
// Must stay in Supabase's list of allowed redirect URLs.
const DASHBOARD_URL = 'https://www.streamnavigator.ai/dashboard';

async function sendAccountEmail(to, subject, lines) {
  const { RESEND_API_KEY, RESEND_FROM_EMAIL } = process.env;
  if (!RESEND_API_KEY || !RESEND_FROM_EMAIL) throw new Error('Resend is not configured');
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: RESEND_FROM_EMAIL,
      reply_to: REPLY_TO,
      to,
      subject,
      text: [...lines, '', 'Need help? Reply to this email or write to hello@streamnavigator.ai.'].join('\n'),
    }),
  });
  if (!response.ok) throw new Error(`Resend returned ${response.status}`);
}

module.exports = { DASHBOARD_URL, sendAccountEmail };
