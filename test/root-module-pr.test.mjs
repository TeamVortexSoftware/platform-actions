import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// OPS-1889: a person's approved PR is applied only if every plan is the one
// that was approved. The scripts run here against a real git remote, with a
// stand-in `vortex` and `gh` that record what they were asked to do.

const actions = fileURLToPath(new URL('../actions', import.meta.url));
const planDir = join(actions, 'root-module-plan');
const applyDir = join(actions, 'root-module-apply-pr');

const VORTEX = `#!/usr/bin/env bash
echo "vortex $*" >> "$FAKE/calls"
root=$(pwd | sed 's#.*/state-groups/##')
key=$(echo "$root" | tr / _)
arg() { local want=$1; shift; while [ $# -gt 0 ]; do [ "$1" = "$want" ] && { echo "$2"; return; }; shift; done; }
case "$2" in
  roots) cat "$FAKE/roots.json" ;;
  init) ;;
  plan)
    [ -f "$FAKE/$key.broken" ] && exit 1
    echo dirty > hook-output.json
    digest=$(cat "$FAKE/$key.digest")
    n='[{"address":"aws_thing.a","actions":["update"]}]'; [ "$digest" = none ] && n='[]'
    echo "{\\"root\\":\\"$root\\",\\"digest\\":\\"$digest\\",\\"resources\\":$n,\\"outputs\\":[]}" > "$(arg --fingerprint "$@")"
    echo '{}' > "$(arg --summary "$@")"
    echo "aws_thing.a: Refreshing state... [id=a]"
    if [ "$digest" = none ]; then
      printf '\\033[1m\\033[32mNo changes.\\033[0m Your infrastructure matches the configuration.\\n'
      exit 0
    fi
    printf 'Terraform used the selected providers to generate the following execution\\n'
    printf '  # aws_thing.a will be updated in-place\\n  \\033[33m~\\033[0m resource "aws_thing" "a" {\\n      \\033[33m~\\033[0m size = 1 -> 2\\n    }\\n\\n'
    printf '\\033[1mPlan:\\033[0m 0 to add, 1 to change, 0 to destroy.\\n'
    printf '\\033[90m\\n─────────────────────\\033[0m\\n\\nSaved the plan to: /tmp/x/plan.tfplan\\n'
    exit 1 ;;
  apply)
    [ -f "$FAKE/$key.apply" ] && exit "$(cat "$FAKE/$key.apply")"
    echo applied > AUDIT.log ;;
  check-approval) cat "$FAKE/verdict"; [ ! -f "$FAKE/refused" ] || exit 3 ;;
esac
`;
const GH = `#!/usr/bin/env bash
echo "gh $*" >> "$FAKE/calls"
case "$1 $2" in
  "pr comment") echo "$*" >> "$FAKE/comments" ;;
  "pr checks") [ ! -f "$FAKE/checks-failed" ] ;;
  "run download") dir="\${@: -1}"; mkdir -p "$dir"; echo ok > "$dir/roots.txt" ;;
  "api "*)
    case "$2" in
      */pulls/*) cat "$FAKE/pr.json" ;;
      */artifacts*) jq -r "$4" "$FAKE/artifacts.json" ;;
      */runs/*) cat "$FAKE/run-\${2##*/}.json" ;;
    esac ;;
esac
`;

const put = (file, text, mode) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  if (mode) chmodSync(file, mode);
};

