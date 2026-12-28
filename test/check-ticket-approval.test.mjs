import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// OPS-2083. The action's own script, taken out of the YAML and run with stand-ins
// for the vortex CLI and gh: the emergency switch, and the files it gives out.

const action = readFileSync(new URL('../actions/check-ticket-approval/action.yml', import.meta.url), 'utf8');

/** The `run: |` script of the step with this id. */
function stepScript(id) {
  const lines = action.split('\n');
  const at = lines.findIndex((l) => l.trim() === `id: ${id}`);
  const run = lines.findIndex((l, i) => i > at && l.trim() === 'run: |');
  const indent = lines[run].indexOf('run:') + 2;
  const body = [];
  for (const l of lines.slice(run + 1)) {
    if (l.trim() !== '' && l.search(/\S/) < indent) break;
    body.push(l.slice(indent));
  }
  return body.join('\n');
}

const REASON = 'EMERGENCY: the api is down';

/** Run the check. `title` is the run's, `admin` whether the CLI passes the person, `json` what is-approved prints. */
function check({ env = {}, title = REASON, admin = true, ghFails = false, json = '{}' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'emergency-'));
  const at = (f) => join(dir, f);
  writeFileSync(at('title'), title);
  writeFileSync(at('json'), json);
  writeFileSync(at('calls'), '');
  writeFileSync(at('out'), '');
  writeFileSync(at('summary'), '');
  writeFileSync(at('vortex'), `#!/usr/bin/env bash
echo "vortex $*" >> "${dir}/calls"
case "$*" in
  *is-emergency-administrator*) exit ${admin ? 0 : 1} ;;
  *"-o json") cat "${dir}/json" ;;
esac
`);
  writeFileSync(at('gh'), `#!/usr/bin/env bash
echo "gh $*" >> "${dir}/calls"
${ghFails ? 'exit 1' : `cat "${dir}/title"`}
`);
  chmodSync(at('vortex'), 0o755);
  chmodSync(at('gh'), 0o755);
  const r = spawnSync('bash', ['-c', stepScript('approved')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      GITHUB_OUTPUT: at('out'), GITHUB_STEP_SUMMARY: at('summary'),
      GITHUB_REPOSITORY: 'org/app', GITHUB_RUN_ID: '42',
      TICKET: '', STARTED_BY: 'octocat', DATA: '/p', DEV_DATA: '', ENVIRONMENT: 'prod', REPO: '', PACKAGE: '', SHA: '',
      EMERGENCY_REASON: '', ...env,
    },
  });
  return {
    code: r.status,
    log: r.stdout,
    calls: readFileSync(at('calls'), 'utf8').trim().split('\n'),
    out: readFileSync(at('out'), 'utf8').trim(),
    summary: readFileSync(at('summary'), 'utf8'),
  };
}

test('an administrator ships in an emergency, with no ticket looked at', () => {
  const r = check({ env: { EMERGENCY_REASON: REASON, TICKET: 'ops-1' } });
  assert.equal(r.code, 0);
  assert.deepEqual(r.calls, [
    'gh api repos/org/app/actions/runs/42 --jq .display_title',
    'vortex tkt is-emergency-administrator --data /p --started-by octocat',
  ]);
  assert.equal(r.out, '', 'nothing was approved, so nothing is given out');
  assert.match(r.summary, /\*\*Started by:\*\* octocat/);
  assert.match(r.summary, /> EMERGENCY: the api is down/);
  assert.match(r.summary, /ticket.*second person's review within two business days/);
});

test('anyone else is refused, and the summary claims nothing', () => {
  const r = check({ env: { EMERGENCY_REASON: REASON }, admin: false });
  assert.notEqual(r.code, 0);
  assert.equal(r.summary, '');
});

test('the switch is refused unless the title starts with EMERGENCY:', () => {
  for (const title of ['Promote', 'the api is down', 'emergency: x', 'fix EMERGENCY: x', '']) {
    const r = check({ env: { EMERGENCY_REASON: 'the api is down' }, title });
    assert.equal(r.code, 1, title);
    assert.match(r.log, /::error::.*type EMERGENCY: at the start of the emergency reason/);
    assert.ok(!r.calls.some((c) => c.startsWith('vortex')), title);
  }
});

test('a title that cannot be read is a refusal', () => {
  const r = check({ env: { EMERGENCY_REASON: REASON }, ghFails: true });
  assert.equal(r.code, 1);
  assert.match(r.log, /::error::Could not read/);
});

test('EMERGENCY: alone is not a reason', () => {
  for (const reason of ['EMERGENCY:', 'EMERGENCY:   ']) {
    const r = check({ env: { EMERGENCY_REASON: reason }, title: reason });
    assert.equal(r.code, 1);
    assert.match(r.log, /does not say why/);
  }
});

test('an empty or blank reason is the normal check, whatever the title', () => {
  for (const reason of ['', '  \n']) {
    const r = check({
      env: { EMERGENCY_REASON: reason, TICKET: 'ops-1' },
      json: '{"deploys":{"kind":"repo","ref":"abc"},"files":null}',
    });
    assert.equal(r.code, 0);
    assert.equal(r.calls[0], 'vortex tkt is-approved --data /p ops-1 --started-by octocat');
    assert.equal(r.out, 'sha=abc\nversion=\nfiles=');
  }
});

test("a reason is text, never run", () => {
  const r = check({ env: { EMERGENCY_REASON: 'EMERGENCY: $(touch pwned) `id` "x"' } });
  assert.equal(r.code, 0);
  assert.match(r.summary, /> EMERGENCY: \$\(touch pwned\) `id` "x"/);
  assert.ok(!existsSync('pwned'));
});

test('an artifact gives out the files that were approved', () => {
  const files = [{ file: 'a b.dmg', sha256: '1'.repeat(64) }, { file: 'latest.json', sha256: '2'.repeat(64) }];
  const r = check({
    env: { TICKET: 'ops-1' },
    json: JSON.stringify({ deploys: { kind: 'artifact', ref: '1.2' }, files }, null, 2),
  });
  assert.equal(r.code, 0);
  assert.equal(r.out, `sha=\nversion=\nfiles=${JSON.stringify(files)}`);
});

const PACKAGE_TICKET = JSON.stringify({ deploys: { kind: 'package', name: '@x/y', version: '0.2.0', ref: 'abc' }, files: null });

test('a package gives out its approved version and commit', () => {
  const r = check({ env: { TICKET: 'ops-1', PACKAGE: '@x/y' }, json: PACKAGE_TICKET });
  assert.equal(r.code, 0);
  assert.equal(r.calls[0], 'vortex tkt is-approved --data /p ops-1 --package @x/y --started-by octocat');
  assert.equal(r.out, 'sha=abc\nversion=0.2.0\nfiles=');
});

test("a workflow that asked for no package is refused a package's ticket", () => {
  const r = check({ env: { TICKET: 'ops-1' }, json: PACKAGE_TICKET });
  assert.equal(r.code, 1);
  assert.match(r.log, /::error::This ticket approves publishing a package/);
  assert.equal(r.out, '', 'nothing is given out');
});

test('an emergency does not need the development data', () => {
  assert.match(stepScript('data'), /EMERGENCY_REASON.*then ENVIRONMENT=prod; fi/);
});
