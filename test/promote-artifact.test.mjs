import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// OPS-1490. The promote-artifact workflow's file steps against a stand-in `aws`
// whose buckets are a JSON file, its shell steps taken out of the YAML, and its
// stub against what it declares.

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const workflow = read('.github/workflows/promote-artifact.yml');
const stub = read('workflow-stubs/promote-artifact.yml');
const ACTION = fileURLToPath(new URL('../actions/artifact-files/artifact-files.mjs', import.meta.url));
const FOLDER = 'app/win/';
const sha256 = (body) => createHash('sha256').update(body).digest('hex');

const FAKE_AWS = `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const args = process.argv.slice(2);
const state = process.env.FAKE_S3;
const s3 = JSON.parse(readFileSync(state, 'utf8'));
const opt = (name) => args[args.indexOf('--' + name) + 1];
const etag = (body) => '"' + createHash('md5').update(body).digest('hex') + '"';
appendFileSync(state + '.log', JSON.stringify(args) + '\\n');
if (args[1] === 'list-objects-v2') {
  const Contents = Object.keys(s3[opt('bucket')]).filter((k) => k.startsWith(opt('prefix'))).map((Key) => ({ Key, ETag: etag(s3[opt('bucket')][Key]) }));
  console.log(Contents.length ? JSON.stringify({ Contents }) : '');
  // A build that lands right after this listing.
  if (s3.landing) {
    Object.assign(s3.dev, s3.landing);
    delete s3.landing;
    writeFileSync(state, JSON.stringify(s3));
  }
} else if (args[1] === 'get-object') {
  if (args.includes('--if-match') && opt('if-match') !== etag(s3[opt('bucket')][opt('key')])) {
    console.error('An error occurred (PreconditionFailed) when calling the GetObject operation');
    process.exit(254);
  }
  writeFileSync(args[args.indexOf('--key') + 2], s3[opt('bucket')][opt('key')]);
  console.log(JSON.stringify({ ContentType: 'text/plain', CacheControl: 'max-age=300', Metadata: { build: '7' } }));
} else if (args[1] === 'put-object') {
  s3[opt('bucket')][opt('key')] = readFileSync(opt('body'), 'utf8');
  writeFileSync(state, JSON.stringify(s3));
} else if (args[1] === 'create-invalidation') console.log('INV1');
else if (args[1] !== 'wait') process.exit(254);
`;

// The feeds come first here, so only the workflow's order can put them last.
const FILES = { 'latest.json': 'pointer', 'stable/feed.json': 'feed', 'msi/App 1+2.msi': 'installer' };
const FEEDS = '["*/feed.json","latest.json"]';
const OLD = { [`${FOLDER}old.msi`]: 'kept' };
const approve = (files) =>
  JSON.stringify(Object.entries(files).map(([file, body]) => ({ file, sha256: sha256(body) })));
const inFolder = (files) =>
  Object.fromEntries(Object.entries(files).map(([file, body]) => [FOLDER + file, body]));

function world(t) {
  const root = mkdtempSync(join(tmpdir(), 'promote-artifact-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'bin/aws'), FAKE_AWS, { mode: 0o755 });
  const dir = join(root, 'artifact');
  const state = join(root, 's3.json');
  const put = (files, landing) =>
    writeFileSync(state, JSON.stringify({
      dev: { [FOLDER]: '', ...inFolder(files), 'app/mac/latest.json': 'other' },
      prod: OLD,
      ...(landing && { landing: inFolder(landing) }),
    }));
  put(FILES);
  const env = {
    ...process.env,
    PATH: `${join(root, 'bin')}:${dirname(process.execPath)}:${process.env.PATH}`,
    FAKE_S3: state,
    RETRY_MS: '1',
  };
  const run = (command, inputs = {}) => {
    const given = {
      dir, folder: FOLDER, 'source-bucket': 'dev', 'destination-bucket': 'prod',
      ...(command === 'ship' && { 'approved-files': approve(FILES) }), ...inputs, command,
    };
    const inputEnv = Object.fromEntries(
      Object.entries(given).map(([name, value]) => [`INPUT_${name.toUpperCase()}`, value]),
    );
    // Not spawnSync: the production site stand-in runs in this process.
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [ACTION], { env: { ...env, ...inputEnv } });
      let log = '';
      child.stdout.on('data', (d) => { log += d; });
      child.stderr.on('data', (d) => { log += d; });
      child.on('close', (code) => resolve({ code, log }));
    });
  };
  return {
    root, dir, env, put, run,
    file: (name) => join(dir, 'files', name),
    prod: () => JSON.parse(readFileSync(state, 'utf8')).prod,
    calls: () => readFileSync(`${state}.log`, 'utf8').trim().split('\n').map((l) => JSON.parse(l)),
  };
}

