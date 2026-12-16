// Static, language-agnostic code metrics: size, indentation complexity, imports.
import path from 'node:path';

const LANGUAGES = {
  '.js': 'JavaScript',
  '.mjs': 'JavaScript',
  '.cjs': 'JavaScript',
  '.jsx': 'JavaScript',
  '.ts': 'TypeScript',
  '.tsx': 'TypeScript',
  '.mts': 'TypeScript',
  '.py': 'Python',
  '.rb': 'Ruby',
  '.go': 'Go',
  '.rs': 'Rust',
  '.java': 'Java',
  '.kt': 'Kotlin',
  '.swift': 'Swift',
  '.c': 'C',
  '.h': 'C',
  '.cc': 'C++',
  '.cpp': 'C++',
  '.hpp': 'C++',
  '.cs': 'C#',
  '.php': 'PHP',
  '.scala': 'Scala',
  '.vue': 'Vue',
  '.svelte': 'Svelte',
  '.dart': 'Dart',
  '.ex': 'Elixir',
  '.exs': 'Elixir',
  '.lua': 'Lua',
  '.sh': 'Shell',
  '.css': 'CSS',
  '.scss': 'CSS',
  '.html': 'HTML',
  '.sql': 'SQL',
};

const IGNORED_DIRS =
  /(^|\/)(node_modules|vendor|third_party|dist|build|out|coverage|\.git|\.next|__pycache__|target|bower_components)(\/|$)/;
const IGNORED_FILES =
  /(\.min\.(js|css)$|\.map$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|go\.sum|composer\.lock)$)/;

export const MAX_FILE_BYTES = 1024 * 1024;

const TEST_FILE =
  /(^|\/)(tests?|__tests__|spec|specs|testing|e2e)\/|\.(test|spec)(-d)?\.[a-z]+$|(^|\/)test_[^/]*\.py$|_test\.(py|go|rb)$|Tests?\.(java|kt|cs)$/;

/** Is this a test file? Tests are excluded from the forecast by default. */
export function isTestFile(file) {
  return TEST_FILE.test(file);
}

export function languageOf(file) {
  return LANGUAGES[path.extname(file).toLowerCase()] ?? null;
}

/** Should this path be analysed as source code? */
export function isSource(file, size = 0, { includeTests = false } = {}) {
  if (IGNORED_DIRS.test(file) || IGNORED_FILES.test(file)) return false;
  if (!includeTests && isTestFile(file)) return false;
  if (size > MAX_FILE_BYTES) return false;
  return languageOf(file) !== null;
}

export function looksBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

/**
 * Indentation-based complexity (as popularised by Adam Tornhill's
 * "Your Code as a Crime Scene"): nested code is indented code, so the sum of
 * logical indentation levels is a cheap, language-neutral proxy for
 * cyclomatic complexity that correlates well with it in practice.
 */
export function indentationComplexity(text) {
  const lines = text.split(/\r?\n/);
  const indents = [];
  let loc = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    const trimmed = line.trim();
    // Skip lines that are obviously comments.
    if (/^(\/\/|#(?!include|define|if|endif)|\*|\/\*|--)/.test(trimmed)) continue;
    loc += 1;
    const lead = line.match(/^[ \t]*/)[0];
    const tabs = (lead.match(/\t/g) || []).length;
    const spaces = lead.length - tabs;
    indents.push({ tabs, spaces });
  }
  // Guess the indentation unit from the most common positive step between lines.
  const steps = new Map();
  for (let i = 1; i < indents.length; i++) {
    const d = indents[i].spaces - indents[i - 1].spaces;
    if (d > 0 && d <= 8) steps.set(d, (steps.get(d) || 0) + 1);
  }
  let unit = 4;
  let best = 0;
  for (const [step, count] of steps) {
    if (count > best || (count === best && step < unit)) {
      unit = step;
      best = count;
    }
  }
  let total = 0;
  let max = 0;
  for (const { tabs, spaces } of indents) {
    const level = tabs + Math.floor(spaces / unit);
    total += level;
    if (level > max) max = level;
  }
  return { loc, total, mean: loc ? total / loc : 0, max };
}

const JS_IMPORT =
  /(?:import\s+(?:[\w*{}\s,]+\s+from\s+)?|export\s+[\w*{}\s,]+\s+from\s+|require\s*\(\s*|import\s*\(\s*)['"]([^'"]+)['"]/g;
const PY_FROM = /^\s*from\s+([.\w]+)\s+import\b/gm;
const PY_IMPORT = /^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)/gm;

/** Raw import specifiers found in a file. */
export function extractImports(file, text) {
  const lang = languageOf(file);
  const specs = new Set();
  if (lang === 'JavaScript' || lang === 'TypeScript' || lang === 'Vue' || lang === 'Svelte') {
    for (const m of text.matchAll(JS_IMPORT)) specs.add(m[1]);
  } else if (lang === 'Python') {
    for (const m of text.matchAll(PY_FROM)) specs.add(m[1]);
    for (const m of text.matchAll(PY_IMPORT))
      for (const mod of m[1].split(',')) specs.add(mod.trim());
  }
  return [...specs];
}

const JS_EXTS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.vue', '.svelte'];

/**
 * Resolve an import specifier to a file in the repo, or null for packages.
 * @param {string} from   importing file (repo-relative)
 * @param {string} spec
 * @param {Set<string>} files repo-relative files
 */
export function resolveImport(from, spec, files) {
  const lang = languageOf(from);
  if (lang === 'Python') {
    let base;
    if (spec.startsWith('.')) {
      const dots = spec.match(/^\.+/)[0].length;
      let dir = path.posix.dirname(from);
      for (let i = 1; i < dots; i++) dir = path.posix.dirname(dir);
      const rest = spec.slice(dots).replace(/\./g, '/');
      base = rest ? path.posix.join(dir, rest) : dir;
    } else {
      base = spec.replace(/\./g, '/');
    }
    for (const cand of [`${base}.py`, `${base}/__init__.py`]) {
      const c = path.posix.normalize(cand);
      if (files.has(c)) return c;
    }
    // Absolute imports often live under src/ or the package root.
    if (!spec.startsWith('.')) {
      for (const f of files) {
        if (f.endsWith(`/${base}.py`) || f.endsWith(`/${base}/__init__.py`)) return f;
      }
    }
    return null;
  }
  if (!spec.startsWith('.') && !spec.startsWith('/')) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  const stripped = base.replace(/\.(js|jsx|mjs|cjs)$/, '');
  for (const b of new Set([base, stripped])) {
    for (const ext of JS_EXTS) if (files.has(b + ext)) return b + ext;
    for (const ext of JS_EXTS.slice(1)) if (files.has(`${b}/index${ext}`)) return `${b}/index${ext}`;
  }
  return null;
}

/**
 * Analyse file contents.
 * @param {{path: string, text: string}[]} sources
 * @returns {Map<string, {language, loc, complexity, meanIndent, maxIndent, imports: string[]}>}
 */
export function analyzeSources(sources) {
  const files = new Set(sources.map((s) => s.path));
  const out = new Map();
  for (const { path: file, text } of sources) {
    const c = indentationComplexity(text);
    const imports = [];
    for (const spec of extractImports(file, text)) {
      const target = resolveImport(file, spec, files);
      if (target && target !== file) imports.push(target);
    }
    out.set(file, {
      language: languageOf(file),
      loc: c.loc,
      complexity: c.total,
      meanIndent: c.mean,
      maxIndent: c.max,
      imports: [...new Set(imports)],
    });
  }
  return out;
}
