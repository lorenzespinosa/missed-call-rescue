'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cases } = require('../fixtures/scenarios.json');

// Unit stub only: one hard-coded result, never written to the workflow artifact.
const sent = {
  state: 'sent', saved_tasks: 1, mock_message_attempts: 1, save_attempts: 1,
  receipt: 'mock-1', draft: 'Test', revision: 1, approved_revision: 1,
  next_action: 'Inspect mock receipt', timeline: [],
};

test('report compares actual outcomes strictly, not the engine’s own verdict', () => {
  const { report } = require('../tools/workflow.cjs');
  const run = actual => report([cases[0]], [{ id: 1, events: cases[0].events, actual }]);
  const good = run(sent);
  assert.equal(good.passed, 1);
  assert.equal(good.results[0].pass, true);
  assert.equal(good.results[0].operator_view, cases[0].expect.operator_view);
  for (const [field, value] of Object.entries({ state: 'held', saved_tasks: '1', mock_message_attempts: 2, receipt: null, save_attempts: 0, next_action: '' })) {
    const bad = run({ ...sent, [field]: value, pass: true });
    assert.equal(bad.passed, 0, field);
    assert.equal(bad.results[0].pass, false, field);
    assert.ok(bad.results[0].failures.includes(field), field);
  }
});

function row({ id, events }, actual = sent) { return { id, events, actual }; }

test('missing, duplicate, extra or substituted results cannot pass', () => {
  const { report } = require('../tools/workflow.cjs');
  const pair = cases.slice(0, 2);
  const a = row(pair[0]), b = row(pair[1]);
  assert.equal(report(pair, [a, b]).passed, 2);
  for (const rows of [[a], [a, a], [a, b, b], [a, { ...b, events: a.events }]]) {
    assert.throws(() => report(pair, rows), /case/i);
  }
  assert.throws(() => report([], []), /case/i);
  assert.throws(() => report([pair[0], pair[0]], [a, a]), /case/i);
});

test('retry saves twice; a lost receipt is not a send confirmation; edits need fresh approval', () => {
  const { report } = require('../tools/workflow.cjs');
  const check = (id, actual) => {
    const fixture = cases.find(item => item.id === id);
    return report([fixture], [row(fixture, actual)]).results[0].failures;
  };
  assert.deepEqual(check(10, sent), ['save_attempts']);
  assert.deepEqual(check(10, { ...sent, save_attempts: 2 }), []);
  const unknown = { ...sent, state: 'delivery_unknown' };
  assert.deepEqual(check(11, unknown), ['receipt']);
  assert.deepEqual(check(11, { ...unknown, receipt: null }), []);
  const edit = { ...sent, state: 'awaiting_review', receipt: null, mock_message_attempts: 0, revision: 2 };
  assert.deepEqual(check(9, edit), ['approved_revision']);
  assert.deepEqual(check(9, { ...edit, approved_revision: null }), []);
});

test('replay returns shell status for one case, every case, and invalid arguments', () => {
  const { main } = require('../tools/replay.cjs');
  const seen = [], lines = [];
  const stub = { run(events) { seen.push(events); return sent; } };
  const run = (...args) => main(args, stub, line => lines.push(line));
  assert.equal(run('2'), 0);
  assert.deepEqual(seen, [cases[1].events]);
  assert.match(lines.join('\n'), /PASS.*Duplicate event/);
  seen.length = lines.length = 0;
  assert.equal(run(), 1);
  assert.deepEqual(seen, cases.map(c => c.events));
  assert.match(lines.join('\n'), /FAIL.*No approval.*state/);
  for (const args of [['0'], ['1', '2'], ['1+1'], ['999']]) assert.equal(run(...args), 2);
  assert.equal(seen.length, cases.length);
});

// Execute only repository-generated Code nodes, never CLI or visitor input.
function execute(node, items) {
  const vm = require('node:vm');
  const result = vm.runInNewContext(`(function () {\n${node.parameters.jsCode}\n})()`,
    { $input: { all: () => items } }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
  return JSON.parse(JSON.stringify(result));
}

const unitSource = `// Unit stub only. Not for export.
const Rescue = { run(events) { return { ...${JSON.stringify(sent)}, received: events }; } };
module.exports = Rescue;`;

test('inactive deterministic manual workflow embeds source, feeds only events and reports independent results', () => {
  const { buildWorkflow } = require('../tools/workflow.cjs');
  const fixture = { ...cases[0], scenario: '"; throw Error(); // \\ \n \${0}' };
  const flow = buildWorkflow(unitSource, [fixture]);
  assert.deepEqual(flow, buildWorkflow(unitSource, [fixture]));
  assert.equal(flow.active, false);
  assert.deepEqual(flow.nodes.map(n => n.type), ['manualTrigger', 'code', 'code', 'code'].map(t => `n8n-nodes-base.${t}`));
  assert.ok(flow.nodes.every(n => !n.credentials));
  for (const [i, node] of flow.nodes.slice(0, -1).entries()) {
    assert.deepEqual(flow.connections[node.name], { main: [[{ node: flow.nodes[i + 1].name, type: 'main', index: 0 }]] });
  }
  const [, input, processCases, check] = flow.nodes;
  assert.ok(processCases.parameters.jsCode.includes(unitSource));
  const items = execute(input, [{ json: { events: ['not_an_event'] } }]);
  assert.deepEqual(items, [{ json: { id: fixture.id, events: fixture.events } }]);
  const processed = execute(processCases, items);
  assert.deepEqual(processed[0].json.actual.received, fixture.events);
  const [out] = execute(check, processed);
  assert.equal(out.json.passed, 1);
  assert.equal(out.json.results[0].scenario, fixture.scenario);
  processed[0].json.actual.saved_tasks = 0;
  processed[0].json.expect = { saved_tasks: 0 };
  assert.throws(() => execute(check, processed), /1.*saved_tasks/);
});

test('offline verification uses only the matching export on stdin, never a host mount or image pull', () => {
  const { verify } = require('../tools/verify-n8n.cjs');
  const { buildWorkflow } = require('../tools/workflow.cjs');
  const flow = buildWorkflow(unitSource, cases);
  let invoked = false;
  function dryRun(binary, args, options) {
    invoked = true;
    assert.equal(binary, 'docker');
    assert.equal(args[args.indexOf('--network') + 1], 'none');
    assert.equal(args[args.indexOf('--pull') + 1], 'never');
    assert.ok(args.includes('n8nio/n8n:2.48.5'));
    assert.ok(!args.some(arg => /^(-v|--volume|--mount)/.test(arg)));
    assert.match(args.at(-1), /n8n execute --id=MissedCallRescue/);
    assert.deepEqual(JSON.parse(options.input), flow);
    return { status: 17 };
  }
  assert.throws(() => verify({ ...flow, active: true }, unitSource, dryRun), /regenerate/i);
  assert.equal(invoked, false);
  assert.equal(verify(flow, unitSource, dryRun), 17);
  assert.equal(invoked, true);
});

test('incomplete expectations or missing engine source cannot produce a green run', () => {
  const { report, buildWorkflow } = require('../tools/workflow.cjs');
  const incomplete = { ...cases[0], expect: { state: 'sent' } };
  assert.throws(() => report([incomplete], [row(incomplete)]), /expect/i);
  assert.throws(() => buildWorkflow('   ', cases), /engine/i);
  assert.throws(() => buildWorkflow(unitSource, []), /case/i);
});