async function ok(promise) {
  const result = await promise;
  assert.equal(result.code, 0, result.log);
  return result;
}
async function refused(promise, why) {
  const result = await promise;
  assert.equal(result.code, 1, result.log);
  assert.match(result.log, why);
}

test('ships exactly the approved files, feeds last, with their headers, and deletes nothing', async (t) => {
  const w = world(t);
  await ok(w.run('take', { 'approved-files': approve(FILES) }));
  await ok(w.run('ship', { feeds: FEEDS }));
  assert.deepEqual(w.prod(), { ...OLD, ...inFolder(FILES) });
  const puts = w.calls().filter((a) => a[1] === 'put-object');
  assert.deepEqual(puts.map((a) => a[a.indexOf('--key') + 1]), [
    `${FOLDER}msi/App 1+2.msi`, `${FOLDER}stable/feed.json`, `${FOLDER}latest.json`,
  ]);
  for (const a of puts) {
    assert.equal(a[a.indexOf('--content-type') + 1], 'text/plain');
    assert.equal(a[a.indexOf('--cache-control') + 1], 'max-age=300');
    assert.equal(a[a.indexOf('--metadata') + 1], '{"build":"7"}');
  }
});

test('copies nothing if the development folder changed after the files were taken', async (t) => {
  for (const how of [{ 'approved-files': approve(FILES) }, { 'emergency-reason': 'EMERGENCY: down' }]) {
    const w = world(t);
    await ok(w.run('take', how));
    w.put({ ...FILES, 'latest.json': 'newer' });
    await refused(w.run('ship', { feeds: FEEDS }), /changed .*this attempt copied nothing: latest\.json was replaced/);
    w.put({ ...FILES, 'extra.json': 'x' });
    await refused(w.run('ship'), /changed .*this attempt copied nothing: extra\.json is extra/);
    const { 'latest.json': _, ...fewer } = FILES;
    w.put(fewer);
    await refused(w.run('ship'), /changed .*this attempt copied nothing: latest\.json is missing/);
    w.put(FILES);
    await refused(w.run('ship', { 'source-bucket': '' }), /source-bucket is not set/);
    assert.deepEqual(w.prod(), OLD);
    await ok(w.run('ship'));
    assert.deepEqual(w.prod(), { ...OLD, ...inFolder(FILES) });
  }
});

test('ships only what the ticket is approved for when it ships', async (t) => {
  const w = world(t);
  await ok(w.run('take', { 'approved-files': approve(FILES) }));
  const now = (files) => ({ 'approved-files': approve(files) });
  await refused(w.run('ship', { 'approved-files': '' }), /gave no files/);
  await refused(w.run('ship', now({ ...FILES, 'latest.json': 'other' })), /no longer approved for this latest\.json/);
  await refused(w.run('ship', now({ 'other.dmg': 'x' })), /no longer approved for these files: other\.dmg is missing/);
  assert.deepEqual(w.prod(), OLD);
  // The approval names the files as they were before the repo's script.
  writeFileSync(w.file('latest.json'), 'for production');
  await ok(w.run('changed'));
  await ok(w.run('ship', now(FILES)));
  assert.equal(w.prod()[`${FOLDER}latest.json`], 'for production');
});

test('the job that ships checks the approval itself, exactly as the first job does', () => {
  const ship = workflow.slice(workflow.indexOf('\n  ship:\n'));
  const check = (text) => text.match(/uses: \$\/actions\/check-ticket-approval\n +with:\n(?: {10}.+\n)+/)[0];
  assert.equal(check(ship), check(workflow));
  assert.ok(ship.indexOf('check-ticket-approval') < ship.indexOf('command: ship'));
  assert.match(ship, /approved-files: \$\{\{ steps\.still-approved\.outputs\.files \}\}/);
  assert.match(ship, /emergency-reason: \$\{\{ inputs\.emergency-reason \}\}\n {10}source-bucket/);
});

