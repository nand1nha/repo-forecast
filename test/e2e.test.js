import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { forecast } from '../src/forecast.js';
import { renderReport, safeJson } from '../src/report.js';

const CLI = fileURLToPath(new URL('../bin/repo-forecast.js', import.meta.url));

/** Build a small repository with a known history. */
function makeRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'rf-test-'));
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  const start = Date.UTC(2025, 0, 1) / 1000;
  let day = 0;
  const commit = (author, msg, files) => {
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), text);
    }
    git('add', '-A');
    const when = `${start + day++ * 86400} +0000`;
    execFileSync('git', ['-C', dir, 'commit', '-q', '-m', msg], {
      stdio: 'pipe',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: author,
        GIT_AUTHOR_EMAIL: `${author.toLowerCase()}@example.org`,
        GIT_COMMITTER_NAME: author,
        GIT_COMMITTER_EMAIL: `${author.toLowerCase()}@example.org`,
        GIT_AUTHOR_DATE: when,
        GIT_COMMITTER_DATE: when,
      },
    });
  };
  const nested = (n) => Array.from({ length: n }, (_, i) => '  '.repeat(i % 6) + `x${i}();`).join('\n');
  commit('Ana', 'init', {
    'src/core.js': "import { h } from './util.js';\n" + nested(40),
    'src/util.js': 'export const h = 1;\n',
    'src/ui/button.js': 'export default 1;\n',
    'README.md': '# demo\n',
  });
  for (let i = 0; i < 12; i++) {
    commit(i % 2 ? 'Ana' : 'Bruno', i % 3 ? `feat: step ${i}` : `fix: bug ${i}`, {
      'src/core.js': "import { h } from './util.js';\n" + nested(40 + i * 3),
      'src/ui/button.js': `export default ${i};\n`,
    });
  }
  git('mv', 'src/util.js', 'src/helpers.js');
  commit('Ana', 'rename util', { 'src/core.js': "import { h } from './helpers.js';\n" + nested(80) });
  commit('dependabot[bot]', 'bump deps', { 'package.json': '{}' });
  return dir;
}

test('forecast() analyses a real repository end to end', async () => {
  const dir = makeRepo();
  try {
    const data = await forecast(dir);
    assert.equal(data.totals.files, 3);
    assert.equal(data.totals.commits, 14, 'bot commit excluded');
    assert.equal(data.totals.authors, 2);
    assert.equal(data.files[0].path, 'src/core.js');
    const helpers = data.files.find((f) => f.path === 'src/helpers.js');
    assert.equal(helpers.revisions, 2, 'history follows the rename');
    assert.deepEqual(data.files[0].imports, ['src/helpers.js']);
    const pair = data.coupling.find((c) => c.a === 'src/core.js' && c.b === 'src/ui/button.js');
    assert.ok(pair && pair.hidden && !pair.sameDir);
    assert.equal(data.skill.skipped, true);
    assert.equal(data.timeline.commits.length, 52);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('renderReport embeds data safely in one self-contained file', () => {
  const data = { repo: { name: 'x</script><b>' } };
  assert.ok(!safeJson(data).includes('</script>'));
  const html = renderReport({ repo: { name: 'demo' }, files: [] });
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(!html.includes('/*__DATA__*/'));
  assert.ok(!html.includes('/*__SCRIPT__*/'));
  assert.ok(!/<script[^>]+src=/.test(html), 'no external scripts');
  assert.ok(!/<link[^>]+stylesheet/.test(html), 'no external styles');
});

test('CLI writes an HTML report and JSON', () => {
  const dir = makeRepo();
  try {
    const out = path.join(dir, 'report.html');
    const json = path.join(dir, 'data.json');
    const stdout = execFileSync('node', [CLI, dir, '-o', out, '--json', json], { encoding: 'utf8' });
    assert.match(stdout, /Storm warnings/);
    assert.match(stdout, /src\/core\.js/);
    assert.match(readFileSync(out, 'utf8'), /Repo Forecast/);
    assert.equal(JSON.parse(readFileSync(json, 'utf8')).totals.files, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI fails clearly outside a git repository', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rf-nogit-'));
  try {
    assert.throws(
      () => execFileSync('node', [CLI, dir], { stdio: 'pipe' }),
      (err) => /not inside a git repository/.test(String(err.stderr)),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
