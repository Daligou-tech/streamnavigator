// Stripe webhook for the 10 Navigator product Payment Links — deliberately
// separate from the existing api/stripe-webhook.js (which handles the
// streaming product's subscriptions) so the two product lines never share
// a webhook secret or interfere with each other.
//
// Each Navigator page sends the customer to its Stripe Payment Link with
// ?client_reference_id=<submission id> appended (see navigator-shared.js
// on each product page). When Stripe calls back here after a successful
// one-time payment, this just marks that submission "paid" — it does NOT
// do any report generation itself (see api/get-navigator-submission.js for
// why: keeping this webhook fast and simple is what actually matters for
// Stripe's retry behavior, and Contractor Navigator's report is triggered
// lazily on the customer's first status poll instead).
//
// One-time setup once this is deployed:
//   1. Create the 10 Payment Links in Stripe Dashboard -> Payment links
//      (see the price list in each page's PAYMENT PORTAL SETUP comment).
//   2. Stripe Dashboard -> Developers -> Webhooks -> Add endpoint
//      -> https://streamnavigator.ai/api/navigator-stripe-webhook
//      -> events: checkout.session.completed
//   3. Copy that endpoint's signing secret into this Vercel project's
//      NAVIGATOR_STRIPE_WEBHOOK_SECRET environment variable.
//   4. STRIPE_SECRET_KEY is reused from the existing streaming product's
//      configuration — nothing new needed there.

const Stripe = require('stripe');
const { getSupabaseAdmin, ALLOWED_PRODUCTS } = require('./_lib/supabaseAdmin');
const { sendFailureAlert } = require('./_lib/alerts');
const { emailOrderConfirmation } = require('./_lib/report-delivery');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method not allowed' });
    return;
  }

  const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY;
  const WEBHOOK_SECRET = process.env.NAVIGATOR_STRIPE_WEBHOOK_SECRET;
  if (!STRIPE_SECRET_KEY || !WEBHOOK_SECRET) {
    res.status(500).json({ ok: false, error: 'Missing STRIPE_SECRET_KEY or NAVIGATOR_STRIPE_WEBHOOK_SECRET env vars' });
    return;
  }

  const stripe = new Stripe(STRIPE_SECRET_KEY);

  let event;
  try {
    const rawBody = await buffer(req);
    const signature = req.headers['stripe-signature'];
    event = stripe.webhooks.constructEvent(rawBody, signature, WEBHOOK_SECRET);
  } catch (err) {
    res.status(400).json({ ok: false, error: `Webhook signature verification failed: ${err.message}` });
    return;
  }

  try {
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;
      const submissionId = session.client_reference_id;
      if (!submissionId) {
        // Somebody paid on a bare payment link, so there is nothing to write a
        // report from and nothing that would refund them. A person has to act.
        // The yearly streaming plan is a subscription and belongs to
        // api/stripe-webhook.js, so it is not this case.
        if (session.mode === 'payment' && session.payment_status === 'paid') {
          await sendFailureAlert({
            submissionId: 'none',
            product: 'unknown',
            error: `Paid with no submission attached. Refund or contact the customer in Stripe: checkout session ${session.id}`,
          });
        }
        res.status(200).json({ ok: true, skipped: true, reason: 'No client_reference_id on this session' });
        return;
      }

      const admin = getSupabaseAdmin();
      const { data: submission, error: readError } = await admin
        .from('navigator_submissions')
        .select('id, product, email, access_token, stripe_checkout_session_id')
        .eq('id', submissionId)
        .maybeSingle();
      // Answering 200 here would tell Stripe the payment was recorded, and it
      // would never send it again. A 500 makes Stripe retry. 22P02 is a
      // reference that is not a UUID, which no retry will fix.
      if (readError && readError.code !== '22P02') throw new Error(`Could not read submission: ${readError.message}`);

      if (!submission || !ALLOWED_PRODUCTS.includes(submission.product)) {
        res.status(200).json({ ok: true, skipped: true, reason: 'Unknown submission — not a Navigator product payment' });
        return;
      }

      // Stripe can deliver the same event twice. Setting 'paid' again on a
      // finished order would send it back to be generated a second time.
      if (submission.stripe_checkout_session_id === session.id) {
        res.status(200).json({ ok: true, skipped: true, reason: 'Already recorded' });
        return;
      }

      const { error: writeError } = await admin
        .from('navigator_submissions')
        .update({
          status: 'paid',
          stripe_customer_id: session.customer || null,
          stripe_checkout_session_id: session.id,
          price_cents: session.amount_total ?? null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', submissionId);
      if (writeError) throw new Error(`Could not record payment: ${writeError.message}`);

      await emailOrderConfirmation(submission, session);
    }

    res.status(200).json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || 'Unexpected error' });
  }
};

module.exports.config = { api: { bodyParser: false } };

async function buffer(readable) {
  const chunks = [];
  for await (const chunk of readable) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}