test('refuses a build that lands while the files download, in an emergency too', async (t) => {
  const w = world(t);
  w.put(FILES, { 'msi/App 1+2.msi': 'next build' });
  await refused(w.run('take', { 'emergency-reason': 'EMERGENCY: down' }), /get-object failed: .*PreconditionFailed/);
});

test('takes nothing that was not approved', async (t) => {
  const w = world(t);
  const approved = { 'approved-files': approve(FILES) };
  await refused(w.run('take'), /gave no files/);
  await refused(w.run('take', { 'approved-files': '[]' }), /gave no files/);
  await refused(w.run('take', { ...approved, folder: 'app/mac/' }), /another artifact.*is missing/);
  await refused(w.run('take', { ...approved, folder: 'app/none/' }), /has no files/);
  await refused(w.run('take', { ...approved, folder: '' }), /folder is not set/);
  await refused(w.run('take', { ...approved, folder: 'app/win' }), /ending with \//);
  w.put({ ...FILES, 'extra.json': 'x' });
  await refused(w.run('take', approved), /extra\.json is extra/);
  w.put({ ...FILES, 'latest.json': 'changed' });
  await refused(w.run('take', approved), /latest\.json is not the approved file/);
  w.put({ ...FILES, '../up.json': 'x' });
  await refused(w.run('take', { 'emergency-reason': 'EMERGENCY: down' }), /unusable file name/);
});

test('in an emergency it takes the files that are there', async (t) => {
  const w = world(t);
  const { log } = await ok(w.run('take', { 'emergency-reason': 'EMERGENCY: down' }));
  assert.match(log, /nothing was approved/);
  await ok(w.run('ship'));
  assert.deepEqual(w.prod(), { ...OLD, ...inFolder(FILES) });
});

test('ships what the script changed, and refuses a file it added or removed', async (t) => {
  const w = world(t);
  await ok(w.run('take', { 'approved-files': approve(FILES) }));
  writeFileSync(w.file('latest.json'), 'for production');
  // Changed, but not recorded as the script's work.
  await refused(w.run('ship'), /not the file that was checked/);
  assert.deepEqual(w.prod(), OLD);
  const { log } = await ok(w.run('changed'));
  assert.match(log, /^changed latest\.json: /m);
  assert.doesNotMatch(log, /changed stable/);
  await ok(w.run('ship', { feeds: FEEDS }));
  assert.equal(w.prod()[`${FOLDER}latest.json`], 'for production');

  writeFileSync(w.file('new.json'), 'x');
  await refused(w.run('changed'), /new\.json is extra/);
  rmSync(w.file('new.json'));
  rmSync(w.file('stable/feed.json'));
  await refused(w.run('changed'), /stable\/feed\.json is missing/);
});

test('a feed that matches no file copies nothing', async (t) => {
  const w = world(t);
  await ok(w.run('take', { 'approved-files': approve(FILES) }));
  await refused(w.run('ship', { feeds: '["latest.jsn"]' }), /no file matches the feed latest\.jsn/);
  assert.deepEqual(w.prod(), OLD);
  // What toJSON gives for an artifact without feeds.
  await ok(w.run('ship', { feeds: 'null' }));
});

test('checks that the production site serves every file that was copied', async (t) => {
  const w = world(t);
  await ok(w.run('take', { 'approved-files': approve(FILES) }));
  let served = inFolder(FILES);
  const server = createServer((request, response) => {
    const body = served[decodeURIComponent(request.url.slice(1))];
    response.writeHead(body === undefined ? 404 : 200).end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const site = `http://127.0.0.1:${server.address().port}/`;
  await ok(w.run('check', { site }));
  served = { ...inFolder(FILES), [`${FOLDER}latest.json`]: 'old' };
  await refused(w.run('check', { site }), /latest\.json serves .* was copied/);
  served = { [`${FOLDER}latest.json`]: 'pointer' };
  await refused(w.run('check', { site }), /returned HTTP 404/);
});

// ── the workflow's shell steps ───────────────────────────────────────────────

/** The `run: |` script of the step with this id. */
function stepScript(id) {
  const lines = workflow.split('\n');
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
const bash = (script, env) =>
  spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, ...env } });

test("the repo's script gets its environment, masked, and its failure stops the run", () => {
  const step = stepScript('script');
  const env = { SCRIPT_ENV: 'SIGN_USER=me\r\nSIGN_KEY=a=b c$d\n\nBLANK=\n', ARTIFACT_FILES: '/files' };
  const good = bash(step, {
    ...env,
    SCRIPT: 'printf "%s|" got "$SIGN_USER" "$SIGN_KEY" "$BLANK" "$ARTIFACT_FILES" "${SCRIPT_ENV-unset}"',
  });
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /got\|me\|a=b c\$d\|\|\/files\|unset\|$/);
  assert.match(good.stdout, /^::add-mask::me$/m);
  assert.match(good.stdout, /^::add-mask::a=b c\$d$/m);
  assert.doesNotMatch(good.stdout, /^::add-mask::$/m);
  assert.equal(bash(step, { SCRIPT_ENV: '', SCRIPT: 'exit 3' }).status, 3);
});

