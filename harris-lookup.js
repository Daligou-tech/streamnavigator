// The Harris County protest pages: go to a ZIP code, and filter a neighborhood
// table. Both controls start hidden, so without script the full tables remain.
(function () {
  'use strict';
  var form = document.getElementById('zip-form');
  if (form) {
    form.hidden = false;
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var href = '/harris-county-protest-results/' + document.getElementById('zip').value.trim().slice(0, 5);
      var links = Array.prototype.slice.call(document.querySelectorAll('#zips a'));
      var known = links.some(function (a) { return a.getAttribute('href') === href; });
      document.getElementById('zip-missing').hidden = known;
      if (known) window.location.assign(href);
    });
  }

  var panel = document.getElementById('hood-filter');
  if (panel) {
    panel.hidden = false;
    var rows = Array.prototype.slice.call(document.querySelectorAll('#hoods tbody tr'));
    document.getElementById('hood').addEventListener('input', function () {
      var want = this.value.trim().toLowerCase();
      rows.forEach(function (r) { r.hidden = r.cells[0].textContent.toLowerCase().indexOf(want) < 0; });
    });
  }
}());
