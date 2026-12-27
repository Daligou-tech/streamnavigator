// Shared by the condo guides. The free check and the paid report need the AI
// provider, so nothing links to them until the site says they are working. If
// the question cannot be answered, the links stay hidden.
(function () {
  'use strict';
  fetch('/api/report-availability?product=hoa')
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (!d || d.available !== true) return;
      document.querySelectorAll('.check-open').forEach(function (el) { el.hidden = false; });
      document.querySelectorAll('.check-closed').forEach(function (el) { el.hidden = true; });
    })
    .catch(function () { /* stays closed */ });
})();
