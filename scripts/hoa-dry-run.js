// Runs the free check or the full report on one invented package with the real
// prompts, tools and arithmetic, and no database, storage or email.
//
//   node scripts/hoa-dry-run.js check  failed-inspection > check.json
//   node scripts/hoa-dry-run.js report failed-inspection > report.json
//   node scripts/hoa-quality-set.js score failed-inspection report.json
//
// It spends real money. It stops between calls once `limitUsd` (default 8) is
// reached, so one call can carry it past that. With CLAUDE_VIA=gateway it needs
// a Vercel deployment's identity: require() this file from a preview function.
'use strict';

const { PACKAGES } = require('./hoa-quality/packages');
const { pdf } = require('./hoa-quality-set');
const {
  runToCompletion, harvestCitations, anthropicClient, analyseOneDocument, runSynthesis, buildContextLines,
} = require('../api/_lib/hoa-engine');
const { documentSource } = require('../api/_lib/claude');
const scorecard = require('../api/hoa-scorecard').__internal;

async function files(name, only) {
  const documents = Object.entries(PACKAGES[name].documents).filter(([key]) => !only || only.includes(key));
  return Promise.all(documents.map(async ([key, lines]) => ({ title: `${key}.pdf`, buffer: await pdf(lines) })));
}

async function report(name, { limitUsd = 8, log = console.error } = {}) {
  const docs = await files(name);
  const admin = { storage: { from: () => ({ download: async (path) => ({ data: new Blob([docs.find((d) => d.title === path).buffer]) }) }) } };
  const client = anthropicClient();
  const context = buildContextLines({ form_data: {} }, docs.map((d) => d.title));
  const parts = [];
  let usd = 0;
  const spend = (usage) => {
    usd += usage.usd;
    log(`${usage.input} in, ${usage.output} out, $${usd.toFixed(2)} so far`);
  };
  for (const [index, { title }] of docs.entries()) {
    if (usd >= limitUsd) throw new Error(`Stopped at $${usd.toFixed(2)}, before reading ${title}`);
    const part = await analyseOneDocument(client, admin, { path: title, title, context, index, total: docs.length });
    parts.push(part);
    spend(part.usage);
  }
  if (usd >= limitUsd) throw new Error(`Stopped at $${usd.toFixed(2)}, before writing the report`);
  const result = await runSynthesis(client, { parts, context });
  spend(result.usage);
  return { ...result, usd };
}

// The free check reads the reserve study and the budget only.
async function check(name) {
  const client = anthropicClient();
  const docs = await files(name, ['study', 'budget']);
  const blocks = await Promise.all(docs.map(async ({ title, buffer }) => {
    const { source } = await documentSource(client, {
      buffer, mediaType: 'application/pdf', toUpload: async () => new File([buffer], title, { type: 'application/pdf' }),
    });
    return { type: 'document', source, title, citations: { enabled: true } };
  }));
  const { toolInput, response, usage } = await runToCompletion(client, scorecard.checkRequest(blocks, docs.map((d) => d.title)));
  return { scorecard: scorecard.scorecardFigures(toolInput), evidence: harvestCitations(response.content), usage, usd: usage.usd };
}

module.exports = { report, check };

if (require.main === module) {
  const [kind, name] = process.argv.slice(2);
  if (!module.exports[kind] || !PACKAGES[name]) {
    console.error(`Usage: node scripts/hoa-dry-run.js check|report ${Object.keys(PACKAGES).join('|')}`);
    process.exit(1);
  }
  module.exports[kind](name).then((r) => console.log(JSON.stringify(r, null, 2)), (err) => { console.error(err.message); process.exit(1); });
}
