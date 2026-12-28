import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// OPS-761. The workflow's own script, taken out of the YAML and run with a
// stand-in for the vortex CLI: what the form's fields become.

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const workflow = read('.github/workflows/prepare-production-release.yml');
const stub = read('workflow-stubs/prepare-production-release.yml');

const script = (() => {
  const lines = workflow.split('\n');
  const at = lines.findIndex((l) => l.trim() === 'id: prepare');
  const run = lines.findIndex((l, i) => i > at && l.trim() === 'run: |');
  return lines.slice(run + 1).map((l) => l.slice(10)).join('\n');
})();

function prepare(env, { fails = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'prepare-'));
  writeFileSync(join(dir, 'args'), '');
  writeFileSync(
    join(dir, 'vortex'),
    `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${dir}/args"\necho named\n${fails ? 'exit 1' : ''}\n`,
  );
  chmodSync(join(dir, 'vortex'), 0o755);
  const r = spawnSync('bash', ['-c', script], {
    encoding: 'utf8',
    env: {
      ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_STEP_SUMMARY: join(dir, 'summary'),
      TICKET: 'ops-1', RELEASE: 'Repo', COMMIT: '', REPO: 'app', DATA: '/p', PACKAGE_BRANCHES: '',
      RELEASES: 'Repo: app\nMac observer: observer-mac\n', SOURCE_BRANCH: 'develop', TARGET_BRANCH: 'main', ...env,
    },
  });
  return { code: r.status, log: r.stdout, args: readFileSync(join(dir, 'args'), 'utf8').trim().split('\n').join(' ') };
}

const START = 'tkt prepare-release ops-1 --repo app';

test('the repo, without staging and with it', () => {
  assert.equal(prepare({}).args, `${START} --release app --data /p --branch develop`);
  assert.equal(
    prepare({ COMMIT: ' abc1234 ', SOURCE_BRANCH: 'main' }).args,
    `${START} --release app --data /p --commit abc1234 --branch main --staging`,
  );
  assert.equal(prepare({ RELEASE: '', RELEASES: '' }).args, `${START} --release app --data /p --branch develop`);
});

test('a label becomes its name, and a package goes by its own', () => {
  assert.match(prepare({ RELEASE: 'Mac observer' }).args, /--release observer-mac /);
  assert.match(
    prepare({ RELEASE: '@x/y', PACKAGE_BRANCHES: 'develop main' }).args,
    /--release @x\/y .*--branch develop main$/,
  );
  assert.match(prepare({ PACKAGE_BRANCHES: 'develop main' }).args, /--branch develop$/, 'the repo keeps its own branch');
});

test('no ticket, or a refusal by the CLI, fails the run', () => {
  assert.equal(prepare({ TICKET: ' ' }).code, 1);
  assert.notEqual(prepare({}, { fails: true }).code, 0);
});

test('the stub passes every setting, runs only in development, and never the read-only key', () => {
  const keys = (text, header, indent) => {
    const block = text.slice(text.indexOf(header) + header.length);
    const out = [];
    for (const l of block.split('\n').slice(1)) {
      if (l.trim() === '' || l.trim().startsWith('#')) continue;
      if (l.search(/\S/) < indent) break;
      if (l.search(/\S/) === indent) out.push(l.trim().split(':')[0]);
    }
    return out.sort();
  };
  assert.deepEqual(keys(stub, '        with:', 12), keys(workflow, '    inputs:', 6));
  assert.deepEqual(keys(stub, '        secrets:', 12), keys(workflow, '    secrets:', 6));
  assert.match(stub, /^\s+if: \$\{\{ vars\.VTX_INFRA_ENV != 'production' \}\}$/m);
  assert.doesNotMatch(stub, /LINEAR_APPROVAL_CHECK_API_KEY/);
});
