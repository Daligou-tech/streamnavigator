'use strict';

// Without this a report written in late December told a customer to "act by
// November 1". Used by the shared report prompt and the contractor opening.
function todayRule(now = new Date()) {
  const today = now.toLocaleDateString('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'long', day: 'numeric' });
  return `TODAY IS ${today}. Compare every date in the findings and documents with it. Never tell the customer to act before a date that has passed. Where a deadline, renewal, offer or closing date has passed, say so in one sentence and give the step that still works now: after a closing, a correction is a refund request to the lender rather than a change before signing; after a renewal, it is a change to the policy now in force; after an offer has expired, it is a new quote.`;
}

module.exports = { todayRule };
