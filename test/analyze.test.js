import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeSources,
  extractImports,
  indentationComplexity,
  isSource,
  isTestFile,
  resolveImport,
} from '../src/analyze.js';

test('indentationComplexity sums logical indent levels and ignores blanks/comments', () => {
  const code = ['function f(x) {', '  if (x) {', '    return 1;', '  }', '', '  // note', '  return 2;', '}'].join('\n');
  const c = indentationComplexity(code);
  assert.equal(c.loc, 6);
  assert.equal(c.total, 0 + 1 + 2 + 1 + 1 + 0);
  assert.equal(c.max, 2);
});

test('indentationComplexity detects 4-space and tab indentation', () => {
  assert.equal(indentationComplexity('a:\n    b\n        c\n').total, 3);
  assert.equal(indentationComplexity('a\n\tb\n\t\tc\n').total, 3);
});

test('isSource skips vendored, minified, lock and test files', () => {
  assert.ok(isSource('src/app.ts'));
  assert.ok(!isSource('node_modules/x/index.js'));
  assert.ok(!isSource('dist/app.min.js'));
  assert.ok(!isSource('package-lock.json'));
  assert.ok(!isSource('README.md'));
  assert.ok(!isSource('src/app.test.ts'));
  assert.ok(isSource('src/app.test.ts', 0, { includeTests: true }));
  assert.ok(!isSource('src/huge.js', 5 * 1024 * 1024));
});

test('isTestFile covers common conventions', () => {
  for (const f of ['test/a.js', 'src/__tests__/a.ts', 'a.spec.ts', 'tests/test_x.py', 'pkg/x_test.go', 'FooTest.java', 'types.test-d.tsx'])
    assert.ok(isTestFile(f), f);
  assert.ok(!isTestFile('src/contest.js'));
});

test('extractImports finds ES, CommonJS, dynamic and Python imports', () => {
  const js = `import a from './a';\nimport { b } from "../b.js";\nexport * from './c';\nconst d = require('./d');\nconst e = await import('./e');\nimport 'side-effect';`;
  assert.deepEqual(extractImports('src/x.js', js), ['./a', '../b.js', './c', './d', './e', 'side-effect']);
  const py = 'from .models import User\nimport os, pkg.util\nfrom . import views\n';
  assert.deepEqual(extractImports('app/x.py', py).sort(), ['.', '.models', 'os', 'pkg.util'].sort());
});

test('resolveImport maps specifiers to repository files', () => {
  const files = new Set(['src/a.ts', 'src/lib/index.js', 'src/b.js', 'app/models.py', 'app/__init__.py', 'pkg/util.py']);
  assert.equal(resolveImport('src/x.ts', './a', files), 'src/a.ts');
  assert.equal(resolveImport('src/x.ts', './a.js', files), 'src/a.ts');
  assert.equal(resolveImport('src/x.ts', './lib', files), 'src/lib/index.js');
  assert.equal(resolveImport('src/x.ts', 'react', files), null);
  assert.equal(resolveImport('app/views.py', '.models', files), 'app/models.py');
  assert.equal(resolveImport('app/views.py', '.', files), 'app/__init__.py');
  assert.equal(resolveImport('app/views.py', 'pkg.util', files), 'pkg/util.py');
});

test('analyzeSources links imports between files', () => {
  const out = analyzeSources([
    { path: 'a.js', text: "import b from './b';\nexport default 1;" },
    { path: 'b.js', text: 'export default 2;' },
  ]);
  assert.deepEqual(out.get('a.js').imports, ['b.js']);
  assert.equal(out.get('a.js').language, 'JavaScript');
});
