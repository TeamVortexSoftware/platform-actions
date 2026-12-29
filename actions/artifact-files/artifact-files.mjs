// The file steps of the promote-artifact workflow; action.yml says what each
// command does. Node builtins only, so the action needs no install.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const input = (name) => (process.env[`INPUT_${name.toUpperCase()}`] ?? '').trim();

function required(name) {
  const value = input(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** The AWS CLI's option for each HTTP header kept, and its name in S3's answer. */
const HEADERS = {
  '--content-type': 'ContentType',
  '--cache-control': 'CacheControl',
  '--content-disposition': 'ContentDisposition',
  '--content-encoding': 'ContentEncoding',
  '--content-language': 'ContentLanguage',
};

function aws(...args) {
  const result = spawnSync('aws', [...args, '--output', 'json'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw new Error(`cannot run the AWS CLI: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`aws ${args.slice(0, 2).join(' ')} failed: ${result.stderr.trim()}`);
  }
  return result.stdout.trim() === '' ? {} : JSON.parse(result.stdout);
}

const sha256 = (body) => createHash('sha256').update(body).digest('hex');

/** A name that stays inside the folder, in S3 and as a local path. */
const isSafe = (file) =>
  typeof file === 'string' &&
  /^[^\\\p{Cc}]+$/u.test(file) &&
  file.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

/** Refuse unless both lists name the same files. */
function sameNames(expected, actual, what) {
  const wrong = [
    ...expected.filter((file) => !actual.includes(file)).map((file) => `${file} is missing`),
    ...actual.filter((file) => !expected.includes(file)).map((file) => `${file} is extra`),
  ];
  if (wrong.length > 0) throw new Error(`${what}: ${wrong.join('; ')}`);
}

const pathOf = (file) => join(required('dir'), 'files', file);
const listPath = () => join(required('dir'), 'files.json');
const readList = () => JSON.parse(readFileSync(listPath(), 'utf8'));
const writeList = (files) => writeFileSync(listPath(), `${JSON.stringify(files, null, 2)}\n`);

/** The folder now: a Map of file to ETag, which S3 changes with the content. */
function listFolder(bucket, folder) {
  const { Contents: contents = [] } = aws(
    's3api', 'list-objects-v2', '--bucket', bucket, '--prefix', folder,
  );
  const files = new Map();
  for (const { Key: key, ETag: etag } of contents) {
    const file = key.slice(folder.length);
    if (file === '' || file.endsWith('/')) continue;
    if (!isSafe(file)) throw new Error(`unusable file name: ${JSON.stringify(file)}`);
    if (!etag) throw new Error(`S3 gave no ETag for ${file}`);
    files.set(file, etag);
  }
  return files;
}

/** The files the check approved, as a Map of file to SHA-256; null in an emergency. */
function approvedFiles() {
  if (input('emergency-reason')) return null;
  const text = input('approved-files');
  if (!text) throw new Error('the approval check gave no files: the ticket does not name an artifact');
  const approved = new Map(JSON.parse(text).map(({ file, sha256: sum }) => [file, sum]));
  if (approved.size === 0) throw new Error('the approval check gave no files');
  return approved;
}

function take() {
  const folder = required('folder');
  const bucket = required('source-bucket');
  const approved = approvedFiles();
  const listed = listFolder(bucket, folder);
  const names = [...listed.keys()];
  if (names.length === 0) throw new Error(`${folder} has no files on the development download site`);
  if (approved) {
    sameNames(
      [...approved.keys()], names,
      `${folder} does not hold the approved files. The ticket is for another artifact, or the folder changed`,
    );
  }
  const files = [...listed].map(([file, etag]) => {
    mkdirSync(dirname(pathOf(file)), { recursive: true });
    // --if-match: S3 refuses a file that was replaced after the listing.
    const object = aws(
      's3api', 'get-object', '--bucket', bucket, '--if-match', etag,
      '--key', `${folder}${file}`, pathOf(file),
    );
    const sum = sha256(readFileSync(pathOf(file)));
    if (approved && approved.get(file) !== sum) {
      throw new Error(`${file} is not the approved file: it is ${sum}, and ${approved.get(file)} was approved`);
    }
    const headers = Object.entries(HEADERS)
      .filter(([, name]) => object[name])
      .flatMap(([option, name]) => [option, object[name]]);
    return { file, sha256: sum, taken: sum, etag, headers, metadata: object.Metadata ?? {} };
  });
  writeList(files);
  console.log(approved ? 'The approved files:' : 'EMERGENCY, nothing was approved. The files there now:');
  for (const { file, sha256: sum } of files) console.log(`  ${sum}  ${file}`);
}

function changed() {
  const files = readList();
  const root = join(required('dir'), 'files');
  const names = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'));
  sameNames(files.map(({ file }) => file), names, "the repo's script may change files, not add or remove them");
  for (const entry of files) {
    const sum = sha256(readFileSync(pathOf(entry.file)));
    if (sum !== entry.sha256) console.log(`changed ${entry.file}: ${entry.sha256} -> ${sum}`);
    entry.sha256 = sum;
  }
  writeList(files);
}

/** Every other file first, then the feeds in the order given. */
function feedsLast(files, feeds) {
  const rank = new Map();
  feeds.forEach((feed, index) => {
    const pattern = new RegExp(
      `^${feed.split('*').map((text) => RegExp.escape(text)).join('.*')}$`, 's',
    );
    const matches = files.filter(({ file }) => pattern.test(file));
    if (matches.length === 0) throw new Error(`no file matches the feed ${feed}`);
    for (const { file } of matches) rank.set(file, index);
  });
  return files.toSorted((a, b) => (rank.get(a.file) ?? -1) - (rank.get(b.file) ?? -1));
}

/** Refuse if the development folder is not as `take` found it. */
function sameFolder(files, bucket, folder) {
  const now = listFolder(bucket, folder);
  const what = `${folder} changed on the development download site during this run, so this attempt copied nothing`;
  sameNames(files.map(({ file }) => file), [...now.keys()], what);
  const replaced = files.filter(({ file, etag }) => now.get(file) !== etag);
  if (replaced.length > 0) {
    throw new Error(`${what}: ${replaced.map(({ file }) => `${file} was replaced`).join('; ')}`);
  }
}

function ship() {
  const folder = required('folder');
  const bucket = required('destination-bucket');
  const files = feedsLast(readList(), JSON.parse(input('feeds') || 'null') ?? []);
  for (const { file, sha256: sum } of files) {
    if (sha256(readFileSync(pathOf(file))) !== sum) throw new Error(`${file} is not the file that was checked`);
  }
  // The approval as it is now, against the files as they were before the script.
  const approved = approvedFiles();
  if (approved) {
    sameNames([...approved.keys()], files.map(({ file }) => file), 'the ticket is no longer approved for these files');
    for (const { file, taken } of files) {
      if (approved.get(file) !== taken) throw new Error(`the ticket is no longer approved for this ${file}`);
    }
  }
  sameFolder(files, required('source-bucket'), folder);
  for (const { file, headers, metadata } of files) {
    aws(
      's3api', 'put-object', '--bucket', bucket, '--key', `${folder}${file}`, '--body', pathOf(file),
      ...headers,
      ...(Object.keys(metadata).length > 0 ? ['--metadata', JSON.stringify(metadata)] : []),
    );
    console.log(`copied ${folder}${file}`);
  }
}

async function check() {
  const site = required('site').replace(/\/+$/, '');
  const folder = required('folder');
  for (const { file, sha256: sum } of readList()) {
    const url = `${site}/${`${folder}${file}`.split('/').map(encodeURIComponent).join('/')}`;
    let problem;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (attempt > 0) await sleep(Number(process.env.RETRY_MS ?? 5000));
      try {
        const response = await fetch(url);
        const served = sha256(Buffer.from(await response.arrayBuffer()));
        if (response.status !== 200) problem = `returned HTTP ${response.status}`;
        else problem = served === sum ? null : `serves ${served}, and ${sum} was copied`;
      } catch (error) {
        problem = `could not be read: ${error.cause?.message ?? error.message}`;
      }
      if (!problem) break;
    }
    if (problem) throw new Error(`${url} ${problem}`);
    console.log(`ok ${url}`);
  }
}

try {
  const command = { take, changed, ship, check }[input('command')];
  if (!command) throw new Error(`unknown command: ${input('command')}`);
  const folder = required('folder');
  if (!folder.endsWith('/') || !isSafe(folder.slice(0, -1))) {
    throw new Error(`folder must be a path ending with /: ${folder}`);
  }
  await command();
} catch (error) {
  console.log(`::error::${error.message.replaceAll('\n', ' ')}`);
  process.exitCode = 1;
}
