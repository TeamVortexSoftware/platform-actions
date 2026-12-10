import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

// OPS-1759. Until this change the promotion shipped whatever the source
// branch's tip was at the moment it pushed. A pull request that merged in the
// seconds between an approval and the run went to production unapproved.
//
// These tests run the workflow's OWN shell — the `run:` text of its three
// steps, read out of the YAML — against local bare repositories, with git for
// real and git-lfs as a stub. What is tested is what ships; there is no second
// copy of the logic here to drift.

const LOG = 'REPO_DEPLOYMENT_LOG.md';
const GATE = '.github/scripts/promote-gate.sh';
const TOKEN = 't0ken';

const workflow = readFileSync(
  new URL('../.github/workflows/promote-repo.yml', import.meta.url),
  'utf8',
);

/** The `run: |` script of the step with this `id:`, exactly as the runner would get it. */
const stepScript = (id) => {
  const lines = workflow.split('\n');
  const at = lines.indexOf(`        id: ${id}`);
  assert.notEqual(at, -1, `promote-repo.yml has no step with id ${id}`);
  const run = lines.indexOf('        run: |', at);
  assert.notEqual(run, -1, `step ${id} has no \`run: |\` block`);
  const body = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() !== '' && !line.startsWith('          ')) break;
    body.push(line.slice(10));
  }
  return body.join('\n');
};

const scripts = {
  resolve: stepScript('resolve'),
  gate: stepScript('gate'),
  promote: stepScript('promote'),
};

