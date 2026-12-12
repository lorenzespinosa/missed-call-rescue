'use strict';
// Optional: node tools/verify-n8n.cjs. Requires an already running local Docker
// socket and cached image. Only the generated synthetic workflow goes to stdin.
const { isDeepStrictEqual } = require('node:util');
const { spawnSync } = require('node:child_process');
const { buildWorkflow } = require('./workflow.cjs');
const { cases } = require('../fixtures/scenarios.json');

function verify(workflow, source, run = spawnSync) {
  if (!isDeepStrictEqual(workflow, buildWorkflow(source, cases))) {
    throw new Error('Export does not match local sources. Regenerate with node tools/workflow.cjs');
  }
  const result = run('docker', [
    '--host', 'unix:///var/run/docker.sock', 'run', '--rm', '-i', '--network', 'none', '--pull', 'never',
    '-e', 'N8N_DIAGNOSTICS_ENABLED=false', '-e', 'N8N_VERSION_NOTIFICATIONS_ENABLED=false',
    '-e', 'N8N_TEMPLATES_ENABLED=false', '-e', 'N8N_COMMUNITY_PACKAGES_ENABLED=false',
    '--entrypoint', '/bin/sh', 'n8nio/n8n:2.48.5', '-ec',
    `mkdir -p /home/node/.n8n
     { printf '['; cat; printf ']'; } > /home/node/.n8n/cases.json
     n8n import:workflow --input=/home/node/.n8n/cases.json
     exec n8n execute --id=MissedCallRescue --rawOutput`,
  ], { input: JSON.stringify(workflow), stdio: ['pipe', 'inherit', 'inherit'] });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (require.main === module) {
  const source = require('node:fs').readFileSync(require.resolve('../src/engine.js'), 'utf8');
  process.exitCode = verify(require('../workflows/missed-call-rescue.json'), source);
}
module.exports = { verify };