test('clears the CDN for the folder, and waits', (t) => {
  const w = world(t);
  const result = bash(stepScript('cdn'), { ...w.env, DISTRIBUTION: 'D1', FOLDER });
  assert.equal(result.status, 0, result.stderr);
  const [create, wait] = w.calls();
  assert.equal(create[create.indexOf('--paths') + 1], '/app/win/*');
  assert.deepEqual(wait.slice(0, 3), ['cloudfront', 'wait', 'invalidation-completed']);
  assert.equal(wait[wait.indexOf('--id') + 1], 'INV1');
});

test('both promotions name every outside action by its full commit', () => {
  for (const text of [workflow, read('.github/workflows/promote-repo.yml')]) {
    const outside = [...text.matchAll(/^\s*(?:- )?uses: +(\S+)/gm)]
      .map((m) => m[1]).filter((use) => !use.startsWith('$/'));
    assert.ok(outside.length > 0);
    for (const use of outside) assert.match(use, /@[0-9a-f]{40}$/);
  }
});

test('ship is told which folder to look at again', () => {
  const step = workflow.slice(workflow.indexOf('command: ship'), workflow.indexOf('id: cdn'));
  assert.match(step, /source-bucket: \$\{\{ inputs\.source-bucket \}\}/);
});

// ── the stub ─────────────────────────────────────────────────────────────────

const keysUnder = (text, header) => {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.trim() === header);
  const indent = lines[at].search(/\S/);
  const keys = [];
  let child = null;
  for (const l of lines.slice(at + 1)) {
    if (l.trim() === '' || l.trim().startsWith('#')) continue;
    const n = l.search(/\S/);
    if (n <= indent) break;
    child ??= n;
    if (n === child) keys.push(l.trim().split(':')[0]);
  }
  return keys;
};

test('the stub passes every input, and every secret but the optional script-env', () => {
  assert.deepEqual(keysUnder(stub, 'with:').sort(), keysUnder(workflow, 'inputs:').sort());
  assert.deepEqual(
    keysUnder(stub, 'secrets:').sort(),
    keysUnder(workflow, 'secrets:').filter((n) => n !== 'script-env').sort(),
  );
});

test('the stub runs in production only, from a form, and shows an emergency as the title', () => {
  assert.match(stub, /^\s+if: \$\{\{ vars\.VTX_INFRA_ENV == 'production' \}\}$/m);
  assert.deepEqual(keysUnder(stub, 'on:'), ['workflow_dispatch']);
  assert.deepEqual(keysUnder(stub, 'inputs:'), ['artifact', 'ticket', 'emergency-reason']);
  assert.match(stub, /^run-name: \$\{\{ inputs\.emergency-reason \|\| /m);
});

test("the stub's options are the names in its artifacts", () => {
  const options = [...stub.matchAll(/^ {20}- (.+)$/gm)].map((m) => m[1]);
  const json = stub.match(/^ {12}artifacts: \|\n((?: {16}.*\n)+)/m)[1];
  assert.deepEqual(options, Object.keys(JSON.parse(json)));
});
