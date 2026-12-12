'use strict';

// Self-contained: these checks run in both the final Code node and the CLI.
function validateCases(cases) {
  if (!cases.length || new Set(cases.map(c => c.id)).size !== cases.length) {
    throw new Error('Expected a nonempty set of unique cases');
  }
  for (const { id, events, expect } of cases) {
    if (!Number.isInteger(id) || !Array.isArray(events) || !events.length ||
        !events.every(e => typeof e === 'string') || typeof expect?.state !== 'string' ||
        !Number.isInteger(expect.saved_tasks) || !Number.isInteger(expect.mock_message_attempts)) {
      throw new Error(`Incomplete events or expectations for case ${id}`);
    }
  }
}

function report(cases, rows) {
  validateCases(cases);
  if (cases.length !== rows.length) throw new Error('Expected one result per case');
  const results = cases.map(({ id, scenario, events, expect }, index) => {
    if (rows[index]?.id !== id || JSON.stringify(rows[index].events) !== JSON.stringify(events)) {
      throw new Error(`Unexpected case or events at position ${index}; expected case ${id}`);
    }
    const { actual } = rows[index];
    const { operator_view, ...expected } = expect;
    expected.save_attempts = events.includes('fail_before_save') ? 2 : 1;
    if (events.includes('edit')) expected.approved_revision = null;
    const failures = Object.keys(expected).filter(key => actual[key] !== expected[key]);
    const receipt = actual.receipt;
    const hasReceipt = typeof receipt === 'string' ? !!receipt.trim() :
      receipt !== null && typeof receipt === 'object' && Object.keys(receipt).length > 0;
    if (expected.state === 'sent' ? !hasReceipt : receipt !== null) failures.push('receipt');
    if (typeof actual.next_action !== 'string' || !actual.next_action.trim()) failures.push('next_action');
    // operator_view is a human review prompt, not an engine-produced assertion.
    return { id, scenario, pass: !failures.length, failures, expected, actual, operator_view };
  });
  return { passed: results.filter(row => row.pass).length, total: results.length, results };
}

function buildWorkflow(engineSource, cases) {
  validateCases(cases);
  if (!engineSource.trim()) throw new Error('Missing engine source');
  const inputs = cases.map(({ id, events }) => ({ json: { id, events } }));
  const synthetic = `// Fixed fictional events only. Ignore trigger data.\nreturn ${JSON.stringify(inputs, null, 2)};`;
  const processCases = `// Embedded src/engine.js. No fixture expectations enter the engine.
const engine = ((module) => {
${engineSource}
return Rescue;
})({ exports: {} });

return $input.all().map(({ json: { id, events } }) => ({
  json: { id, events, actual: engine.run([...events]) }
}));`;
  const assertions = `${validateCases.toString()}

${report.toString()}

const cases = ${JSON.stringify(cases, null, 2)};
const summary = report(cases, $input.all().map(item => item.json));
const failed = summary.results.filter(r => !r.pass);
if (failed.length) {
  throw new Error(failed.map(r => 'Case ' + r.id + ': ' + r.failures.join(', ')).join('; '));
}
return [{ json: summary }];`;

  const code = (id, name, x, jsCode) => ({
    id, name, position: [x, 0], type: 'n8n-nodes-base.code', typeVersion: 2,
    parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode },
  });
  const nodes = [
    { id: 'start', name: 'Manual Trigger', position: [0, 0], type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, parameters: {} },
    code('cases', 'Synthetic cases', 260, synthetic),
    code('engine', 'Run rescue simulation', 520, processCases),
    code('report', 'Check and report', 780, assertions),
  ];
  const connections = {};
  nodes.slice(1).forEach(({ name }, i) => {
    connections[nodes[i].name] = { main: [[{ node: name, type: 'main', index: 0 }]] };
  });
  return {
    id: 'MissedCallRescue', name: 'Missed Call Rescue | Offline simulation', active: false,
    nodes, connections, settings: { executionOrder: 'v1' },
  };
}

if (require.main === module) {
  const fs = require('node:fs');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '../src/engine.js'), 'utf8');
  const flow = buildWorkflow(source, require('../fixtures/scenarios.json').cases);
  const file = path.join(__dirname, '../workflows/missed-call-rescue.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(flow, null, 2) + '\n');
  console.log('Generated workflows/missed-call-rescue.json (inactive)');
}

module.exports = { report, buildWorkflow };
