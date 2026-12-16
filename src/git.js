// Reading history and file contents out of a git repository.
// Everything goes through the `git` binary, so there are no native deps.
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';

const COMMIT_MARK = '\u001e'; // record separator: cannot appear in a path or numstat line

export function git(repo, args, opts = {}) {
  return execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 512,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...opts,
  });
}

export function isGitRepo(repo) {
  try {
    git(repo, ['rev-parse', '--git-dir']);
    return true;
  } catch {
    return false;
  }
}

export function hasCommits(repo) {
  try {
    git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
    return true;
  } catch {
    return false;
  }
}

export function repoRoot(repo) {
  if (git(repo, ['rev-parse', '--is-bare-repository']).trim() === 'true') return repo;
  return git(repo, ['rev-parse', '--show-toplevel']).trim();
}

export function headInfo(repo) {
  const out = git(repo, ['log', '-1', '--format=%H%x09%ct']).trim();
  const [sha, ts] = out.split('\t');
  return { sha, ts: Number(ts) * 1000 };
}

/**
 * Expand a numstat path that may describe a rename:
 *   "a/b.js"                 -> { from: null, to: "a/b.js" }
 *   "old.js => new.js"       -> { from: "old.js", to: "new.js" }
 *   "src/{a => b}/c.js"      -> { from: "src/a/c.js", to: "src/b/c.js" }
 *   "src/{ => lib}/c.js"     -> { from: "src/c.js", to: "src/lib/c.js" }
 */
export function parseNumstatPath(raw) {
  const brace = raw.match(/^(.*)\{(.*) => (.*)\}(.*)$/);
  if (brace) {
    const [, pre, a, b, post] = brace;
    const join = (mid) => (pre + mid + post).replace(/\/\/+/g, '/');
    return { from: join(a), to: join(b) };
  }
  const arrow = raw.indexOf(' => ');
  if (arrow !== -1) return { from: raw.slice(0, arrow), to: raw.slice(arrow + 4) };
  return { from: null, to: raw };
}

/**
 * Parse the output of our `git log` format into commit objects. Exported for tests.
 * @param {Iterable<string>} lines
 */
export function* parseLog(lines) {
  let current = null;
  for (const line of lines) {
    if (line.startsWith(COMMIT_MARK)) {
      if (current) yield current;
      const [sha, ts, name, email, ...subject] = line.slice(1).split('\t');
      current = {
        sha,
        ts: Number(ts) * 1000,
        author: name,
        email: (email || '').toLowerCase(),
        subject: subject.join('\t'),
        files: [],
      };
      continue;
    }
    if (!current || !line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const [add, del, ...rest] = parts;
    const { from, to } = parseNumstatPath(rest.join('\t'));
    current.files.push({
      path: to,
      from,
      added: add === '-' ? 0 : Number(add),
      deleted: del === '-' ? 0 : Number(del),
      binary: add === '-',
    });
  }
  if (current) yield current;
}

/**
 * Stream all non-merge commits (newest first) with per-file line stats.
 * @returns {Promise<object[]>}
 */
export function readCommits(repo, { since } = {}) {
  const args = [
    '-C',
    repo,
    '-c',
    'core.quotepath=off',
    'log',
    '--no-merges',
    '--numstat',
    '-M',
    `--format=${COMMIT_MARK}%H%x09%ct%x09%aN%x09%aE%x09%s`,
  ];
  if (since) args.push(`--since=${since}`);
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const lines = [];
    let stderr = '';
    rl.on('line', (l) => lines.push(l));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        // An empty repository has no HEAD yet; treat that as "no history".
        if (/does not have any commits/.test(stderr)) return resolve([]);
        return reject(new Error(`git log failed: ${stderr.trim()}`));
      }
      resolve([...parseLog(lines)]);
    });
  });
}

const BOT_RE = /\[bot\]|^(dependabot|renovate|github-actions|greenkeeper|snyk-bot|semantic-release-bot)\b/i;

/** Commits by automation (dependency bumps etc.) say nothing about human code knowledge. */
export function isBot(author) {
  return BOT_RE.test(author || '');
}

