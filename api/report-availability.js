// Whether a paid report can be written right now, for ?product=<name>.
//
// The product pages learn this from api/navigator-intake.js, which refuses the
// submission before checkout. The two free-scorecard pages sell a submission
// that already exists, so they never call intake and ask here instead.

const { canTakePaidWork } = require('./_lib/provider-health');

module.exports = async function handler(req, res) {
  const { ok } = await canTakePaidWork(req.query && req.query.product);
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ ok: true, available: ok });
};
