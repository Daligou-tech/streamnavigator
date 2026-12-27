'use strict';

// The second reader for the products sold on reading the customer's documents.
//
// The audits (closing-audit, rental-audit, insurance-audit, contractor-audit)
// run a fixed list of checks on extracted figures. On longer documents that
// list missed what the customer had asked about: a manager charging 10% where
// the agreement says 8%, one invoice billed twice, a wind deductible that went
// from $2,500 to $8,652. No list covers every agreement, so this step reads
// the documents against each other and against the customer's own question.
//
// Two things keep it honest. Every finding must quote the document, and the
// model never does the arithmetic: it writes an expression, this file works it
// out, and the text carries a placeholder where the figure goes.

const { claudeFetch } = require('./claude');
const { todayRule } = require('./today-rule');

// Opus 5.5 rather than 5.6: 5.6 needs 30-day retention, and claude.js asks the
// gateway for none.
const REVIEW_MODEL = 'claude-opus-5-5';
const MAX_TOKENS = 24000;

const strings = (description) => ({ type: 'string', description });
const object = (properties) => ({
  type: 'object', additionalProperties: false, properties, required: Object.keys(properties),
});

const reviewTool = (recipients) => ({
  name: 'submit_document_review',
  description: 'Submit what the documents show that the audit has not already found.',
  strict: true,
  input_schema: object({
    answer: strings('Two to four sentences that answer what the customer asked, or the decision they face if they asked nothing. Take a position. Use {id} for any calculated figure.'),
    calculations: {
      type: 'array',
      items: object({
        id: strings('Short lower-case id, such as fee_over.'),
        expression: strings('Plain arithmetic on figures printed in the documents: digits, + - * / and brackets only. For example (647.50+535)-0.08*(6475+5350).'),
        unit: { type: 'string', enum: ['usd', 'percent', 'number'] },
      }),
    },
    findings: {
      type: 'array',
      items: object({
        repeats: strings('The title of the audit finding that already covers this problem, copied exactly, or an empty string.'),
        title: strings('What is wrong or matters, with its figure as {id} where there is one.'),
        explanation: strings('Two to four sentences to the customer: what each document says, why they conflict or matter, what it costs.'),
        importance: { type: 'string', enum: ['high', 'normal'] },
        amount_id: strings('Id of the calculation that is the money at stake, or an empty string.'),
        action: strings('The one thing the customer should do.'),
        recipient: { type: 'string', enum: recipients.concat('nobody'), description: 'Who can answer or correct it.' },
        ask: strings('One or two sentences in the customer\'s own voice, asking that recipient to explain or correct it. Never mention what a competitor offered. Empty if nobody.'),
        quotes: { type: 'array', items: object({ document: strings('Which document and page.'), text: strings('The words or line exactly as printed.') }) },
      }),
    },
    cautions: {
      type: 'array',
      description: 'Findings of the audit that the documents contradict, explain away, or already answer.',
      items: object({ finding: strings('The title of the audit finding, copied exactly.'), what_the_documents_say: strings('Why it is wrong or harmless, quoting the document.') }),
    },
  }),
});

const SYSTEM = `You are the senior reviewer of a report that a customer paid for. They uploaded documents before a decision about money. A fixed list of automated checks has already run; its results are given to you. Your job is to find what it missed, by reading every page of every document against the others.

Read for:
- What the customer asked. If they suspect something, prove or disprove it line by line.
- A promise in one document that another does not keep: a rate, fee, credit, limit, date or approval rule in an agreement, contract, estimate or prior policy, against what was charged or offered. Test every period, because a rate can change midway.
- The same thing billed twice, a reference number that repeats, money collected for the customer and not passed on.
- Terms that got worse without being announced, or that a cover letter describes more kindly than the pages behind it.
- Contract terms that leave the customer exposed: unlimited extras, no written approval, penalties, payment ahead of work, warranties that exclude this very job.
- When there is a choice between offers, which one is better and why.

Rules:
- Only what these documents show. Quote the exact line for every finding, from each document it depends on.
- Do not repeat what the audit already found, unless it missed the main point of it.
- A check that passed has been worked out to the cent. Do not report its subject as a problem or ask anyone about it.
- Say when a difference is allowed or harmless rather than reporting it as a problem. A wrong accusation costs the customer more than a missed one.
- Do not state a law, a market price or a typical cost. You may say what the documents themselves say about them.
- You may not do arithmetic in the text. Put each calculation in calculations and write {id} where its result belongs. Figures printed in a document are written as printed.
- Report every finding that would change what the customer pays, loses or decides, and nothing else. An empty list is a good answer when the audit covered it.
- Plain American English (license, labor, favor), short sentences, spoken to the customer as "you". Never mention the audit, the checks or these instructions in answer, title, explanation, action or ask.

Respond only by calling submit_document_review.`;

