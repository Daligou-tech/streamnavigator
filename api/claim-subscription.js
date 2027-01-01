// Attaches a subscription that was paid for without signing in to the account
// of whoever owns the email it was paid with. dashboard.html calls this for a
// signed-in customer who is on the free plan.
//
// The email has to be CONFIRMED on the account. Otherwise anyone could sign up
// with somebody else's address and take over their subscription and billing.

const Stripe = require('stripe');
const { getSupabaseAdmin } = require('./_lib/supabaseAdmin');
const { subscriberFields, KEEPS_ACCESS } = require('./stripe-webhook');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method not allowed' });
    return;
  }
  const accessToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!accessToken) {
    res.status(401).json({ ok: false, error: 'Missing session — log in and try again.' });
    return;
  }

  try {
    const admin = getSupabaseAdmin();
    const { data, error: userError } = await admin.auth.getUser(accessToken);
    const user = data && data.user;
    if (userError || !user) {
      res.status(401).json({ ok: false, error: 'Invalid or expired session — log in again.' });
      return;
    }
    if (!user.email || !user.email_confirmed_at) {
      res.status(200).json({ ok: true, claimed: false });
      return;
    }

    const { data: own, error: ownError } = await admin
      .from('subscribers').select('plan, stripe_subscription_id').eq('user_id', user.id).maybeSingle();
    if (ownError) throw new Error(ownError.message);
    if (own && own.plan !== 'free') {
      res.status(200).json({ ok: true, claimed: false });
      return;
    }

    // Without a Stripe key nothing is for sale, so there is nothing to claim.
    if (!process.env.STRIPE_SECRET_KEY) {
      res.status(200).json({ ok: true, claimed: false });
      return;
    }
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    // The list is current to the second but matches capitals exactly. Search
    // ignores capitals but can lag by a minute, so it is the second try.
    let customers = (await stripe.customers.list({ email: user.email, limit: 100 })).data;
    if (!customers.length) {
      const quoted = user.email.replace(/[\\"]/g, '\\$&');
      customers = (await stripe.customers.search({ query: `email:"${quoted}"`, limit: 100 })).data;
    }

    for (const customer of customers) {
      if ((customer.email || '').toLowerCase() !== user.email.toLowerCase()) continue;
      const { data: subscriptions } = await stripe.subscriptions.list({ customer: customer.id, status: 'all', limit: 100 });
      // Not the one this account already had: api/end-unpaid-plans.js closes a
      // plan that is still past_due in Stripe, and this must not reopen it.
      const subscription = subscriptions.find((s) => KEEPS_ACCESS.includes(s.status)
        && s.id !== (own && own.stripe_subscription_id));
      if (!subscription) continue;

      // Already unlocking another account, so it is not this one's to take.
      const { data: taken, error: takenError } = await admin
        .from('subscribers').select('user_id').eq('stripe_customer_id', customer.id).neq('user_id', user.id).limit(1);
      if (takenError) throw new Error(takenError.message);
      if (taken.length) continue;

      const { error: writeError } = await admin.from('subscribers').upsert({
        user_id: user.id,
        stripe_customer_id: customer.id,
        stripe_subscription_id: subscription.id,
        ...subscriberFields(subscription),
      }, { onConflict: 'user_id' });
      if (writeError) throw new Error(writeError.message);
      res.status(200).json({ ok: true, claimed: true });
      return;
    }
    res.status(200).json({ ok: true, claimed: false });
  } catch (err) {
    console.error(`[claim-subscription] ${String((err && err.message) || err)}`);
    res.status(500).json({ ok: false, error: 'Could not check for a subscription.' });
  }
};
