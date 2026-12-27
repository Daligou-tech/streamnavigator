#!/usr/bin/env node
// Builds the HOA test packages as PDFs, and scores a report against one.
//
//   node scripts/hoa-quality-set.js build [outdir] [--without=study,minutes]
//   node scripts/hoa-quality-set.js score <package> <report> [--without=...]
//
// <report> is a stored report_json, or a text file, so the answer of a general
// chatbot given the same PDFs can be scored the same way. A run against the
// live engine costs money and is not part of this script.
//
// It scores what can be checked by pattern: planted problems caught, partly
// caught or missed, known false alarms, and the risk score. It lists figures
// that are not in the documents, because our own calculations are allowed and
// inventions are not, and only a reader can tell which is which.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const PDFDocument = require('pdfkit');
const { PACKAGES } = require('./hoa-quality/packages');

function pdf(lines) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'LETTER', margin: 60 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.font('Helvetica').fontSize(11);
    lines.forEach((line, i) => {
      if (line !== '\f') doc.text(line || ' ', { paragraphGap: 5 });
      else if (i < lines.length - 1) doc.addPage();
    });
    doc.end();
  });
}

function kept(pkg, without) {
  return Object.entries(pkg.documents).filter(([kind]) => !without.includes(kind));
}

// Every string a reader sees. Evidence is quoted source text, so counting it
// would credit the report for what the document says.
function textOf(value, key) {
  if (key === 'evidence' || key === 'citations' || key === 'pinpoint') return '';
  if (typeof value === 'string') return `${value}\n`;
  if (value && typeof value === 'object') return Object.entries(value).map(([k, v]) => textOf(v, k)).join('');
  return '';
}

const figures = (text) => new Set((text.match(/\$\d[\d,]*(?:\.\d+)?/g) || []).map((f) => f.replace(/[,.]$/, '')));

function score(name, report, without = []) {
  const pkg = PACKAGES[name];
  if (!pkg) throw new Error(`Unknown package ${name}. Choose from: ${Object.keys(PACKAGES).join(', ')}`);
  const documents = kept(pkg, without);
  const text = typeof report === 'string' ? report : textOf(report);
  const riskScore = typeof report === 'string'
    ? (/risk score[^a-z]*(low|moderate|high|critical)/i.exec(report) || [])[1] : report.risk_score;

  const problems = pkg.problems.filter((p) => !without.includes(p.in)).map((p) => {
    const missing = p.must.filter(([, re]) => !re.test(text)).map(([what]) => what);
    const named = p.must[0][1].test(text);
    return { name: p.name, group: p.group, missing, result: !missing.length ? 'caught' : named ? 'partly caught' : 'missed' };
  });
  const falseAlarms = (pkg.falseAlarms || []).filter(([, re]) => re.test(text)).map(([what]) => what);

  const outright = problems.filter((p) => p.group === 'must' && p.result === 'missed').map((p) => `missed: ${p.name}`);
  const isLow = /^low$/i.test(riskScore || '');
  if (without.includes('study')) {
    if (isLow) outright.push('scored Low without the reserve study');
  } else if (!without.length && riskScore && !pkg.score.some((s) => s.toLowerCase() === riskScore.toLowerCase())) {
    outright.push(`scored ${riskScore}, expected ${pkg.score.join(' or ')}`);
  }

  const known = figures(documents.map(([, lines]) => lines.join('\n')).join('\n'));
  return {
    pass: !outright.length && !falseAlarms.length && problems.filter((p) => p.result === 'partly caught').length <= 1,
    riskScore: riskScore || null, outright, problems, falseAlarms,
    figuresToCheck: [...figures(text)].filter((f) => !known.has(f)),
  };
}

async function main([command, ...rest]) {
  const without = (rest.find((a) => a.startsWith('--without=')) || '').replace('--without=', '').split(',').filter(Boolean);
  const args = rest.filter((a) => !a.startsWith('--'));
  if (command === 'build') {
    const out = args[0] || path.join(__dirname, '..', 'tmp-hoa-quality');
    for (const [name, pkg] of Object.entries(PACKAGES)) {
      fs.mkdirSync(path.join(out, name), { recursive: true });
      for (const [kind, lines] of kept(pkg, without)) fs.writeFileSync(path.join(out, name, `${kind}.pdf`), await pdf(lines));
    }
    console.log(`Wrote ${Object.keys(PACKAGES).length} packages to ${out}`);
  } else if (command === 'score' && args.length === 2) {
    const raw = fs.readFileSync(args[1], 'utf8');
    const json = args[1].endsWith('.json') && JSON.parse(raw);
    const result = score(args[0], json ? json.report || json : raw, without);
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.pass ? 0 : 1;
  } else {
    console.log('Usage: hoa-quality-set.js build [outdir] | score <package> <report.json|.txt>  [--without=study,minutes]');
    process.exitCode = 2;
  }
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { score, pdf };
