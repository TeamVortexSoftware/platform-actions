import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// Production runs shared code at a pinned commit, and always the newest CLI.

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

// A named version ages until the CLI refuses to run, and takes every workflow with it (OPS-2144).
test('nothing can name a vortex version', () => {
  const stubs = readdirSync(join(root, 'workflow-stubs')).filter((f) => f.endsWith('.yml')).map((f) => `workflow-stubs/${f}`);
  assert.ok(stubs.length > 0);
  for (const file of [...files, ...stubs]) assert.doesNotMatch(read(file), /cli[-_]version/i, file);
  assert.doesNotMatch(read('actions/setup-vortex-cli/action.yml'), /^ {2}version:|\$\{?VERSION/m);
});

test('setup-vortex-cli installs the newest', () => {
  const text = read('actions/setup-vortex-cli/action.yml');
  const script = text.slice(text.indexOf('      run: |\n') + 13).replace(/^ {8}/gm, '');
  /** A runner with or without vortex on PATH. */
  const setup = (has, token = 'npm-token') => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-'));
    const put = (name, body) => {
      writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`);
      chmodSync(join(dir, name), 0o755);
    };
    if (has) put('vortex', 'echo 1.0.0');
    put('npm', `echo "$*" >> "${dir}/npm.log"
printf '#!/bin/bash\\necho 9.9.9\\n' > "${dir}/vortex"; chmod +x "${dir}/vortex"`);
    const r = spawnSync('/bin/bash', ['-c', script], {
      encoding: 'utf8',
      env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, NPM_TOKEN: token, PACKAGE: 'pkg' },
    });
    const log = join(dir, 'npm.log');
    return [r.status, existsSync(log) ? readFileSync(log, 'utf8').trim().split(' ').at(-1) : null];
  };
  assert.deepEqual(setup(false), [0, 'pkg@latest']);
  assert.deepEqual(setup(true), [0, null], 'already there');
  assert.deepEqual(setup(false, ''), [1, null], 'no token to install with');
});
