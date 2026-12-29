import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// Production runs shared code at a pinned commit, and the CLI at a pinned version.

const root = new URL('..', import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), 'utf8');
const files = [
  ...readdirSync(join(root, 'actions')).map((a) => `actions/${a}/action.yml`),
  // vtx-*.yml are installed stubs: this repo calling itself as any other would.
  ...readdirSync(join(root, '.github/workflows')).filter((f) => !f.startsWith('vtx-')).map((f) => `.github/workflows/${f}`),
];

test('a sibling is named at the running commit, so a caller\'s pin covers it', () => {
  let siblings = 0;
  for (const file of files) {
    for (const [, ref] of read(file).matchAll(/^\s*(?:- )?uses: (\S+)/gm)) {
      assert.doesNotMatch(ref, /^TeamVortexSoftware\/platform-actions\//i, `${file}: write $/… instead`);
      if (!ref.startsWith('$/')) continue;
      siblings++;
      assert.doesNotMatch(ref, /@/, `${file}: ${ref}`);
      assert.ok(existsSync(join(root, ref.slice(2), 'action.yml')), `${file}: ${ref}`);
    }
  }
  assert.ok(siblings > 0);
});

test('what production runs passes the CLI version all the way down', () => {
  for (const file of files) {
    const text = read(file);
    if (['job-build-images', 'repo-release'].some((dev) => file.includes(dev))) continue;
    for (const step of text.split(/^(?= *- (?:name|uses): )/m)) {
      const uses = /^\s*(?:- )?uses: (\S+)/m.exec(step)?.[1] ?? '';
      const takes =
        uses.endsWith('/setup-vortex-terraform') ? 'vortex_cli_version'
        : uses === '$/actions/setup-vortex-cli' ? 'version'
        : uses.startsWith('$/') && /^ {2}cli-version:/m.test(read(`${uses.slice(2)}/action.yml`)) ? 'cli-version'
        : null;
      if (takes) assert.match(step, new RegExp(`^ +${takes}: \\$\\{\\{ inputs\\.cli-version \\}\\}$`, 'm'), `${file}: ${uses}`);
    }
  }
  for (const stub of ['promote-repo', 'promote-artifact', 'repo-verify', 'root-module-plan', 'root-module-apply', 'job-drift-detection']) {
    assert.match(read(`workflow-stubs/${stub}.yml`), /^ +cli-version: ""$/m, stub);
  }
});

test('setup-vortex-cli installs the version asked for, or the newest', () => {
  const text = read('actions/setup-vortex-cli/action.yml');
  const script = text.slice(text.indexOf('      run: |\n') + 13).replace(/^ {8}/gm, '');
  /** A runner with `has` on PATH (null for none), where npm installs what it is asked for; `newest` is 9.9.9. */
  const setup = (has, version, { stuck = false } = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-'));
    const put = (name, body) => {
      writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`);
      chmodSync(join(dir, name), 0o755);
    };
    if (has) put('vortex', `echo ${has}`);
    put('npm', `echo "$*" >> "${dir}/npm.log"
v="\${@: -1}"; v="\${v##*@}"; [ "$v" != latest ] || v=9.9.9
${stuck ? '' : `printf '#!/bin/bash\\necho %s\\n' "$v" > "${dir}/vortex"; chmod +x "${dir}/vortex"`}`);
    const jobEnv = join(dir, 'env');
    writeFileSync(jobEnv, '');
    const r = spawnSync('/bin/bash', ['-c', script], {
      encoding: 'utf8',
      env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, GITHUB_ENV: jobEnv, NPM_TOKEN: 'x', PACKAGE: 'pkg', VERSION: version },
    });
    const log = join(dir, 'npm.log');
    return { code: r.status, installed: existsSync(log) ? readFileSync(log, 'utf8').trim().split(' ').at(-1) : null, log: r.stdout + r.stderr, jobEnv: readFileSync(jobEnv, 'utf8') };
  };
  assert.deepEqual([setup(null, '').code, setup(null, '').installed], [0, 'pkg@latest']);
  assert.equal(setup('1.0.0', '').installed, null, 'any version will do');
  assert.deepEqual([setup(null, '1.2.3').code, setup(null, '1.2.3').installed], [0, 'pkg@1.2.3']);
  assert.equal(setup('1.2.3', '1.2.3').installed, null, 'already the one');
  assert.deepEqual([setup('1.0.0', '1.2.3').code, setup('1.0.0', '1.2.3').installed], [0, 'pkg@1.2.3']);
  assert.match(setup('1.0.0', '1.2.3', { stuck: true }).log, /is 1\.0\.0, not 1\.2\.3/);
  for (const loose of ['latest', '^1.2.3', '1.2', '1.2.3 || true']) {
    const r = setup(null, loose);
    assert.deepEqual([r.code, r.installed], [1, null], loose);
  }

  // A named version must keep running after newer ones come out; the newest is still checked.
  for (const has of [null, '1.0.0', '1.2.3']) assert.equal(setup(has, '1.2.3').jobEnv, 'VORTEX_NO_CHECK=1\n');
  for (const has of [null, '1.0.0']) assert.equal(setup(has, '').jobEnv, '');
});
