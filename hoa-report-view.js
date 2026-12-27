// The HOA report, arranged for a reader. One description of what is shown,
// used by navigator-status.html in the browser and api/_lib/pdf-report.js on
// the server.
//
// They used to be written separately, and drifted: the PDF, which is the copy
// most buyers keep, had no concerns and no assessment risk in it, and neither
// showed the questions to send the HOA that the page sells.
// tests/hoa-report-view.test.js fails if a field the engine must return
// is missing from either one.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.hoaReportView = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function list(value) { return Array.isArray(value) ? value.filter(Boolean) : []; }

  // Keeps only label/value pairs that have a value.
  function rows(pairs) {
    return pairs.filter(function (p) { return p[1] && String(p[1]).trim(); });
  }

  // One entry per page range: a finding often quotes the same pages five times.
  function cites(value) {
    var seen = {};
    return list(value).filter(function (c) {
      var ref = pageRef(c);
      if (seen[ref]) return false;
      seen[ref] = true;
      return true;
    });
  }

  // Page references without the quotes, for a block whose passages are quoted
  // elsewhere on the page.
  function refs(value) {
    return cites(value).slice(0, 3).map(function (c) { return { document_title: c.document_title, page_start: c.page_start, page_end: c.page_end }; });
  }

  function isCited(finding) { return list(finding.citations).length > 0; }

  function risk(label, r) {
    if (!r) return null;
    return {
      title: label + ': ' + (r.likelihood || 'Cannot assess'),
      rows: r.estimate_basis === undefined ? rows([['Estimated cost per unit', rangeOf(r)]]) : [],
      text: [r.rationale, r.basis && 'Basis: ' + r.basis].filter(Boolean),
      citations: refs(r.citations),
    };
  }

  function restrictions(rx) {
    var out = [];
    var leasing = rx.leasing || {};
    if (leasing.restricted) {
      out.push({
        title: 'Renting the unit out: ' + leasing.restricted,
        rows: rows([
          ['Cap', leasing.cap], ['Currently', leasing.current_status],
          ['Minimum lease', leasing.minimum_lease_term],
          ['Must occupy first', leasing.owner_occupancy_requirement],
          ['Short-term rentals', leasing.short_term_rentals],
        ]),
        text: [leasing.detail].filter(Boolean),
        citations: cites(leasing.citations),
      });
    }
    function group(title, items, toRow) {
      if (!items.length) return;
      out.push({
        title: title,
        rows: rows(items.map(toRow)),
        text: [],
        citations: cites(items.reduce(function (all, i) { return all.concat(list(i.citations)); }, [])),
      });
    }
    group('Due at closing, on top of the purchase price', list(rx.fees_at_closing), function (f) {
      return [f.label || 'Fee', [f.amount, f.payer && '(' + f.payer + ')'].filter(Boolean).join(' ')];
    });
    group('House rules', list(rx.use_restrictions), function (u) { return [u.topic || 'Rule', u.rule]; });
    var fin = rx.financeability || {};
    if (list(fin.concerns).length || fin.fha_va_status || fin.detail) {
      out.push({
        title: 'Financing and resale',
        rows: rows([['FHA / VA', fin.fha_va_status]]),
        text: list(fin.concerns).slice(1).concat(fin.detail || []), // the answer shows the first
        citations: refs(fin.citations),
      });
    }
    return out;
  }

  function percent(value) {
    var m = /(\d+(?:\.\d+)?)\s*%/.exec(String(value || ''));
    return m ? Number(m[1]) : null;
  }
  function dollars(value) {
    var m = /\$\s*([\d,]+(?:\.\d+)?)/.exec(String(value || ''));
    return m ? Number(m[1].replace(/,/g, '')) : null;
  }

  function rangeOf(r) {
    var low = r.estimated_per_unit_low, high = r.estimated_per_unit_high;
    return low && high && low !== high ? low + ' to ' + high : low || high || '';
  }

  // Facts from the report, sorted by the decision they bear on. Never a
  // recommendation: /hoa promises we do not tell anyone whether to buy.
  function decisionFacts(report) {
    var rh = report.reserve_health || {}, sig = report.risk_signals || {};
    var rx = report.restrictions || {}, leasing = rx.leasing || {};
    var soon = report.short_term_risk || {}, later = report.mid_term_risk || {};
    var pf = percent(rh.percent_funded);
    var paid = dollars(rh.annual_contribution), advised = dollars(rh.recommended_contribution);
    var ahead = [], renegotiate = [], cancel = [];

    if (pf !== null && pf > 70) ahead.push('Reserves are ' + rh.percent_funded + ' funded.');
    if (paid !== null && advised !== null && paid >= advised) ahead.push('The budget funds reserves at or above what the reserve study recommends.');
    list(report.looks_sound).forEach(function (s) { ahead.push(s); });
    if (soon.likelihood === 'Unlikely') ahead.push('An assessment in the next 12 months looks unlikely.');
    if (leasing.restricted === 'No restriction found') ahead.push('No limit on renting the unit out was found.');

    if (rangeOf(soon) || rangeOf(later)) renegotiate.push('The estimated assessment above is a cost the price may not reflect.');
    if (paid !== null && advised !== null && paid < advised) {
      renegotiate.push('The budget puts ' + rh.annual_contribution + ' a year into reserves; the study recommends ' + rh.recommended_contribution + '.');
    }
    var fees = rows(list(rx.fees_at_closing).map(function (f) { return [f.label || 'Fee', f.amount]; }));
    if (fees.length) renegotiate.push('Due at closing: ' + fees.map(function (f) { return f[0] + ' ' + f[1]; }).join(', ') + '.');

    if (soon.likelihood === 'Already announced') cancel.push('A special assessment has already been announced.');
    else if (soon.likelihood === 'Likely') cancel.push('An assessment in the next 12 months looks likely.');
    if (pf !== null && pf < 30) cancel.push('Reserves are ' + rh.percent_funded + ' funded, which is widely treated as weak.');
    if (rh.weakest_pool && rh.weakest_pool.percent < 30) {
      cancel.push('One reserve pool is weak on its own: ' + list(rh.pool_rows).filter(function (p) { return p[0] === rh.weakest_pool.name; }).map(function (p) { return p.join(', '); })[0] + '.');
    }
    var inspected = ((sig.building || {}).inspection || {}).status;
    if (inspected === 'Repairs required' || inspected === 'Phase two required') cancel.push('A structural inspection result: ' + inspected.toLowerCase() + '.');
    if (sig.material_litigation === true) cancel.push('The documents show significant litigation or a construction-defect claim.');
    if (sig.association_borrowing === true) cancel.push('The association is borrowing.');
    if (sig.insurance_red_flag === true) cancel.push('There is an insurance problem that could pass costs to owners.');
    if (leasing.restricted === 'Restricted' || leasing.restricted === 'Prohibited') cancel.push('Renting the unit out is ' + leasing.restricted.toLowerCase() + '.');
    if (list((rx.financeability || {}).concerns).length) cancel.push('A lender may question this building: ' + rx.financeability.concerns[0].replace(/\.$/, '') + '.');

    return [
      { title: 'Supports going ahead', facts: ahead },
      { title: 'Worth raising if you renegotiate', facts: renegotiate },
      { title: 'Supports cancelling', facts: cancel },
    ];
  }

  // 'YYYY-MM-DD', read as a calendar date rather than a moment in UTC.
  function deadline(iso, today) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    if (!m) return '';
    var due = Date.UTC(m[1], m[2] - 1, m[3]);
    var name = new Date(due).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
    if (!today) return 'Your cancellation date: ' + name + '.';
    var left = Math.round((due - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000);
    if (left < 0) return 'Your cancellation date, ' + name + ', has passed.';
    return 'Your cancellation date is ' + name + ': '
      + (left === 0 ? 'today' : left === 1 ? '1 day left' : left + ' days left') + '.';
  }

  var MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  // First and last day of "January 14, 2027" or "January 2027".
  function span(when) {
    var m = /^\s*([A-Za-z]+)\s+(?:(\d{1,2}),?\s+)?(\d{4})\s*$/.exec(when || '');
    var month = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
    if (month < 0) return null;
    return m[2] ? [Date.UTC(m[3], month, m[2]), Date.UTC(m[3], month, m[2])] : [Date.UTC(m[3], month, 1), Date.UTC(m[3], month + 1, 0)];
  }

  // Decisions still to come, set against the buyer's own deadline.
  function decisionsAhead(report, iso) {
    var cancel = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    var by = cancel ? Date.UTC(cancel[1], cancel[2] - 1, cancel[3]) : null;
    var day = by === null ? '' : new Date(by).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    return list(report.upcoming_decisions).map(function (d) {
      var s = span(d.when);
      var against = by === null ? 'check this against your cancellation date'
        : !s ? 'may come after your cancellation date, ' + day
          : s[0] > by ? 'after your cancellation date, ' + day
            : s[1] >= by ? 'may fall on or after your cancellation date, ' + day
              : 'before your cancellation date, ' + day;
      var source = list(d.citations)[0];
      return [d.when || 'No date given', d.decision + ': ' + against + '.' + (source ? ' (' + pageRef(source) + ')' : '')];
    });
  }

  // A message to the association or listing agent, ready to send. Reports
  // written before it existed hold plain strings here.
  function message(report, iso) {
    function line(item, name) {
      var source = list(item.citations)[0];
      return '- ' + (typeof item === 'string' ? item : item[name] || '') + (source ? ' (see ' + pageRef(source) + ')' : '');
    }
    var docs = list(report.documents_missing).concat(list((report.checks || {}).ask)).map(function (d) { return line(d, 'document'); });
    var questions = list(report.questions_for_hoa).map(function (q) { return line(q, 'question'); });
    if (!docs.length && !questions.length) return [];
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    var by = m ? ' before ' + new Date(Date.UTC(m[1], m[2] - 1, m[3])).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' }) : ' as soon as you can';
    return ['Hello,', 'I am buying a unit in your association and need the following' + by + '.']
      .concat(docs.length ? ['Please send me:'].concat(docs) : [])
      .concat(questions.length ? ['Please answer:'].concat(questions) : [])
      .concat(['Thank you.']);
  }

  // The one-screen answer. `opts.today` adds a countdown; a PDF leaves it out
  // because it is read later.
  function answer(report, opts) {
    opts = opts || {};
    var rx = report.restrictions || {}, leasing = rx.leasing || {};
    var bill = [['Next 12 months', report.short_term_risk], ['1 to 5 years', report.mid_term_risk]]
      .filter(function (p) { return p[1]; })
      .map(function (p) {
        var range = rangeOf(p[1]);
        if (p[1].same_bill_as_short_term === true) return [p[0], (p[1].likelihood || 'Cannot assess') + ': the same bill as above, delayed or paid over time'];
        return [p[0], (p[1].likelihood || 'Cannot assess') + (range ? ': ' + range + ' per unit (estimate). ' + (p[1].estimate_basis || '') : '. No dollar estimate is possible from these documents')];
      });
    var rules = [];
    if (leasing.restricted === 'Restricted' || leasing.restricted === 'Prohibited') {
      rules.push(['Renting it out', [leasing.restricted, leasing.cap && 'Cap: ' + leasing.cap, leasing.current_status,
        leasing.owner_occupancy_requirement && 'Must occupy first: ' + leasing.owner_occupancy_requirement].filter(Boolean).join('. ')]);
    }
    list(rx.use_restrictions).filter(function (u) { return /\bage\b|55|pet|vehicle|parking/i.test(u.topic || ''); }).forEach(function (u) { rules.push([u.topic, u.rule]); });
    if ((report.risk_signals || {}).material_litigation === true) rules.push(['Lawsuits', 'The documents show significant litigation or a construction-defect claim']);

    return {
      deadline: deadline(opts.cancellationDate, opts.today),
      bill: bill,
      rules: rows(rules),
      risks: list(report.findings).filter(isCited).slice(0, 3).map(function (f) {
        return { concern: f.concern || '', detail: f.detail || '', citations: cites(f.citations), pinpoint: f.pinpoint };
      }),
      decision: decisionFacts(report),
      decisions: decisionsAhead(report, opts.cancellationDate),
      ask: message(report).length ? 'A message asking for the missing documents and answers is ready to send, below.' : '',
    };
  }

  // [{ id, title, entries: [{ title, tag, rows, text, citations, pinpoint }] }]
  // or, for a plain list, [{ id, title, items: [string] }]. Empty blocks are
  // left out.
  function blocks(report, opts) {
    var letter = message(report, (opts || {}).cancellationDate);
    var rh = report.reserve_health || {};
    var findings = list(report.findings);
    var reserveRows = rows([
      ['Percent funded', rh.percent_funded], ['Reserve balance', rh.reserve_balance],
      ['Fully funded balance', rh.fully_funded_balance],
    ].concat(list(rh.pool_rows), [
      ['Contributed each year', rh.annual_contribution],
      ['Study recommends each year', rh.recommended_contribution],
    ]));
    var basis = report.risk_score_basis;
    // Built by api/_lib/hoa-figures.js, and first because it is what the buyer
    // paid for. Reports written before it existed do not carry it.
    var checks = report.checks ? [{ id: 'checks', title: report.checks.title, entries: list(report.checks.entries).map(function (e) {
      return { title: e.title, rows: rows(e.rows), text: list(e.text), citations: cites(e.citations), pinpoint: e.pinpoint, sources: list(e.sources) };
    }) }] : [];
    if (letter.length) {
      checks.push({ id: 'message', title: 'A message to send to the association or listing agent', copy: letter.join('\n'),
        entries: [{ title: '', rows: [], text: letter, citations: [] }] });
    }
    return checks.concat([
      { id: 'summary', title: 'Summary, and how the risk score was reached', entries: [
        { title: '', rows: rows([['Risk score', report.risk_score]]), text: [report.summary, basis, report.risk_rationale].filter(Boolean), citations: [] },
      ] },
      { id: 'risk', title: 'Special-assessment risk', entries: [
        risk('Next 12 months', report.short_term_risk),
        (report.mid_term_risk || {}).same_bill_as_short_term === true ? null : risk('1 to 5 years', report.mid_term_risk),
      ].filter(Boolean) },
      // The first three are in the answer, in full.
      { id: 'findings', title: 'More concerns, with the pages they came from',
        entries: findings.filter(isCited).slice(3).map(function (f) {
          return { title: f.concern || '', tag: f.severity, rows: [], text: [f.detail].filter(Boolean),
            citations: cites(f.citations), pinpoint: f.pinpoint };
        }) },
      { id: 'reserves', title: 'Reserves', entries: !report.checks && (reserveRows.length || rh.assessment)
        ? [{ title: '', rows: reserveRows, text: [rh.assessment].concat(list(rh.notes)).filter(Boolean), citations: cites(rh.citations) }] : [] },
      { id: 'restrictions', title: 'What you can and cannot do with the unit', entries: restrictions(report.restrictions || {}) },
      // Real enough to ask about, but the page promises that every concern
      // cites its page, so these are not listed as concerns.
      { id: 'unsourced', title: 'Also worth asking about: we could not tie these to a page',
        items: findings.filter(function (f) { return !isCited(f); }).map(function (f) {
          return [f.concern, f.detail].filter(Boolean).join('. ').replace(/\.\. /g, '. ');
        }) },
      { id: 'closing', title: report.closing_title || 'Before your contingency expires',
        items: String(report.closing_body || '').split('\n').map(function (l) { return l.replace(/^[\s☐□•*-]+/, '').trim(); }).filter(Boolean) },
      { id: 'numbers', title: 'Key numbers', entries: list(report.key_numbers).length
        ? [{ title: '', rows: rows(report.key_numbers.map(function (n) { return [n.label, n.value]; })), text: [], citations: [] }] : [] },
    ]).concat(list(report.sections).map(function (s) {
      return { id: 'section', title: s.title || 'More detail', items: list(s.items) };
    })).concat([
      { id: 'uncertain', title: "What we couldn't verify", items: list(report.missing_or_uncertain) },
      { id: 'reviewed', title: 'Documents we read', items: list(report.documents_reviewed) },
    ]).filter(function (b) { return (b.entries || b.items).length; });
  }

  function pageRef(c) {
    var pages = !c.page_start ? ''
      : c.page_end && c.page_end !== c.page_start ? ', pp. ' + c.page_start + '-' + c.page_end
        : ', p. ' + c.page_start;
    return (c.document_title || 'Source document') + pages;
  }

  return { answer: answer, blocks: blocks, pageRef: pageRef };
});
