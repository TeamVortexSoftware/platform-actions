import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// OPS-2041. The workflow's own scripts, taken out of the YAML and run against
// real git repositories: a development one and a production one, reached through
// the same tokened URLs, which git rewrites to local paths.

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const workflow = read('.github/workflows/promote-repo.yml');

/** The `run: |` script of the step with this id, or of the step so named. */
function stepScript(text, id) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.trim() === `id: ${id}`);
  assert.notEqual(at, -1, `no step with id ${id}`);
  const run = lines.findIndex((l, i) => i > at && l.trim() === 'run: |');
  const indent = lines[run].indexOf('run:') + 2;
  const body = [];
  for (const l of lines.slice(run + 1)) {
    if (l.trim() !== '' && l.search(/\S/) < indent) break;
    body.push(l.slice(indent));
  }
  return body.join('\n');
}

/** The input names a `with:` map passes, or a workflow_call declares. */
const keysUnder = (text, header) => {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.trim() === header);
  const indent = lines[at].search(/\S/);
  const keys = new Set();
  let child = null;
  for (const l of lines.slice(at + 1)) {
    if (l.trim() === '' || l.trim().startsWith('#')) continue;
    const n = l.search(/\S/);
    if (n <= indent) break;
    child ??= n;
    if (n === child) keys.add(l.trim().split(':')[0]);
  }
  return keys;
};

function world() {
  const dir = mkdtempSync(join(tmpdir(), 'promote-'));
  const git = (cwd, ...args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com',
        GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
        GIT_CONFIG_GLOBAL: '/dev/null',
      },
    }).trim();
  for (const org of ['dev', 'prod']) {
    mkdirSync(join(dir, org));
    git(dir, 'init', '-q', '--bare', '-b', 'main', `${org}/app.git`);
  }
  const src = join(dir, 'src');
  git(dir, 'init', '-q', '-b', 'develop', 'src');
  git(src, 'remote', 'add', 'dev', join(dir, 'dev/app.git'));
  git(src, 'remote', 'add', 'prod', join(dir, 'prod/app.git'));
  const commit = (msg) => {
    git(src, 'commit', '-q', '--allow-empty', '-m', msg);
    return git(src, 'rev-parse', 'HEAD');
  };

  // base ── inner ─┐
  //   └── first ── merge ── tip        develop; both `main`s start at base
  const base = commit('base');
  git(src, 'push', '-q', 'dev', 'develop', 'develop:main');
  git(src, 'push', '-q', 'prod', 'develop:main');
  git(src, 'checkout', '-q', '-b', 'topic');
  const inner = commit('inside a pull request');
  git(src, 'checkout', '-q', 'develop');
  const first = commit('first');
  git(src, 'merge', '-q', '--no-ff', '-m', 'merge', 'topic');
  const merge = git(src, 'rev-parse', 'HEAD');
  const tip = commit('tip');
  git(src, 'push', '-q', 'dev', 'develop');

  // git-lfs, recording what it was asked and where production's main was then.
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'git-lfs'),
    `#!/usr/bin/env bash\necho "$* prod=$(git -C "${dir}/prod/app.git" rev-parse main)" >> "${dir}/lfs"\n`,
  );
  chmodSync(join(bin, 'git-lfs'), 0o755);

  let n = 0;
  /** One run: both scripts in order, as the job does. `approved` stands in for the check. */
  const promote = (inputs, { approved, between } = {}) => {
    const run = join(dir, `run${n++}`);
    git(dir, 'clone', '-q', 'dev/app.git', run);
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `url.${dir}/.insteadOf`,
      GIT_CONFIG_VALUE_0: ['https://x-access-token', 'tok@github.com/'].join(':'),
      BOT_TOKEN: 'tok',
      DEV_OWNER: 'dev', DEV_REPO: 'app',
      PROD_OWNER: '', PROD_REPO: '',
      SOURCE_BRANCH: 'develop', TARGET_BRANCH: 'main',
      PROMOTE_SHA: '', TICKET: '', WITH_LFS: 'false', ENVIRONMENT: 'prod',
      INFRA_DATA_PROD_ORG: '', EMERGENCY_REASON: '',
      GITHUB_STEP_SUMMARY: `${run}.summary`,
      ...inputs,
    };
    const step = (id, extra = {}) => {
      const out = `${run}.${id}`;
      writeFileSync(out, '');
      const r = spawnSync('bash', ['-c', stepScript(workflow, id)], {
        cwd: run, encoding: 'utf8', env: { ...env, GITHUB_OUTPUT: out, ...extra },
      });
      return {
        code: r.status,
        log: r.stdout + r.stderr,
        out: Object.fromEntries(
          readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => l.split(/=(.*)/s)),
        ),
      };
    };
    const picked = step('commit');
    if (picked.code !== 0) return { ...picked, picked };
    between?.();
    return { ...step('promote', { PROMOTED: approved ?? picked.out.sha ?? '' }), picked };
  };
  const at = (org, branch = 'main') => git(join(dir, `${org}/app.git`), 'rev-parse', branch);
  return { dir, src, git, commit, promote, at, base, inner, first, merge, tip };
}