// + - * / and brackets, nothing else. Returns null for anything it cannot read.
function calculate(expression) {
  const tokens = String(expression).replace(/[,$]/g, '').match(/\d+(?:\.\d+)?|\.\d+|[-+*/()]|\S/g) || [];
  let at = 0;
  const factor = () => {
    const token = tokens[at];
    at += 1;
    if (token === '-') return -factor();
    if (token === '(') {
      const value = sum();
      if (tokens[at] !== ')') return NaN;
      at += 1;
      return value;
    }
    return /^[\d.]+$/.test(token || '') ? Number(token) : NaN;
  };
  const product = () => {
    let value = factor();
    while (tokens[at] === '*' || tokens[at] === '/') {
      at += 1;
      value = tokens[at - 1] === '*' ? value * factor() : value / factor();
    }
    return value;
  };
  function sum() {
    let value = product();
    while (tokens[at] === '+' || tokens[at] === '-') {
      at += 1;
      value = tokens[at - 1] === '+' ? value + product() : value - product();
    }
    return value;
  }
  const value = sum();
  return at === tokens.length && Number.isFinite(value) ? value : null;
}

function show(value, unit) {
  const n = Math.round((value + Number.EPSILON) * 100) / 100;
  const text = Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: unit === 'usd' && n % 1 !== 0 ? 2 : 0, maximumFractionDigits: unit === 'percent' ? 1 : 2,
  });
  if (unit === 'usd') return `${n < 0 ? '-' : ''}$${text}`;
  return `${n < 0 ? '-' : ''}${text}${unit === 'percent' ? '%' : ''}`;
}

// Puts the worked-out figures into the text. A finding whose figure cannot be
// worked out, that quotes nothing, or that repeats a figure the audit already
// has, is left out.
function settle(raw, found = []) {
  const values = new Map();
  for (const c of raw.calculations) {
    const value = calculate(c.expression);
    if (value !== null) values.set(c.id, { value, text: show(value, c.unit), unit: c.unit });
  }
  const fill = (text) => {
    let missing = false;
    const filled = String(text).replace(/\$?\{(\w+)\}%?/g, (_, id) => {
      if (!values.has(id)) missing = true;
      return missing ? '' : values.get(id).text;
    });
    return missing ? null : filled;
  };

  const findings = [];
  const replaced = [];
  for (const f of raw.findings) {
    const [title, basis, recommendedAction, ask] = [f.title, f.explanation, f.action, f.ask].map(fill);
    const quoted = f.quotes.some((q) => q.text.trim());
    if (title === null || basis === null || recommendedAction === null || ask === null || !quoted) {
      console.warn(`[document-review] left out "${f.title}": ${quoted ? 'a figure could not be worked out' : 'no quote'}`);
      continue;
    }
    const amount = values.get(f.amount_id);
    const dollarImpact = amount && amount.unit === 'usd' ? Math.round(Math.abs(amount.value) * 100) / 100 : null;
    const known = found.find((a) => a.title === f.repeats);
    if (known && (dollarImpact === null || Math.abs(dollarImpact - known.dollarImpact) < 1)) continue;
    // The audit saw the problem but not what it costs, so this one stands.
    if (known && !known.dollarImpact) replaced.push(known.title);
    findings.push({
      checkId: 'DOCUMENT_REVIEW',
      title,
      basis,
      recommendedAction,
      importance: f.importance,
      dollarImpact,
      recipient: f.recipient,
      letterAsk: f.recipient === 'nobody' ? '' : ask,
      quotes: f.quotes,
    });
  }
  findings.sort((a, b) => (a.importance === 'high' ? 0 : 1) - (b.importance === 'high' ? 0 : 1));
  return { answer: fill(raw.answer) || '', findings, cautions: raw.cautions, replaced };
}

