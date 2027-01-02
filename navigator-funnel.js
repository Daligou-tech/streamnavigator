// Counts page views, and the optional "Who are you?" answer on a guide. No
// cookies, no visitor id, nothing the visitor typed: see section 2 of
// privacy-policy.html, which describes exactly this.
//
// Where a visit came from is read once, on the page it lands on, and kept in
// sessionStorage for the later pages. It is gone when the tab closes.
(function () {
  'use strict';
  var SOURCE_KEY = 'sn_funnel_source';
  var INTERNAL_KEY = 'sn_internal';
  var UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'];

  // Storage throws in private modes. Measurement is lost then; the page is not.
  function get(store, key) { try { return window[store].getItem(key); } catch (e) { return null; } }
  function set(store, key, value) { try { window[store].setItem(key, value); } catch (e) { /* see above */ } }

  // Only people on the real site count: not test copies, and not robots.
  if (navigator.webdriver || window.location.hostname !== 'www.streamnavigator.ai') return;
  if (/bot|crawl|spider|slurp|preview|headless|lighthouse|monitor/i.test(navigator.userAgent)) return;

  var path = window.location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';
  var params = new URLSearchParams(window.location.search);
  // ?internal=1 marks this browser as ours, ?internal=0 undoes it.
  if (params.has('internal')) set('localStorage', INTERNAL_KEY, params.get('internal') === '0' ? '0' : '1');

  var referrerHost = '';
  try { referrerHost = new URL(document.referrer).hostname; } catch (e) { /* no referrer */ }
  var bare = function (h) { return h.replace(/^www\./, ''); };
  var navigation = window.performance && performance.getEntriesByType
    && performance.getEntriesByType('navigation')[0];
  var arrivedFresh = !navigation || navigation.type === 'navigate';
  var isLanding = arrivedFresh && bare(referrerHost) !== bare(window.location.hostname);

  var source = null;
  try { source = JSON.parse(get('sessionStorage', SOURCE_KEY) || 'null'); } catch (e) { /* rebuilt below */ }
  if (!source || (isLanding && params.has('utm_source'))) {
    source = { landing_path: path, referrer_host: isLanding ? referrerHost : '' };
    UTM.forEach(function (k) { source[k] = params.get(k) || ''; });
    set('sessionStorage', SOURCE_KEY, JSON.stringify(source));
  }

  function track(event, _, visitorRole) {
    var body = JSON.stringify({ visit: Object.assign({}, source, {
      event: event,
      path: path,
      is_landing: event === 'view' && isLanding,
      internal: get('localStorage', INTERNAL_KEY) === '1',
      visitor_role: visitorRole || undefined,
    }) });
    try {
      // keepalive, because the page may be closing. The key is public: see
      // data/migrations/2027-01-02-public-site-calls.sql for what it can write.
      fetch('https://xugqhyfdiwbbenclmpon.supabase.co/rest/v1/rpc/log_visit', {
        method: 'POST', body: body, keepalive: true,
        headers: { 'content-type': 'application/json', apikey: 'sb_publishable_rJXBUjeNaGA2iRsEZC4fxw_RoNepfbV' },
      }).catch(function () {});
    } catch (e) { /* never let measurement break the page */ }
  }
  window.trackFunnel = track;

  track('view');
}());