const PROD = { PROD_OWNER: 'prod', PROD_REPO: 'app' };
const STG = { ENVIRONMENT: 'stg' };
// What a current production stub passes; PROD alone is one from before tickets.
const GATED = { ...PROD, INFRA_DATA_PROD_ORG: 'prod' };

// ── staging: one hop, inside the development repo ────────────────────────────

test('to stg: the commit moves development main and nothing else', () => {
  const w = world();
  const r = w.promote({ ...STG, PROMOTE_SHA: w.merge });
  assert.equal(r.code, 0, r.log);
  assert.equal(r.out['promoted-sha'], w.merge);
  assert.deepEqual([w.at('dev'), w.at('prod'), w.at('dev', 'develop')], [w.merge, w.base, w.tip]);
});

test('to stg: a commit from inside a pull request is on the branch, so it can be promoted', () => {
  const w = world();
  const r = w.promote({ ...STG, PROMOTE_SHA: w.inner.slice(0, 8) });
  assert.equal(r.code, 0, r.log);
  assert.equal(w.at('dev'), w.inner, 'a shortened id resolves to the whole commit');
});

test('to stg: blank is the tip when the run starts, whatever lands during it', () => {
  const w = world();
  const r = w.promote(STG, {
    between: () => {
      w.commit('later');
      w.git(w.src, 'push', '-q', 'dev', 'develop');
    },
  });
  assert.equal(r.code, 0, r.log);
  assert.equal(w.at('dev'), w.tip);
});

test('to stg: a ticket is handed to the check, and the commit it answers is promoted', () => {
  const w = world();
  const r = w.promote({ ...STG, TICKET: 'OPS-1' }, { approved: w.first });
  assert.deepEqual(r.picked.out, { check: 'true', ticket: 'OPS-1' });
  assert.equal(r.code, 0, r.log);
  assert.equal(w.at('dev'), w.first);
});

test('to stg: nothing is promoted when the check answers no commit', () => {
  const w = world();
  const r = w.promote({ ...STG, TICKET: 'OPS-1' });
  assert.notEqual(r.code, 0);
  assert.equal(w.at('dev'), w.base);
});

test('refused: not on the source branch, already there, or not reachable by fast-forward', () => {
  const w = world();
  w.git(w.src, 'checkout', '-q', '-b', 'elsewhere', w.base);
  const stray = w.commit('stray');
  w.git(w.src, 'push', '-q', 'dev', 'elsewhere');
  assert.match(w.promote({ ...STG, PROMOTE_SHA: stray }).log, /is not on develop/);

  assert.equal(w.promote({ ...STG, PROMOTE_SHA: w.first }).code, 0);
  assert.match(w.promote({ ...STG, PROMOTE_SHA: w.first }).log, /already has/);
  assert.match(w.promote({ ...STG, PROMOTE_SHA: w.base }).log, /already has/, 'no going back');
  // On develop, but beside what staging runs rather than after it.
  assert.match(w.promote({ ...STG, PROMOTE_SHA: w.inner }).log, /cannot be reached by fast-forward/);
  assert.equal(w.at('dev'), w.first);
});