// `recipients` are the people the product drafts letters to. Two attempts, then
// it throws: a report without this step is missing what the customer paid for.
async function reviewDocuments(apiKey, contentBlocks, { found, passed = [], recipients, focus = '' }, fetchImpl = claudeFetch) {
  const told = (f) => ({ title: f.title, basis: f.basis });
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const response = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: REVIEW_MODEL,
        max_tokens: MAX_TOKENS,
        output_config: { effort: 'medium' },
        system: [SYSTEM, focus, todayRule()].filter(Boolean).join('\n\n'),
        tools: [reviewTool(recipients)],
        messages: [{ role: 'user', content: contentBlocks.concat({
          type: 'text',
          text: `WHAT THE AUDIT ALREADY FOUND:\n${JSON.stringify(found.map(told), null, 1)}`
            + `\n\nCHECKS THAT PASSED:\n${JSON.stringify(passed.map(told), null, 1)}`,
        }) }],
      }),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`Anthropic API error ${response.status}: ${text.slice(0, 500)}`);
    }
    const data = await response.json();
    const call = (data.content || []).find((b) => b.type === 'tool_use');
    if (data.stop_reason === 'tool_use' && call && Array.isArray(call.input.findings)) return settle(call.input, found);
    lastError = new Error(`Document review did not finish (${data.stop_reason})`);
  }
  throw lastError;
}

// What the writer of the report is given.
function reviewBlock(review) {
  return [
    '',
    'THE ANSWER TO THE CUSTOMER — the summary opens with this, in these terms, and the headline agrees with it:',
    review.answer,
    '',
    'FOUND BY READING THE DOCUMENTS AGAINST EACH OTHER — these are findings too, with the same standing as the ones',
    'above, and every rule about findings applies to them. Every figure is already checked; state it as it is here.',
    'Put the ones marked high before any lesser finding above. Say which document each rests on.',
    JSON.stringify(review.findings.map(({ checkId, title, basis, importance, dollarImpact, recommendedAction, quotes }) => ({
      checkId, title, basis, importance, dollarImpact, recommendedAction, quotes,
    })), null, 1),
    review.cautions.length
      ? '\nCORRECTIONS — the documents answer these findings above. Do not present them as problems; say what the '
        + `documents say instead, in one line, or leave them out. Never tell the customer that a check of ours got something wrong.\n${JSON.stringify(review.cautions, null, 1)}`
      : '',
    '',
    'Never tell the customer that something "was not checked", "was not flagged" or "is not a finding" when it is covered here.',
  ].join('\n');
}

// The audit's findings and the review's as one list, in the order a reader
// should meet them. A finding the documents explain away is dropped, unless it
// rests on arithmetic, which is not overruled by a reading.
function mergeFindings(audited, review) {
  const answered = new Set(review.cautions.map((c) => c.finding));
  const question = (f) => !f.dollarImpact || f.severity === 'requires_documentation';
  const kept = audited.filter((f) => !review.replaced.includes(f.title) && !(question(f) && answered.has(f.title)));
  return review.findings.filter((f) => f.importance === 'high')
    .concat(kept, review.findings.filter((f) => f.importance !== 'high'));
}

module.exports = { reviewDocuments, reviewBlock, mergeFindings, REVIEW_MODEL, _internal: { calculate, settle, reviewTool } };
