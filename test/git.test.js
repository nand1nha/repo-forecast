import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followRenames, isBot, parseLog, parseNumstatPath, unifyAuthors } from '../src/git.js';

test('parseNumstatPath handles plain paths and both rename syntaxes', () => {
  assert.deepEqual(parseNumstatPath('src/a.js'), { from: null, to: 'src/a.js' });
  assert.deepEqual(parseNumstatPath('old.js => new.js'), { from: 'old.js', to: 'new.js' });
  assert.deepEqual(parseNumstatPath('src/{a => b}/c.js'), { from: 'src/a/c.js', to: 'src/b/c.js' });
  assert.deepEqual(parseNumstatPath('src/{ => lib}/c.js'), { from: 'src/c.js', to: 'src/lib/c.js' });
  assert.deepEqual(parseNumstatPath('src/{lib => }/c.js'), { from: 'src/lib/c.js', to: 'src/c.js' });
});

test('parseLog reads commits, numstat lines and binary files', () => {
  const lines = [
    '\u001eabc\t1700000000\tAda\tADA@x.io\tfix: crash on start',
    '3\t1\tsrc/a.js',
    '-\t-\tlogo.png',
    '',
    '\u001edef\t1690000000\tBob\tbob@x.io\tadd feature',
    '10\t0\tsrc/{a => b}.js',
  ];
  const commits = [...parseLog(lines)];
  assert.equal(commits.length, 2);
  assert.equal(commits[0].ts, 1700000000 * 1000);
  assert.equal(commits[0].email, 'ada@x.io');
  assert.equal(commits[0].subject, 'fix: crash on start');
  assert.deepEqual(commits[0].files[1], { path: 'logo.png', from: null, added: 0, deleted: 0, binary: true });
  assert.equal(commits[1].files[0].path, 'src/b.js');
  assert.equal(commits[1].files[0].from, 'src/a.js');
});

test('followRenames maps older commits onto the current file name', () => {
  const commits = [
    { files: [{ path: 'c.js', from: null }] },
    { files: [{ path: 'c.js', from: 'b.js' }] },
    { files: [{ path: 'b.js', from: null }] },
    { files: [{ path: 'b.js', from: 'a.js' }] },
    { files: [{ path: 'a.js', from: null }] },
  ];
  followRenames(commits);
  assert.deepEqual(
    commits.map((c) => c.files[0].path),
    ['c.js', 'c.js', 'c.js', 'c.js', 'c.js'],
  );
});

test('unifyAuthors merges case variants and shared emails', () => {
  const commits = [
    { author: 'TJ Holowaychuk', email: 'tj@x.io' },
    { author: 'TJ Holowaychuk', email: 'tj@x.io' },
    { author: 'Tj Holowaychuk', email: 'other@x.io' },
    { author: 'tjh', email: 'tj@x.io' },
    { author: 'Someone', email: 'noreply@github.com' },
    { author: 'Else', email: 'noreply@github.com' },
  ];
  unifyAuthors(commits);
  assert.deepEqual(
    commits.map((c) => c.author),
    ['TJ Holowaychuk', 'TJ Holowaychuk', 'TJ Holowaychuk', 'TJ Holowaychuk', 'Someone', 'Else'],
  );
});

test('isBot recognises automation accounts', () => {
  assert.ok(isBot('dependabot[bot]'));
  assert.ok(isBot('renovate[bot]'));
  assert.ok(isBot('github-actions'));
  assert.ok(!isBot('Renata Silva'));
});