test('refused: a commit whose message would skip every deploy', () => {
  const w = world();
  const skip = w.commit('chore [skip ci]');
  w.git(w.src, 'push', '-q', 'dev', 'develop');
  assert.match(w.promote({ ...STG, PROMOTE_SHA: skip }).log, /CI-skip directive/);
  assert.equal(w.at('dev'), w.base);
});

test('refused: inputs that name no commit, two of them, or no known environment', () => {
  const w = world();
  for (const [inputs, why] of [
    [{ ...STG, PROMOTE_SHA: 'develop' }, /not a commit id/],
    [{ ...STG, PROMOTE_SHA: 'deadbeef' }, /not a commit on develop/],
    [{ ...STG, PROMOTE_SHA: w.tip, TICKET: 'OPS-1' }, /not both/],
    [{ ...STG, SOURCE_BRANCH: 'main' }, /nothing to promote/],
    [{ ENVIRONMENT: 'qa' }, /must be stg or prod/],
    [{ ENVIRONMENT: 'prod' }, /prod-owner and prod-repo are required/],
    [{ ...GATED }, /needs an approved ticket/],
    [{ ...GATED, PROMOTE_SHA: w.tip }, /needs an approved ticket/],
    [{ ...GATED, EMERGENCY_REASON: ' ' }, /needs an approved ticket/],
    [{ ...GATED, PROMOTE_SHA: w.tip, TICKET: 'OPS-1' }, /not both/],
    [{ ...STG, EMERGENCY_REASON: 'EMERGENCY: x' }, /for prod only/],
  ]) {
    const r = w.promote(inputs);
    assert.notEqual(r.code, 0);
    assert.match(r.log, why);
  }
  assert.deepEqual([w.at('dev'), w.at('prod')], [w.base, w.base]);
});

// ── production ───────────────────────────────────────────────────────────────

test('to prod from main (a repo with staging): only production moves', () => {
  const w = world();
  assert.equal(w.promote({ ...STG, PROMOTE_SHA: w.merge }).code, 0);
  assert.match(
    w.promote({ ...PROD, SOURCE_BRANCH: 'main', PROMOTE_SHA: w.tip }).log,
    /is not on main/,
    'a commit staging never had cannot reach production',
  );
  const r = w.promote({ ...GATED, SOURCE_BRANCH: 'main', TICKET: 'OPS-1' }, { approved: w.merge });
  assert.equal(r.code, 0, r.log);
  assert.deepEqual([w.at('dev'), w.at('prod')], [w.merge, w.merge]);
});

test('to prod from main: an approved commit goes even after staging has moved on', () => {
  const w = world();
  assert.equal(w.promote({ ...STG, PROMOTE_SHA: w.merge }).code, 0);
  const r = w.promote({ ...GATED, SOURCE_BRANCH: 'main', TICKET: 'OPS-1' }, { approved: w.first });
  assert.equal(r.code, 0, r.log);
  assert.deepEqual([w.at('dev'), w.at('prod')], [w.merge, w.first]);
});

test('to prod in an emergency: the commit must still be on the preceding branch, and only forward', () => {
  const w = world();
  assert.equal(w.promote({ ...STG, PROMOTE_SHA: w.merge }).code, 0);
  const now = { ...GATED, SOURCE_BRANCH: 'main', EMERGENCY_REASON: 'EMERGENCY: down' };
  assert.match(w.promote({ ...now, PROMOTE_SHA: w.tip }).log, /is not on main/);
  assert.equal(w.promote({ ...now, PROMOTE_SHA: w.merge }).code, 0);
  assert.match(w.promote({ ...now, PROMOTE_SHA: w.first }).log, /already has/);
  assert.equal(w.at('prod'), w.merge);
});

