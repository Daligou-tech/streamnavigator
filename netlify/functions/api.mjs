// Every /api address the site still uses.
import authEmail from '../../api/auth-email.js';
import claimSubscription from '../../api/claim-subscription.js';
import createPortalSession from '../../api/create-portal-session.js';
import funnel from '../../api/funnel.js';
import householdSummary from '../../api/household-summary.js';
import inviteHouseholdMember from '../../api/invite-household-member.js';
import removeHouseholdMember from '../../api/remove-household-member.js';
import stripeWebhook from '../../api/stripe-webhook.js';
import unsubscribe from '../../api/unsubscribe.js';
import { run } from '../node-handler.mjs';

const handlers = {
  'auth-email': authEmail,
  'claim-subscription': claimSubscription,
  'create-portal-session': createPortalSession,
  funnel,
  'household-summary': householdSummary,
  'invite-household-member': inviteHouseholdMember,
  'remove-household-member': removeHouseholdMember,
  'stripe-webhook': stripeWebhook,
  unsubscribe,
};

export default async (request, context) => {
  const name = new URL(request.url).pathname.replace(/^\/api\//, '').replace(/\/$/, '');
  if (!Object.hasOwn(handlers, name)) return Response.json({ ok: false, error: 'Not found' }, { status: 404 });
  return run(handlers[name], request, context);
};

export const config = { path: '/api/*' };
