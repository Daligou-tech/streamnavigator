// Ends access to a plan whose card has been failing for two months.
//
// Stripe normally ends it: when its retries run out the subscription becomes
// canceled or unpaid, and api/stripe-webhook.js closes access. But a Stripe
// account can also be set to leave it past_due for good, and that setting
// cannot be read through the API. Two months is the longest Stripe retries.
//
// Nothing is cancelled in Stripe. If the customer pays, the webhook hears that
// the subscription is active and gives the plan back.

'use strict';

const Stripe = require('stripe');
const { getSupabaseAdmin } = require('./_lib/supabaseAdmin');

const GRACE_DAYS = 61;

module.exports = async function handler(req, res) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || req.headers.authorization !== `Bearer ${cronSecret}`) {
    res.status(401).json({ ok: false, error: 'Unauthorized' });
    return;
  }

  const admin = getSupabaseAdmin();
  const { data: rows, error } = await admin
    .from('subscribers')
    .select('user_id, stripe_subscription_id')
    .eq('stripe_status', 'past_due')
    .neq('plan', 'free');
  if (error) {
    res.status(500).json({ ok: false, error: error.message });
    return;
  }

  // Nobody pays now, so the site can run without a Stripe key.
  if (!rows.length) {
    res.status(200).json({ ok: true, considered: 0, ended: 0, errors: 0 });
    return;
  }

  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  const cutoff = Date.now() / 1000 - GRACE_DAYS * 86400;
  let ended = 0;
  let errors = 0;
  for (const row of rows) {
    try {
      // How long it has gone unpaid is the age of the oldest open invoice.
      const { data: open } = await stripe.invoices.list({ subscription: row.stripe_subscription_id, status: 'open', limit: 100 });
      if (!open.some((invoice) => invoice.created < cutoff)) continue;
      // The status is checked again, in case the customer has just paid.
      const { error: writeError } = await admin
        .from('subscribers')
        .update({ plan: 'free', updated_at: new Date().toISOString() })
        .eq('user_id', row.user_id)
        .eq('stripe_status', 'past_due');
      if (writeError) throw new Error(writeError.message);
      ended += 1;
    } catch (err) {
      errors += 1;
      console.error(`[end-unpaid-plans] ${row.stripe_subscription_id}: ${err.message}`);
    }
  }
  res.status(errors ? 500 : 200).json({ ok: !errors, considered: rows.length, ended, errors });
};