/** Two bare repositories (development, production), a seeding clone, and the runner's clone. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'promote-repo-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  // git-lfs is not what is under test: every `git lfs …` succeeds and is recorded.
  writeFileSync(join(bin, 'git-lfs'), `#!/bin/sh\necho "lfs $*" >>"${join(dir, 'lfs.log')}"\n`);
  chmodSync(join(bin, 'git-lfs'), 0o755);
  mkdirSync(join(dir, 'home'));
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: join(dir, 'home'),
    GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    RUNNER_TEMP: join(dir, 'runner-temp'),
  };
  // The developer identity is for the fixture's own commits only. The steps
  // must not inherit it: who commits there is what the workflow configures.
  const developer = {
    GIT_AUTHOR_NAME: 'A Developer',
    GIT_AUTHOR_EMAIL: 'dev@example.com',
    GIT_COMMITTER_NAME: 'A Developer',
    GIT_COMMITTER_EMAIL: 'dev@example.com',
  };
  const git = (cwd, args) => {
    const out = spawnSync('git', args, { cwd, env: { ...env, ...developer }, encoding: 'utf8' });
    if (out.status !== 0) throw new Error(`git ${args.join(' ')}: ${out.stderr}`);
    return out.stdout.trim();
  };
  const devGit = join(dir, 'dev.git');
  const prodGit = join(dir, 'prod.git');
  git(dir, ['init', '--quiet', '--bare', '--initial-branch=main', devGit]);
  git(dir, ['init', '--quiet', '--bare', '--initial-branch=main', prodGit]);
  // The workflow's tokened URLs resolve to the local bare repositories.
  const github = `https://x-access-token:${TOKEN}@github.com`;
  git(dir, ['config', '--global', `url.${devGit}.insteadOf`, `${github}/dev-org/svc.git`]);
  git(dir, ['config', '--global', `url.${prodGit}.insteadOf`, `${github}/prod-org/svc.git`]);

  const seed = join(dir, 'seed');
  git(dir, ['init', '--quiet', '--initial-branch=main', seed]);
  git(seed, ['remote', 'add', 'origin', devGit]);
  writeFileSync(join(seed, LOG), '| When | What |\n| --- | --- |\n');
  git(seed, ['add', '.']);
  git(seed, ['commit', '--quiet', '-m', 'first']);
  git(seed, ['push', '--quiet', 'origin', 'main', 'main:develop']);
  git(seed, ['push', '--quiet', prodGit, 'main']);
  git(seed, ['checkout', '--quiet', '-b', 'develop']);

  const work = join(dir, 'work');
  /** What actions/checkout leaves: a fresh clone of the development repo at the target branch. */
  const freshRunner = () => {
    rmSync(work, { recursive: true, force: true });
    rmSync(env.RUNNER_TEMP, { recursive: true, force: true });
    mkdirSync(env.RUNNER_TEMP);
    git(dir, ['clone', '--quiet', '--branch', 'main', devGit, work]);
  };
  freshRunner();

  const inputs = {
    BOT_TOKEN: TOKEN,
    DEV_OWNER: 'dev-org',
    DEV_REPO: 'svc',
    PROD_OWNER: 'prod-org',
    PROD_REPO: 'svc',
    SOURCE_BRANCH: 'develop',
    TARGET_BRANCH: 'main',
    WITH_LFS: 'true',
    LOG_PATH: LOG,
    LOG_DESCRIPTION: '',
    COMMIT_AUTHOR: 'Release Bot <release@example.com>',
    COMMITTER_NAME: 'bot',
    COMMITTER_EMAIL: 'bot@users.noreply.github.com',
    GATE_SCRIPT: GATE,
    GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
  };
  /** Run one step's script as the runner would. */
  const step = (name, extra) => {
    const out = spawnSync('bash', ['-c', scripts[name]], {
      cwd: work,
      encoding: 'utf8',
      env: { ...env, ...inputs, ...extra },
    });
    return { code: out.status, log: `${out.stdout}\n${out.stderr}` };
  };

  let n = 0;
  return {
    dir,
    step,
    freshRunner,
    dev: (args) => git(devGit, args),
    prod: (args) => git(prodGit, args),
    /** Land a pull request on develop as a merge commit; returns the landing and the commit inside it. */
    land(files) {
      n += 1;
      git(seed, ['fetch', '--quiet', 'origin', 'develop']);
      git(seed, ['checkout', '--quiet', '-B', 'develop', 'origin/develop']);
      git(seed, ['checkout', '--quiet', '-b', `pr-${n}`]);
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(seed, path)), { recursive: true });
        writeFileSync(join(seed, path), text);
      }
      git(seed, ['add', '.']);
      git(seed, ['commit', '--quiet', '-m', `change ${n}`]);
      const inside = git(seed, ['rev-parse', 'HEAD']);
      git(seed, ['checkout', '--quiet', 'develop']);
      git(seed, ['merge', '--quiet', '--no-ff', '-m', `Merge pull request #${n}`, `pr-${n}`]);
      git(seed, ['push', '--quiet', 'origin', 'develop']);
      return { landing: git(seed, ['rev-parse', 'HEAD']), inside };
    },
    /**
     * One run of the workflow: its steps in order, each gated as its `if:` gates
     * it. `between` runs after the commit is resolved and before anything is
     * pushed — where a late merge lands in real life.
     */
    run({
      sha = '',
      description = '',
      logPath = LOG,
      gateRequired = false,
      skipGate = false,
      reason = '',
      between,
    } = {}) {
      freshRunner();
      n += 1;
      const outputs = join(dir, `outputs-${n}`);
      writeFileSync(outputs, '');
      const common = { GITHUB_OUTPUT: outputs, LOG_PATH: logPath, LOG_DESCRIPTION: description };
      const read = () =>
        Object.fromEntries(
          readFileSync(outputs, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
        );

      const resolved = step('resolve', {
        ...common,
        NAMED_SHA: sha,
        GATE_REQUIRED: String(gateRequired),
        EMERGENCY_SKIP_GATE: String(skipGate),
        EMERGENCY_REASON: reason,
      });
      let log = resolved.log;
      if (resolved.code !== 0) return { code: resolved.code, log, step: 'resolve' };
      const o = read();
      if (o.gate === 'run') {
        const gated = step('gate', {
          ...common,
          GH_TOKEN: TOKEN,
          PROMOTE_SHA: o.sha,
          PROMOTE_SOURCE_REF: 'origin/develop',
          PROMOTE_TARGET_REF: 'origin/main',
          PROMOTE_DEV_REPOSITORY: 'dev-org/svc',
          GATE_DIR: o['gate-dir'],
        });
        log += gated.log;
        if (gated.code !== 0) return { code: gated.code, log, step: 'gate' };
      }
      between?.();
      const promoted = step('promote', {
        ...common,
        CONTENT_SHA: o.sha,
        EMERGENCY_REASON: o.gate === 'skipped' ? reason : '',
      });
      log += promoted.log;
      return { code: promoted.code, log, step: 'promote', outputs: read() };
    },
    refs: () => ({
      develop: git(devGit, ['rev-parse', 'develop']),
      devMain: git(devGit, ['rev-parse', 'main']),
      prodMain: git(prodGit, ['rev-parse', 'main']),
    }),
    gateLog: () => readFileSync(join(dir, 'gate.log'), 'utf8').trim().split('\n'),
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** A gate script that records what it was asked and where it ran, then exits with `code`. */
const gate = (dir, code, label) =>
  [
    `echo "${label} $PROMOTE_SHA $PROMOTE_SOURCE_REF $PROMOTE_TARGET_REF $PROMOTE_DEV_REPOSITORY $(basename "$(pwd)")" >>"${join(dir, 'gate.log')}"`,
    `exit ${code}`,
    '',
  ].join('\n');

const parents = (r, commit) =>
  r.dev(['rev-list', '--parents', '-n', '1', commit]).split(' ').slice(1);

test('no sha: the tip is promoted as before — log commit on it, source fast-forwarded, both targets equal', () => {
  const r = fixture();
  try {
    const a = r.land({ 'src/a.txt': '1\n' }).landing;
    const out = r.run({ description: 'release 1' });
    assert.equal(out.code, 0, out.log);
    const { develop, devMain, prodMain } = r.refs();
    assert.equal(prodMain, devMain);
    assert.equal(develop, devMain, 'the source branch fast-forwarded to the deployment commit');
    assert.deepEqual(parents(r, devMain), [a]);
    assert.equal(r.dev(['diff', '--name-only', a, devMain]), LOG);
    assert.equal(
      r.dev(['log', '-1', '--format=%an <%ae> / %cn', devMain]),
      'Release Bot <release@example.com> / bot',
      'authored by the identity the caller chose, committed by the bot',
    );
    assert.equal(r.dev(['log', '-1', '--format=%s', devMain]), 'chore(deploy): release 1');
    assert.ok(
      r.dev(['show', `${devMain}:${LOG}`]).endsWith(`| release 1 (commit ${a.slice(0, 12)}) |`),
      'the row names the commit it promotes',
    );
    assert.equal(out.outputs['promoted-sha'], devMain);
    assert.equal(out.outputs['content-sha'], a);
  } finally {
    r.done();
  }
});

test('the 9 December case: a pull request merges after the approval — the named commit goes to production, the late one does not', () => {
  const r = fixture();
  try {
    const approved = r.land({ 'src/a.txt': '1\n' }).landing;
    const late = r.land({ 'src/late.txt': 'unapproved\n' }).landing;
    const out = r.run({ sha: approved });
    assert.equal(out.code, 0, out.log);
    const { develop, devMain, prodMain } = r.refs();
    assert.equal(prodMain, devMain);
    assert.deepEqual(parents(r, devMain), [approved]);
    assert.throws(
      () => r.prod(['cat-file', '-e', `${prodMain}:src/late.txt`]),
      'production must not hold the late merge',
    );
    // The source branch got a merge-back: the old tip and the deployment commit.
    assert.deepEqual(parents(r, develop), [late, devMain]);
    assert.equal(
      r.dev(['diff', '--name-only', late, develop]),
      LOG,
      'against the old tip the merge-back changes only the log',
    );
    assert.equal(r.dev(['show', `${develop}:src/late.txt`]), 'unapproved');

    // The target is an ancestor of the source again, so the next promotion fast-forwards.
    const next = r.run();
    assert.equal(next.code, 0, next.log);
    const after = r.refs();
    assert.equal(r.prod(['show', `${after.prodMain}:src/late.txt`]), 'unapproved');
    assert.equal(after.develop, after.devMain);
  } finally {
    r.done();
  }
});

test('no sha: the tip is resolved once — a merge that lands during the run is not promoted', () => {
  const r = fixture();
  try {
    const a = r.land({ 'src/a.txt': '1\n' }).landing;
    let late;
    const out = r.run({
      between: () => {
        late = r.land({ 'src/late.txt': 'landed mid-run\n' }).landing;
      },
    });
    assert.equal(out.code, 0, out.log);
    const { develop, devMain, prodMain } = r.refs();
    assert.equal(prodMain, devMain);
    assert.deepEqual(parents(r, devMain), [a], 'the commit resolved at the start was promoted');
    assert.throws(() => r.prod(['cat-file', '-e', `${prodMain}:src/late.txt`]));
    assert.deepEqual(parents(r, develop), [late, devMain]);
  } finally {
    r.done();
  }
});

test('structure is never skippable: a commit inside a pull request, a rollback and a bad id are refused, and nothing moves', () => {
  const r = fixture();
  try {
    const first = r.land({ 'src/a.txt': '1\n' });
    assert.equal(r.run({ sha: first.landing }).code, 0);
    const second = r.land({ 'src/b.txt': '2\n' });
    const before = r.refs();

    for (const [why, sha, expected] of [
      ['inside a pull request', second.inside, "not a landing on develop's first-parent line"],
      ['older than the last promotion', first.landing, 'does not contain main'],
      ['a short id', second.landing.slice(0, 12), 'full 40-character commit id'],
      ['not a commit', 'f'.repeat(40), 'not a commit in the development repository'],
    ]) {
      // The emergency switch is on throughout: it must not get past structure.
      const out = r.run({ sha, skipGate: true, reason: 'trying to get around it' });
      assert.equal(out.code, 1, `${why}: ${out.log}`);
      assert.equal(out.step, 'resolve', why);
      assert.ok(out.log.includes(expected), `${why}: ${out.log}`);
      assert.deepEqual(r.refs(), before, `${why}: nothing may be pushed`);
    }
  } finally {
    r.done();
  }
});

test('the pushing step checks structure itself, whatever an earlier step said', () => {
  const r = fixture();
  try {
    const pr = r.land({ 'src/a.txt': '1\n' });
    const before = r.refs();
    r.freshRunner();
    // The Promote step alone, handed a commit the Resolve step would have refused.
    const out = r.step('promote', {
      GITHUB_OUTPUT: join(r.dir, 'outputs-direct'),
      CONTENT_SHA: pr.inside,
      EMERGENCY_REASON: '',
    });
    assert.equal(out.code, 1, out.log);
    assert.ok(out.log.includes("not a landing on develop's first-parent line. Nothing was pushed"));
    assert.deepEqual(r.refs(), before);
  } finally {
    r.done();
  }
});

test("a repo's gate: the promoted commit's own copy runs, and a refusal pushes nothing — named or not", () => {
  const r = fixture();
  try {
    const refusing = r.land({ [GATE]: gate(r.dir, 1, 'old-gate') }).landing;
    const allowing = r.land({ [GATE]: gate(r.dir, 0, 'new-gate') }).landing;
    const before = r.refs();

    // Named: the gate of THAT commit runs (the refusing one), not the tip's.
    const named = r.run({ sha: refusing });
    assert.equal(named.code, 1, named.log);
    assert.equal(named.step, 'gate');
    assert.ok(named.log.includes("the repo's gate refused"));
    assert.deepEqual(r.refs(), before);
    assert.equal(
      r.gateLog().at(-1),
      `old-gate ${refusing} origin/develop origin/main dev-org/svc promote-gate`,
      'the gate is told the commit, the two refs and the development repo, and runs in the commit’s own tree',
    );

    // Not named: the gate still runs, on the tip resolved at the start.
    const tip = r.run();
    assert.equal(tip.code, 0, tip.log);
    assert.ok(r.gateLog().at(-1).startsWith(`new-gate ${allowing} `));
    assert.deepEqual(parents(r, r.refs().prodMain), [allowing]);
  } finally {
    r.done();
  }
});

test('the emergency switch is the only way past a gate: it needs a reason, and the reason is in the log row', () => {
  const r = fixture();
  try {
    const sha = r.land({ [GATE]: gate(r.dir, 1, 'gate') }).landing;
    const before = r.refs();

    const noReason = r.run({ sha, skipGate: true, reason: '  ' });
    assert.equal(noReason.code, 1, noReason.log);
    assert.ok(noReason.log.includes('emergency-skip-gate needs emergency-reason'));
    assert.deepEqual(r.refs(), before);

    const out = r.run({ sha, skipGate: true, reason: 'checkout is down | fix is in this commit' });
    assert.equal(out.code, 0, out.log);
    assert.ok(
      r
        .dev(['show', `${r.refs().prodMain}:${LOG}`])
        .endsWith(
          `(commit ${sha.slice(0, 12)}); EMERGENCY, gate skipped: checkout is down   fix is in this commit |`,
        ),
    );
    assert.throws(() => r.gateLog(), 'the gate must not have run');
  } finally {
    r.done();
  }
});

test('gate-required: a commit from before the gate existed cannot be promoted around it', () => {
  const r = fixture();
  try {
    const old = r.land({ 'src/a.txt': '1\n' }).landing;
    r.land({ [GATE]: gate(r.dir, 0, 'gate') });
    const before = r.refs();
    const out = r.run({ sha: old, gateRequired: true });
    assert.equal(out.code, 1, out.log);
    assert.ok(out.log.includes('carries no gate script'), out.log);
    assert.deepEqual(r.refs(), before);
    // Without the requirement the same commit is promoted as it always was.
    assert.equal(r.run({ sha: old }).code, 0);
  } finally {
    r.done();
  }
});

test('with the log switched off, the named commit itself is promoted and the source branch is not touched', () => {
  const r = fixture();
  try {
    const a = r.land({ 'src/a.txt': '1\n' }).landing;
    const b = r.land({ 'src/b.txt': '2\n' }).landing;
    const out = r.run({ sha: a, logPath: '' });
    assert.equal(out.code, 0, out.log);
    assert.deepEqual(r.refs(), { develop: b, devMain: a, prodMain: a });
  } finally {
    r.done();
  }
});

test('re-dispatching with nothing new still works: a second row on the same content', () => {
  const r = fixture();
  try {
    r.land({ 'src/a.txt': '1\n' });
    assert.equal(r.run().code, 0);
    const first = r.refs().prodMain;
    const again = r.run({ description: 're-promote' });
    assert.equal(again.code, 0, again.log);
    const { develop, devMain, prodMain } = r.refs();
    assert.deepEqual(parents(r, prodMain), [first]);
    assert.equal(develop, devMain);
    assert.equal(devMain, prodMain);
  } finally {
    r.done();
  }
});

test('the LFS mirror still happens, and before the production push', () => {
  const r = fixture();
  try {
    r.land({ 'src/a.txt': '1\n' });
    assert.equal(r.run().code, 0);
    assert.deepEqual(readFileSync(join(r.dir, 'lfs.log'), 'utf8').trim().split('\n'), [
      'lfs fetch --all origin',
      'lfs push --all production',
    ]);
  } finally {
    r.done();
  }
});
