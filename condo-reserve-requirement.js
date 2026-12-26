// The 15% reserve calculator on /condo-reserve-requirement. Runs in the
// browser only. It reports a share of the budget and never a loan outcome.
(function () {
  'use strict';

  function parseAmount(text) {
    var cleaned = String(text).replace(/[$,\s]/g, '');
    return /^\d+(\.\d+)?$/.test(cleaned) ? Number(cleaned) : null;
  }

  function reserveShare(reserves, income) {
    if (reserves === null || !income) return null;
    return {
      // Rounded down to one decimal, so 14.96% never displays as 15.0%.
      percent: Math.floor(reserves / income * 1000 + 1e-9) / 10,
      shortfall: Math.max(0, Math.ceil(income * 0.15 - reserves - 1e-6)),
    };
  }

  function message(share) {
    if (share.shortfall === 0) return 'At or above 15%. The lender does its own calculation and checks more than reserves.';
    return '$' + share.shortfall.toLocaleString('en-US') + ' a year short of 15%'
      + (share.percent >= 10 ? ', but at or above the earlier 10% minimum.' : ', and below the earlier 10% minimum too.')
      + ' Ask whether the lender can use the association’s reserve study instead.';
  }

  if (typeof module !== 'undefined') {
    module.exports = { parseAmount: parseAmount, reserveShare: reserveShare, message: message };
    return;
  }

  var reserves = document.getElementById('reserves');
  var income = document.getElementById('income');
  var result = document.getElementById('result');
  var hint = result.innerHTML;

  function update() {
    var share = reserveShare(parseAmount(reserves.value), parseAmount(income.value));
    if (!share) { result.innerHTML = hint; return; }
    result.innerHTML = '<div class="fig"></div><p></p>';
    result.querySelector('.fig').textContent = share.percent.toFixed(1) + '%';
    result.querySelector('p').textContent = message(share);
  }
  reserves.addEventListener('input', update);
  income.addEventListener('input', update);

  // Counted once per page load, so changing your mind is not a second person.
  document.getElementById('role').addEventListener('change', function (e) {
    if (!e.target.value) return;
    if (window.trackFunnel) window.trackFunnel('visitor_role', null, e.target.value);
    document.getElementById('role-question').innerHTML = '<p class="muted" role="status">Thank you.</p>';
  });
})();