/**
 * Merge author identities that differ only in spelling/case or share an
 * email address, and use the most common spelling as the display name.
 * Mutates and returns the commits.
 */
export function unifyAuthors(commits) {
  const parent = new Map();
  const find = (k) => {
    while (parent.get(k) !== k) {
      parent.set(k, parent.get(parent.get(k)));
      k = parent.get(k);
    }
    return k;
  };
  const add = (k) => parent.has(k) || parent.set(k, k);
  const union = (a, b) => {
    add(a);
    add(b);
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  const nameKey = (n) => 'n:' + n.toLowerCase().replace(/\s+/g, ' ').trim();
  for (const c of commits) {
    const n = nameKey(c.author);
    add(n);
    // Generic addresses are shared by many people, so do not merge on them.
    if (c.email && !/noreply|no-reply|users\.noreply|localhost|example\.com/.test(c.email) && c.email.includes('@'))
      union(n, 'e:' + c.email);
  }
  const spellings = new Map();
  for (const c of commits) {
    const root = find(nameKey(c.author));
    const counts = spellings.get(root) || new Map();
    counts.set(c.author, (counts.get(c.author) || 0) + 1);
    spellings.set(root, counts);
  }
  const display = new Map();
  for (const [root, counts] of spellings) {
    display.set(root, [...counts].sort((a, b) => b[1] - a[1])[0][0]);
  }
  for (const c of commits) c.author = display.get(find(nameKey(c.author)));
  return commits;
}

/**
 * Follow renames so that each commit refers to the file's *current* name.
 * Commits must be newest first. Mutates and returns the commits.
 */
export function followRenames(commits) {
  const alias = new Map(); // old name -> current name
  const resolve = (p) => {
    let seen = 0;
    while (alias.has(p) && seen++ < 50) p = alias.get(p);
    return p;
  };
  for (const commit of commits) {
    for (const f of commit.files) {
      f.path = resolve(f.path);
      if (f.from && f.from !== f.path && !alias.has(f.from)) alias.set(f.from, f.path);
    }
  }
  return commits;
}

/** List files tracked at a given revision (default HEAD) with their blob ids. */
export function listTree(repo, rev = 'HEAD') {
  const out = git(repo, ['-c', 'core.quotepath=off', 'ls-tree', '-r', '-l', '--full-tree', rev]);
  const files = [];
  for (const line of out.split('\n')) {
    if (!line) continue;
    const tab = line.indexOf('\t');
    const [, type, blob, size] = line.slice(0, tab).split(/\s+/);
    if (type !== 'blob') continue;
    files.push({ path: line.slice(tab + 1), blob, size: size === '-' ? 0 : Number(size) });
  }
  return files;
}

/**
 * Read many blobs with a single `git cat-file --batch` process.
 * @param {string[]} blobs
 * @returns {Promise<Map<string, Buffer>>}
 */
export function readBlobs(repo, blobs) {
  return new Promise((resolve, reject) => {
    const result = new Map();
    if (!blobs.length) return resolve(result);
    const child = spawn('git', ['-C', repo, 'cat-file', '--batch'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let buf = Buffer.alloc(0);
    let current = null; // { id, size }
    child.stdout.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (!current) {
          const nl = buf.indexOf(10);
          if (nl === -1) return;
          const header = buf.subarray(0, nl).toString();
          buf = buf.subarray(nl + 1);
          const [id, type, size] = header.split(' ');
          if (type === 'missing' || size === undefined) continue;
          current = { id, size: Number(size) };
        }
        if (buf.length < current.size + 1) return;
        result.set(current.id, buf.subarray(0, current.size));
        buf = buf.subarray(current.size + 1);
        current = null;
      }
    });
    child.on('error', reject);
    child.on('close', () => resolve(result));
    child.stdin.on('error', () => {});
    child.stdin.end(blobs.join('\n') + '\n');
  });
}

/** Newest commit at or before `ts` (ms). */
export function commitAt(repo, ts) {
  const out = git(repo, [
    'rev-list',
    '-1',
    '--first-parent',
    `--before=${Math.floor(ts / 1000)}`,
    'HEAD',
  ]).trim();
  return out || null;
}