function world(roots = { 'g/one': 'aaa', 'g/two': 'bbb' }) {
  const dir = mkdtempSync(join(tmpdir(), 'root-module-pr-'));
  const at = (...p) => join(dir, ...p);
  const env = {
    PATH: `${at('bin')}:${process.env.PATH}`,
    HOME: dir,
    FAKE: at('fake'),
    GIT_CONFIG_GLOBAL: at('gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
  };
  put(at('gitconfig'), '[user]\n name = t\n email = t@example.com\n[init]\n defaultBranch = main\n[protocol "file"]\n allow = always\n');
  put(at('bin/vortex'), VORTEX, 0o755);
  put(at('bin/gh'), GH, 0o755);
  put(at('fake/calls'), '');
  put(at('fake/comments'), '');
  put(at('fake/roots.json'), JSON.stringify(Object.keys(roots).map((root) => ({ root }))));
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  git(dir, 'init', '-q', 'module');
  git(at('module'), 'commit', '-q', '--allow-empty', '-m', 'm');
  git(dir, 'init', '-q', '--bare', 'remote.git');
  git(dir, 'clone', '-q', 'remote.git', 'repo');
  const repo = at('repo');
  git(repo, 'submodule', 'add', '-q', at('module'), 'infra-as-code');
  for (const root of Object.keys(roots)) put(join(repo, 'state-groups', root, 'main.tf'), 'old\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'checkout', '-q', '-b', 'feature/x');
  for (const root of Object.keys(roots)) put(join(repo, 'state-groups', root, 'main.tf'), 'new\n');
  git(repo, 'commit', '-qam', 'change');
  git(repo, 'push', '-q', 'origin', 'feature/x');
  const head = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', 'main');

  put(at('approved/roots.txt'), Object.keys(roots).map((r) => `${r}\n`).join(''));
  for (const [root, digest] of Object.entries(roots)) {
    put(at('fake', `${root.replace('/', '_')}.digest`), digest);
    put(at('approved', root, 'fingerprint.json'), JSON.stringify({ digest }));
  }
  const run = (script, extra = {}) => {
    const r = spawnSync(script, [], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...env, PR: '7', PR_BRANCH: 'feature/x', HEAD_SHA: head, DEFAULT_BRANCH: 'main',
        GITHUB_REPOSITORY: 'org/repo', GITHUB_OUTPUT: at('output'), RUN_URL: 'https://run',
        PLAN_WORKFLOW: 'vtx-root-module-plan.yml', PLAN_SCRIPTS: planDir,
        APPROVED: at('approved'), OUT: at('out'), LOCK_TRIES: '1', LOCK_WAIT: '0', ...extra,
      },
    });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  return {
    at, git, repo, head, run,
    read: (p) => readFileSync(at(p), 'utf8'),
    applies: () => readFileSync(at('fake/calls'), 'utf8').split('\n').filter((l) => l.startsWith('vortex tfm apply')).length,
    locks: () => git(repo, 'ls-remote', 'origin', 'refs/heads/state-groups/*').split('\n').filter(Boolean).length,
    remote: (path) => git(at('remote.git'), 'show', `main:${path}`),
    mainHas: (sha) => spawnSync('git', ['merge-base', '--is-ancestor', sha, 'main'], { cwd: at('remote.git'), env }).status === 0,
  };
}
const apply = join(applyDir, 'apply-pr.sh');
const check = join(applyDir, 'check-pr.sh');

test('matching plans: every root is applied, the PR merges, the locks go', () => {
  const w = world();
  const r = w.run(apply);
  assert.equal(r.code, 0, r.out);
  assert.equal(w.applies(), 2);
  assert.equal(w.remote('state-groups/g/one/main.tf'), 'new');
  assert.equal(w.remote('state-groups/g/two/AUDIT.log'), 'applied');
  assert.match(w.remote('state-groups/g/one/PLAN-FINGERPRINT.json'), /aaa/);
  assert.throws(() => w.remote('state-groups/g/one/hook-output.json'));
  assert.equal(w.locks(), 0);
  // The PR's own head is on main, which is how GitHub knows it merged.
  assert.ok(w.mainHas(w.git(w.at('remote.git'), 'rev-parse', 'feature/x')));
});

test('one plan differs: nothing at all is applied, and the locks go', () => {
  const w = world();
  put(w.at('fake/g_two.digest'), 'changed');
  const r = w.run(apply);
  assert.equal(r.code, 1);
  assert.equal(w.applies(), 0);
  assert.equal(w.locks(), 0);
  assert.equal(w.remote('state-groups/g/one/main.tf'), 'old');
  assert.match(w.read('fake/comments'), /no longer the one approved, for: `g\/two`/);
});

test('different roots than approved: nothing is applied', () => {
  const w = world();
  put(w.at('approved/roots.txt'), 'g/one\n');
  assert.equal(w.run(apply).code, 1);
  assert.equal(w.applies(), 0);
  assert.equal(w.locks(), 0);
});

test('a root something else holds: nothing is applied, and the holder keeps it', () => {
  const w = world();
  w.git(w.repo, 'push', '-q', 'origin', 'main:refs/heads/state-groups/g/two');
  assert.equal(w.run(apply).code, 1);
  assert.equal(w.applies(), 0);
  assert.equal(w.locks(), 1);
  assert.match(w.read('fake/comments'), /`g\/two` is held/);
});

test('a plan that breaks: nothing is applied, and the locks go', () => {
  const w = world();
  put(w.at('fake/g_two.broken'), '');
  assert.equal(w.run(apply).code, 1);
  assert.equal(w.applies(), 0);
  assert.equal(w.locks(), 0);
});

test('a failure partway: the locks stay and the PR does not merge', () => {
  const w = world();
  put(w.at('fake/g_two.apply'), '1');
  assert.equal(w.run(apply).code, 1);
  assert.equal(w.locks(), 2);
  assert.equal(w.remote('state-groups/g/one/main.tf'), 'old');
  assert.match(w.read('fake/comments'), /failed after it started applying/);
});

test('the first root refused at its apply: nothing was applied, the locks go', () => {
  const w = world();
  put(w.at('fake/g_one.apply'), '3');
  assert.equal(w.run(apply).code, 1);
  assert.equal(w.locks(), 0);
  assert.match(w.read('fake/comments'), /Nothing was applied/);
});

test('the second root refused at its apply: the first is live, the locks stay', () => {
  const w = world();
  put(w.at('fake/g_two.apply'), '3');
  assert.equal(w.run(apply).code, 3);
  assert.equal(w.locks(), 2);
  assert.match(w.read('fake/comments'), /failed after it started applying/);
});

test('a push after the approval: nothing is applied', () => {
  const w = world();
  w.git(w.repo, 'checkout', '-q', 'feature/x');
  w.git(w.repo, 'commit', '-q', '--allow-empty', '-m', 'later');
  w.git(w.repo, 'push', '-q', 'origin', 'feature/x');
  assert.equal(w.run(apply).code, 1);
  assert.equal(w.applies(), 0);
});

test('main moved on: the PR is rebased, applied and merged', () => {
  const w = world();
  put(join(w.repo, 'other.txt'), 'x\n');
  w.git(w.repo, 'add', 'other.txt');
  w.git(w.repo, 'commit', '-q', '-m', 'other');
  w.git(w.repo, 'push', '-q', 'origin', 'main');
  const r = w.run(apply);
  assert.equal(r.code, 0, r.out);
  assert.equal(w.remote('other.txt'), 'x');
  assert.equal(w.remote('state-groups/g/one/main.tf'), 'new');
});

test('no root changes: nothing is applied and the PR merges', () => {
  const w = world({ 'g/one': 'none' });
  const r = w.run(apply);
  assert.equal(r.code, 0, r.out);
  assert.equal(w.applies(), 0);
  assert.equal(w.remote('state-groups/g/one/main.tf'), 'new');
});

const pr = (w, over = {}) =>
  put(w.at('fake/pr.json'), JSON.stringify({
    state: 'open', draft: false, base: { ref: 'main' },
    head: { ref: 'feature/x', sha: w.head, repo: { full_name: 'org/repo' } }, ...over,
  }));
const planRun = (w, id, over = {}) =>
  put(w.at(`fake/run-${id}.json`), JSON.stringify({
    path: '.github/workflows/vtx-root-module-plan.yml', event: 'pull_request_target', conclusion: 'success', ...over,
  }));
function reviewed() {
  const w = world();
  pr(w);
  put(w.at('fake/verdict'), 'org/repo#7: approved by someone\n');
  put(w.at('fake/artifacts.json'), JSON.stringify({
    artifacts: [
      { expired: false, created_at: '2026-01-02', workflow_run: { id: 2 } },
      { expired: false, created_at: '2026-01-01', workflow_run: { id: 1 } },
    ],
  }));
  planRun(w, 1);
  planRun(w, 2);
  return w;
}

test('an approved PR with a plan: its branch and commit go to the apply', () => {
  const w = reviewed();
  const r = w.run(check);
  assert.equal(r.code, 0, r.out);
  assert.equal(w.read('output'), `branch=feature/x\nhead-sha=${w.head}\n`);
  assert.match(w.read('fake/calls'), /gh run download 2 /);
});

test('an artifact from any other workflow is not an approved plan', () => {
  const w = reviewed();
  planRun(w, 2, { path: '.github/workflows/forged.yml' });
  assert.equal(w.run(check).code, 0);
  assert.match(w.read('fake/calls'), /gh run download 1 /);
  planRun(w, 1, { event: 'pull_request' });
  assert.equal(w.run(check).code, 1);
  assert.match(w.read('fake/comments'), /no finished plan/);
});

test('a PR that may not be applied is refused', () => {
  const cases = {
    'not approved': (w) => put(w.at('fake/refused'), ''),
    'a failed check': (w) => put(w.at('fake/checks-failed'), ''),
    closed: (w) => pr(w, { state: 'closed' }),
    draft: (w) => pr(w, { draft: true }),
    'another base': (w) => pr(w, { base: { ref: 'other' } }),
    'a fork': (w) => pr(w, { head: { ref: 'feature/x', sha: w.head, repo: { full_name: 'else/repo' } } }),
    'not a feature branch': (w) => pr(w, { head: { ref: 'x', sha: w.head, repo: { full_name: 'org/repo' } } }),
  };
  for (const [name, set] of Object.entries(cases)) {
    const w = reviewed();
    set(w);
    assert.equal(w.run(check).code, 1, name);
    assert.ok(!existsSync(w.at('output')), name);
  }
});

test('the summary names what changes, and a failed plan says so', () => {
  const w = world({ 'g/one': 'aaa', 'g/two': 'none' });
  w.git(w.repo, 'checkout', '-q', 'feature/x');
  const planned = w.run(join(planDir, 'plan-roots.sh'));
  assert.equal(planned.code, 0, planned.out);
  assert.match(planned.out, /\$ cd state-groups\/g\/one\n\$ vortex tfm init\n\$ vortex tfm plan --no-audit --fingerprint \S+ --summary \S+\n/);
  const ok = w.run(join(planDir, 'summary.sh'), { OUTCOME: 'success' });
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /<code>g\/one<\/code>: Plan: 0 to add, 1 to change, 0 to destroy\./);
  assert.match(ok.out, /````text\nTerraform used the selected providers[\s\S]*~ size = 1 -> 2[\s\S]*Plan: 0 to add, 1 to change, 0 to destroy\.\n````/);
  assert.doesNotMatch(ok.out, /\x1b|Refreshing state|Saved the plan|─/);
  assert.match(ok.out, /\*\*No changes:\*\*\n\n- `g\/two`\n/);
  assert.match(w.run(join(planDir, 'summary.sh'), { OUTCOME: 'failure' }).out, /cannot be applied/);
});

