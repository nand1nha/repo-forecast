import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  auc,
  busFactor,
  decay,
  evaluateForecast,
  explain,
  fileHistory,
  isFixCommit,
  ownership,
  percentileRanks,
  scoreFiles,
  temporalCoupling,
  weatherFor,
} from '../src/metrics.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1);

test('isFixCommit recognises fixes but not docs or typo commits', () => {
  for (const s of ['fix: crash when empty', 'fix(router): handle 404', 'Fixes #12', 'hotfix login', 'Bugfix for parser', 'repair broken build'])
    assert.ok(isFixCommit(s), s);
  for (const s of ['add dark mode', 'fix typo in README', 'docs: fix link', 'prefix names', 'refactor fixtures'])
    assert.ok(!isFixCommit(s), s);
});

test('decay halves every half-life', () => {
  assert.equal(decay(0, 180), 1);
  assert.ok(Math.abs(decay(180 * DAY, 180) - 0.5) < 1e-9);
});

test('percentileRanks: ties share a rank and zeros stay zero', () => {
  assert.deepEqual(percentileRanks([0, 5, 5, 10]), [0, 0.5, 0.5, 1]);
  assert.deepEqual(percentileRanks([3]), [1]);
});

test('ownership and busFactor', () => {
  const o = ownership(
    new Map([
      ['a', { commits: 3, lines: 90 }],
      ['b', { commits: 1, lines: 10 }],
    ]),
  );
  assert.equal(o.mainAuthor, 'a');
  assert.equal(o.share, 0.9);
  assert.equal(busFactor([90, 10]), 1);
  assert.equal(busFactor([30, 30, 30, 10]), 2);
  assert.equal(busFactor([]), 0);
});

test('weatherFor maps risk to the scale', () => {
  assert.equal(weatherFor(95).id, 'storm');
  assert.equal(weatherFor(65).id, 'rain');
  assert.equal(weatherFor(45).id, 'cloudy');
  assert.equal(weatherFor(25).id, 'fair');
  assert.equal(weatherFor(5).id, 'sunny');
});

function sample() {
  const commits = [];
  // hot.js: changes every week, many fixes, many authors. calm.js: once.
  for (let i = 0; i < 30; i++) {
    commits.push({
      ts: NOW - i * 7 * DAY,
      author: `dev${i % 5}`,
      subject: i % 3 === 0 ? 'fix: edge case' : 'feat: more',
      files: [
        { path: 'hot.js', added: 10, deleted: 5 },
        ...(i % 2 === 0 ? [{ path: 'twin.js', added: 2, deleted: 1 }] : []),
      ],
    });
  }
  commits.push({ ts: NOW - 400 * DAY, author: 'dev0', subject: 'init', files: [{ path: 'calm.js', added: 50, deleted: 0 }] });
  const statics = new Map([
    ['hot.js', { language: 'JavaScript', loc: 400, complexity: 900, meanIndent: 2.2, maxIndent: 8, imports: [] }],
    ['twin.js', { language: 'JavaScript', loc: 60, complexity: 60, meanIndent: 1, maxIndent: 3, imports: [] }],
    ['calm.js', { language: 'JavaScript', loc: 50, complexity: 20, meanIndent: 0.4, maxIndent: 2, imports: [] }],
  ]);
  return { commits, statics };
}

test('scoreFiles ranks a complex, churning, often-fixed file first', () => {
  const { commits, statics } = sample();
  const history = fileHistory(commits, new Set(statics.keys()), { now: NOW });
  assert.equal(history.get('hot.js').revisions, 30);
  assert.equal(history.get('hot.js').fixes, 10);
  assert.equal(history.get('calm.js').revisions, 1);
  const scored = scoreFiles(history, statics);
  assert.deepEqual(
    scored.map((f) => f.path),
    ['hot.js', 'twin.js', 'calm.js'],
  );
  assert.ok(scored[0].risk >= 80, `risk ${scored[0].risk}`);
  assert.ok(scored[2].risk < 20, `risk ${scored[2].risk}`);
  const reasons = explain(scored[0], scored.length);
  assert.ok(reasons.some((r) => r.startsWith('Changes a lot')));
  assert.ok(reasons.some((r) => r.includes('bug-fix')));
});

test('temporalCoupling finds files that change together and flags hidden links', () => {
  const { commits, statics } = sample();
  const files = new Set(statics.keys());
  const hidden = temporalCoupling(commits, files, new Map());
  assert.equal(hidden.length, 1);
  assert.equal(hidden[0].shared, 15);
  assert.equal(hidden[0].hidden, true);
  const linked = temporalCoupling(commits, files, new Map([['hot.js', ['twin.js']]]));
  assert.equal(linked[0].hidden, false);
});

test('auc: perfect, inverted and coin-flip rankings', () => {
  assert.equal(auc([4, 3, 2, 1], [true, true, false, false]), 1);
  assert.equal(auc([1, 2, 3, 4], [true, true, false, false]), 0);
  assert.equal(auc([1, 1, 1, 1], [true, false, true, false]), 0.5);
  assert.equal(auc([1, 2], [true, true]), null);
});

test('evaluateForecast reports precision, lift and capture', () => {
  const scored = Array.from({ length: 100 }, (_, i) => ({ path: `f${i}`, risk: 100 - i, loc: 10 }));
  const future = new Map([
    ['f0', 3],
    ['f1', 1],
    ['f50', 1],
  ]);
  const r = evaluateForecast(scored, future);
  assert.equal(r.topK, 5);
  assert.equal(r.hits, 2);
  assert.equal(r.precision, 0.4);
  assert.ok(Math.abs(r.baseRate - 0.03) < 1e-9);
  assert.ok(Math.abs(r.lift - 0.4 / 0.03) < 1e-9);
  assert.equal(r.top20Capture, 0.8);
});
