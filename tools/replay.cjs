'use strict';
const { cases } = require('../fixtures/scenarios.json');
const { report } = require('./workflow.cjs');

function main(args, engine, log = console.log) {
  const [id = 'all'] = args;
  const selected = id === 'all' ? cases : cases.filter(c => String(c.id) === id);
  if (args.length > 1 || !selected.length) {
    log(`Usage: node tools/replay.cjs [all|${cases.map(c => c.id).join('|')}]`);
    return 2;
  }
  const rows = selected.map(({ id, events }) => ({ id, events, actual: engine.run([...events]) }));
  const { passed, total, results } = report(selected, rows);
  for (const { id, scenario, actual, pass, failures } of results) {
    const details = pass ? actual.next_action : `mismatch: ${failures.join(', ')}`;
    log(`${pass ? 'PASS' : 'FAIL'} ${id} ${scenario} | ${actual.state} | tasks: ${actual.saved_tasks} | save attempts: ${actual.save_attempts} | mock attempts: ${actual.mock_message_attempts} | ${details}`);
  }
  log(`${passed}/${total} synthetic cases passed`);
  return passed === total ? 0 : 1;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2), require('../src/engine.js'));
module.exports = { main };
