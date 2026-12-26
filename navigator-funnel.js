// First-party funnel measurement. Sends page views and three later steps to
// /api/funnel. No cookies, no visitor id, nothing the customer typed: see
// section 2 of privacy-policy.html, which describes exactly this.
//
// Where a visit came from is read once, on the page it lands on, and kept in
// sessionStorage so the checkout three pages later still knows. It is gone when
// the tab closes.
(function () {
  'use strict';
  var SOURCE_KEY = 'sn_funnel_source';
  var STARTED_KEY = 'sn_funnel_started_';
  var INTERNAL_KEY = 'sn_internal';
  var UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'];

  // Storage throws in private modes. Measurement is lost then; the page is not.
  function get(store, key) { try { return window[store].getItem(key); } catch (e) { return null; } }
  function set(store, key, value) { try { window[store].setItem(key, value); } catch (e) { /* see above */ } }

  if (navigator.webdriver) return;

  var path = window.location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';
  var params = new URLSearchParams(window.location.search);
  // ?internal=1 marks this browser as ours, ?internal=0 undoes it.
  if (params.has('internal')) set('localStorage', INTERNAL_KEY, params.get('internal') === '0' ? '0' : '1');

  var referrerHost = '';
  try { referrerHost = new URL(document.referrer).hostname; } catch (e) { /* no referrer */ }
  var bare = function (h) { return h.replace(/^www\./, ''); };
  // Returning from Stripe is the same visit continuing, not a new one.
  var fromStripe = /(^|\.)stripe\.com$/.test(referrerHost);
  var navigation = window.performance && performance.getEntriesByType
    && performance.getEntriesByType('navigation')[0];
  var arrivedFresh = !navigation || navigation.type === 'navigate';
  var isLanding = arrivedFresh && !fromStripe && bare(referrerHost) !== bare(window.location.hostname);

  var source = null;
  try { source = JSON.parse(get('sessionStorage', SOURCE_KEY) || 'null'); } catch (e) { /* rebuilt below */ }
  if (!source || (isLanding && params.has('utm_source'))) {
    source = { landing_path: path, referrer_host: isLanding ? referrerHost : '' };
    UTM.forEach(function (k) { source[k] = params.get(k) || ''; });
    set('sessionStorage', SOURCE_KEY, JSON.stringify(source));
  }

  function track(event, submissionId, visitorRole) {
    var body = JSON.stringify(Object.assign({}, source, {
      event: event,
      path: path,
      is_landing: event === 'view' && isLanding,
      internal: get('localStorage', INTERNAL_KEY) === '1',
      submission_id: submissionId || null,
      visitor_role: visitorRole || undefined,
    }));
    try {
      // keepalive, because checkout is recorded as the page is being left.
      fetch('/api/funnel', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: body, keepalive: true,
      }).catch(function () {});
    } catch (e) { /* never let measurement break a purchase */ }
  }
  window.trackFunnel = track;

  track('view');

  // The first time someone fills in anything on a product page. Listening on
  // the document covers every form, including rows the page adds later. The
  // server drops this for pages that are not a product.
  function started() {
    document.removeEventListener('input', started, true);
    document.removeEventListener('change', started, true);
    document.removeEventListener('drop', started, true);
    if (path === '/dashboard' || get('sessionStorage', STARTED_KEY + path)) return;
    set('sessionStorage', STARTED_KEY + path, '1');
    track('check_started');
  }
  document.addEventListener('input', started, true);
  document.addEventListener('change', started, true);
  document.addEventListener('drop', started, true);
}());