const stub = (name) => readFileSync(new URL(`../workflow-stubs/${name}.yml`, import.meta.url), 'utf8');

test('the plan and the apply run the default branch\'s copy, and are never cancelled', () => {
  assert.match(stub('root-module-plan'), /^ {4}pull_request_target:$/m);
  assert.doesNotMatch(stub('root-module-plan'), /^ {4}pull_request:$/m);
  assert.match(stub('root-module-plan'), /cancel-in-progress: false/);
  assert.match(stub('root-module-apply'), /github\.ref_name == github\.event\.repository\.default_branch/);
});

test('each stub passes every input its action requires', () => {
  for (const [name, action] of [['root-module-plan', 'root-module-plan'], ['root-module-apply', 'root-module-apply-pr']]) {
    const yml = readFileSync(join(actions, action, 'action.yml'), 'utf8');
    const inputs = yml.slice(yml.indexOf('\ninputs:'), yml.indexOf('\nruns:'));
    const required = [...inputs.matchAll(/^ {2}([\w-]+):\n {4}description: .*\n {4}required: true$/gm)].map((m) => m[1]);
    assert.ok(required.length >= 5);
    const call = stub(name).split(`actions/${action}@main`)[1];
    for (const input of required) assert.match(call, new RegExp(`^ {18}${input}: `, 'm'), `${name}: ${input}`);
  }
});
