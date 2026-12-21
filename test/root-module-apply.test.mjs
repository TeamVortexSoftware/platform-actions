import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

// OPS-1992: production's own copy of this workflow named no internal role, so
// listing the management account in vortex.yml failed every production deploy.
// OPS-1990: a job defined outside the runner group's organization is never
// given a runner. These hold the two properties that prevent both.

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const stub = await read('workflow-stubs/root-module-apply.yml');
const action = await read('actions/root-module-apply/action.yml');

test('the stub defines the job itself and calls the shared action', () => {
  assert.match(stub, /^ {8}runs-on: \S+$/m);
  assert.doesNotMatch(stub, /uses: \S+\/\.github\/workflows\//);
  assert.match(stub, /uses: TeamVortexSoftware\/platform-actions\/actions\/root-module-apply@main/);
});

test('the sign-in names both roles', () => {
  assert.match(action, /^ {8}oidc-role: platform$/m);
  assert.match(action, /^ {8}internal-role: terraform$/m);
});

test('the stub passes every input the action requires', () => {
  const inputs = action.slice(action.indexOf('\ninputs:'), action.indexOf('\nruns:'));
  const required = [...inputs.matchAll(/^ {2}([\w-]+):\n {4}description: .*\n {4}required: true$/gm)].map((m) => m[1]);
  assert.ok(required.length >= 4);
  for (const name of required) assert.match(stub, new RegExp(`^ {18}${name}: `, 'm'));
});

test('an apply is never cancelled', () => {
  assert.match(stub, /cancel-in-progress: false/);
});