test('to prod: a ticket goes to the check, and only the commit it answers is promoted', () => {
  const w = world();
  assert.notEqual(w.promote({ ...GATED, TICKET: 'OPS-1' }).code, 0, 'no answer, no promotion');
  assert.equal(w.at('prod'), w.base);
  const r = w.promote({ ...GATED, TICKET: 'OPS-1' }, { approved: w.first });
  assert.deepEqual(r.picked.out, { check: 'true', ticket: 'OPS-1' });
  assert.equal(r.code, 0, r.log);
  assert.equal(w.at('prod'), w.first);
});

test('to prod in an emergency: still checked, and the commit is the form\'s, not a ticket\'s', () => {
  const w = world();
  const r = w.promote({ ...GATED, EMERGENCY_REASON: 'EMERGENCY: down', TICKET: 'OPS-1', PROMOTE_SHA: w.merge });
  assert.deepEqual(r.picked.out, { check: 'true', sha: w.merge });
  assert.equal(r.code, 0, r.log);
  assert.equal(w.at('prod'), w.merge);
});

test('only a stub from before tickets skips the check, and says so (OPS-2068)', () => {
  const w = world();
  const old = w.promote({ ...PROD, PROMOTE_SHA: w.first });
  assert.equal(old.picked.out.check, 'false');
  assert.match(old.picked.log, /::warning::.*no approval was checked/);
  assert.equal(old.code, 0, old.log);
  assert.match(workflow, /if: \$\{\{ steps\.commit\.outputs\.check == 'true' \}\}/);
  assert.match(
    read('workflow-stubs/promote-repo.yml'),
    /^ {12}infra-data-prod-org: \$\{\{ vars\.VTX_INFRA_DATA_PROD_GH_ORG \}\}$/m,
    'a current stub is never taken for an old one',
  );
});

test('to prod from develop (a repo without staging): both mains move, as before', () => {
  const w = world();
  const r = w.promote(PROD);
  assert.equal(r.code, 0, r.log);
  assert.deepEqual([w.at('dev'), w.at('prod'), w.at('dev', 'develop')], [w.tip, w.tip, w.tip]);
});

test('to prod from develop: a run that moved only development can be run again', () => {
  const w = world();
  w.git(w.src, 'push', '-q', 'dev', `${w.merge}:refs/heads/main`);
  assert.equal(w.promote({ ...PROD, PROMOTE_SHA: w.merge }).code, 0);
  assert.equal(w.at('prod'), w.merge);
});

test('to prod from develop: refused, moving nothing, when development main is past the commit', () => {
  const w = world();
  w.git(w.src, 'push', '-q', 'dev', `${w.tip}:refs/heads/main`);
  assert.match(w.promote({ ...PROD, PROMOTE_SHA: w.first }).log, /development repo's main/);
  assert.deepEqual([w.at('dev'), w.at('prod')], [w.tip, w.base]);
});

test('LFS objects reach production before the branch does, and staging needs none', () => {
  const w = world();
  assert.equal(w.promote({ ...STG, WITH_LFS: 'true', PROMOTE_SHA: w.first }).code, 0);
  const r = w.promote({ ...PROD, WITH_LFS: 'true' });
  assert.equal(r.code, 0, r.log);
  assert.deepEqual(readFileSync(join(w.dir, 'lfs'), 'utf8').trim().split('\n'), [
    `fetch --all origin prod=${w.base}`,
    `push --all production prod=${w.base}`,
  ]);
  assert.equal(w.at('prod'), w.tip);
});

// ── only authorized workflows run in production ──────────────────────────────

test('the workflows of the commit being promoted are checked, and a refusal stops all but an emergency', () => {
  const w = world();
  const run = (cwd, ...args) => w.git(cwd, ...args);
  mkdirSync(join(w.src, '.github/workflows'), { recursive: true });
  writeFileSync(join(w.src, '.github/workflows/deploy.yml'), 'jobs: {}\n');
  // Leaving files out of an archive must not hide them from the check.
  writeFileSync(join(w.src, '.gitattributes'), '.github export-ignore\n');
  run(w.src, 'add', '.');
  const added = w.commit('add a workflow');
  run(w.src, 'rm', '-q', '-r', '.github');
  w.commit('and take it away again');

  const bin = mkdtempSync(join(tmpdir(), 'lint-'));
  writeFileSync(
    join(bin, 'vortex'),
    `#!/usr/bin/env bash
echo "$* | $(ls -A .github/workflows 2>/dev/null)" >> "${bin}/calls"
[ ! -f "${bin}/refuse" ] || exit 1
`,
  );
  chmodSync(join(bin, 'vortex'), 0o755);
  const check = (env) => {
    writeFileSync(join(bin, 'calls'), '');
    const r = spawnSync('bash', ['-c', stepScript(workflow, 'workflows')], {
      cwd: w.src, encoding: 'utf8',
      env: {
        ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: bin, DATA: '/p', REPO: 'app',
        SOURCE_BRANCH: 'develop', EMERGENCY_REASON: '', PROMOTED: added, ...env,
      },
    });
    return { code: r.status, log: r.stdout + r.stderr, calls: readFileSync(join(bin, 'calls'), 'utf8').trim() };
  };
  const call = 'repo gha lint --data /p --repo app |';
  assert.deepEqual([check({}).code, check({}).calls], [0, `${call} deploy.yml`]);
  assert.deepEqual([check({ PROMOTED: w.tip }).code, check({ PROMOTED: w.tip }).calls], [0, call]);
  assert.equal(run(w.src, 'status', '--porcelain'), '', 'the checkout is left as it was');
  for (const none of ['', 'f'.repeat(40)]) assert.match(check({ PROMOTED: none }).log, /is not on develop/);

  writeFileSync(join(bin, 'refuse'), '');
  assert.equal(check({}).code, 1);
  assert.equal(check({ EMERGENCY_REASON: ' ' }).code, 1, 'a blank reason is no reason');
  const now = check({ EMERGENCY_REASON: 'EMERGENCY: down' });
  assert.equal(now.code, 0);
  assert.match(now.log, /::warning::.*goes on/);
});

test('that check comes after the approval and before anything moves, for production only', () => {
  const at = (id) => workflow.indexOf(`        id: ${id}\n`);
  assert.ok(at('check') < at('workflows') && at('workflows') < at('promote'));
  assert.match(
    workflow.slice(at('workflows')),
    /^ {8}id: workflows\n {8}if: \$\{\{ inputs\.environment == 'prod' && steps\.commit\.outputs\.check == 'true' \}\}/,
  );
});

// ── the callers ──────────────────────────────────────────────────────────────

// Declared only so a production stub from before OPS-2007 can still call the
// workflow (OPS-2065). No current stub passes them. Remove with the inputs.
const PRE_OPS_2007_INPUTS = [
  'deployment-log-path', 'deployment-log-description', 'commit-author', 'committer-name', 'committer-email',
];

test('every setting a stub passes is declared, and every setting is written out', () => {
  const declared = [...keysUnder(workflow, 'inputs:')].filter((n) => !PRE_OPS_2007_INPUTS.includes(n));
  for (const stub of ['promote-repo', 'promote-to-staging']) {
    const passed = keysUnder(read(`workflow-stubs/${stub}.yml`), 'with:');
    assert.deepEqual([...passed].sort(), [...declared].sort(), stub);
  }
});

test('a stub installed before this change still calls the workflow', () => {
  // What an installed promote-repo stub passes today. It tracks @main, and
  // GitHub refuses a call that passes an undeclared input or misses a required one.
  const passed = new Set([
    'sha', 'dev-owner', 'dev-repo', 'prod-owner', 'prod-repo', 'source-branch', 'target-branch', 'lfs',
  ]);
  const block = workflow.slice(workflow.indexOf('    inputs:'), workflow.indexOf('    secrets:'));
  const secrets = workflow.slice(workflow.indexOf('    secrets:'), workflow.indexOf('    outputs:'));
  for (const name of passed) assert.ok(keysUnder(workflow, 'inputs:').has(name), name);
  const required = (text) =>
    [...text.matchAll(/^ {6}([\w-]+):\n(?:(?: {8}.*)?\n)*? {8}required: true/gm)].map((m) => m[1]);
  assert.deepEqual(required(block).filter((n) => !passed.has(n)), []);
  assert.deepEqual(required(secrets), ['bot-token']);
});

test('a production stub from before OPS-2007 still calls the workflow', () => {
  // What assets-static's production stub passes until a promotion replaces it
  // (OPS-2065). A dispatch runs that stub, so the promotion that installs the
  // new one has to get past GitHub's input check with the old one.
  const passed = [
    'deployment-log-description', 'commit-author', 'committer-name', 'committer-email', 'dev-owner',
    'dev-repo', 'prod-owner', 'prod-repo', 'source-branch', 'target-branch', 'deployment-log-path', 'lfs',
  ];
  const declared = keysUnder(workflow, 'inputs:');
  for (const name of passed) assert.ok(declared.has(name), name);
  for (const name of PRE_OPS_2007_INPUTS) assert.doesNotMatch(workflow, new RegExp(`inputs\\.${name}\\b`), name);
});

test('the staging stub runs only in development, and its one field is a ticket or a commit', () => {
  const stub = read('workflow-stubs/promote-to-staging.yml');
  assert.match(stub, /^\s+if: \$\{\{ vars\.VTX_INFRA_ENV != 'production' \}\}$/m);
  assert.deepEqual([...keysUnder(stub, 'inputs:')], ['ticket-or-commit']);
  assert.match(stub, /ticket: \$\{\{ contains\(inputs\.ticket-or-commit, '-'\)/);
  assert.match(stub, /sha: \$\{\{ !contains\(inputs\.ticket-or-commit, '-'\)/);
});

test('the production stub takes a ticket, and shows an emergency as the title', () => {
  const stub = read('workflow-stubs/promote-repo.yml');
  assert.deepEqual([...keysUnder(stub, 'inputs:')], ['ticket', 'emergency-reason', 'emergency-commit']);
  assert.match(stub, /^run-name: \$\{\{ inputs\.emergency-reason \|\| /m);
  assert.match(stub, /^ {12}sha: \$\{\{ inputs\.emergency-commit \}\}$/m);
});

// ── the check the staging run goes through ───────────────────────────────────

test('the check asks the CLI about staging, or exactly as before for production', () => {
  const dir = mkdtempSync(join(tmpdir(), 'check-'));
  writeFileSync(
    join(dir, 'vortex'),
    `#!/usr/bin/env bash
echo "$*" >> "${dir}/calls"
[ ! -f "${dir}/refuse" ] || exit 1
case "$*" in *"-o json") echo '{"deploys":{"kind":"repo","ref":"abc"}}' ;; esac
`,
  );
  chmodSync(join(dir, 'vortex'), 0o755);
  const script = stepScript(read('actions/check-ticket-approval/action.yml'), 'approved');
  const check = (env) => {
    writeFileSync(join(dir, 'calls'), '');
    writeFileSync(join(dir, 'out'), '');
    const r = spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: {
        ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: join(dir, 'out'),
        TICKET: '', STARTED_BY: 'me', DATA: '/p', DEV_DATA: '', ENVIRONMENT: 'prod', REPO: '', PACKAGE: '', SHA: '', EMERGENCY_REASON: '', ...env,
      },
    });
    return {
      code: r.status,
      call: readFileSync(join(dir, 'calls'), 'utf8').split('\n')[0],
      out: readFileSync(join(dir, 'out'), 'utf8').trim(),
    };
  };
  assert.deepEqual(check({ TICKET: 'ops-1' }), {
    code: 0, call: 'tkt is-approved --data /p ops-1 --started-by me', out: 'sha=abc\nversion=\nfiles=',
  });
  const stg = { ENVIRONMENT: 'stg', DEV_DATA: '/d', REPO: 'app', SHA: 'abc' };
  assert.deepEqual(check(stg), {
    code: 0,
    call: 'tkt is-approved --data /p --for stg --dev-data /d --repo app --sha abc --started-by me',
    out: 'sha=abc\nversion=\nfiles=',
  });
  writeFileSync(join(dir, 'refuse'), '');
  assert.deepEqual([check(stg).code, check(stg).out], [1, ''], 'a refusal gives out no commit');
});
