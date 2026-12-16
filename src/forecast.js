// Orchestrates git reading, static analysis and scoring into one report object.
import path from 'node:path';
import {
  commitAt,
  followRenames,
  headInfo,
  listTree,
  readBlobs,
  readCommits,
  isBot,
  unifyAuthors,
  repoRoot,
} from './git.js';
import { analyzeSources, isSource, looksBinary } from './analyze.js';
import {
  evaluateForecast,
  explain,
  fileHistory,
  isFixCommit,
  knowledge,
  scoreFiles,
  temporalCoupling,
  timeline,
  weatherFor,
} from './metrics.js';

const DAY = 86_400_000;
export const VERSION = '1.0.0';

async function loadSources(root, rev, { maxFiles, includeTests }) {
  const tree = listTree(root, rev)
    .filter((f) => isSource(f.path, f.size, { includeTests }))
    .sort((a, b) => a.path.localeCompare(b.path))
    .slice(0, maxFiles);
  const blobs = await readBlobs(
    root,
    tree.map((f) => f.blob),
  );
  const sources = [];
  for (const f of tree) {
    const buf = blobs.get(f.blob);
    if (!buf || looksBinary(buf)) continue;
    sources.push({ path: f.path, text: buf.toString('utf8') });
  }
  return sources;
}

/**
 * Re-run the model as if it were `horizonDays` ago, then check what actually
 * happened afterwards. This is what lets the report state its own accuracy.
 */
export async function backtest(root, rawCommits, { now, horizonDays = 180, halfLifeDays, ...load }) {
  const cutoff = now - horizonDays * DAY;
  const prior = structuredClone(rawCommits.filter((c) => c.ts <= cutoff));
  const future = rawCommits.filter((c) => c.ts > cutoff && c.ts <= now);
  const futureFixCommits = future.filter((c) => isFixCommit(c.subject));
  if (prior.length < 30) return { skipped: true, reason: `only ${prior.length} commits before the cutoff` };
  if (futureFixCommits.length < 3)
    return { skipped: true, reason: `only ${futureFixCommits.length} bug-fix commits in the last ${horizonDays} days` };

  const rev = commitAt(root, cutoff);
  if (!rev) return { skipped: true, reason: 'no commit before the cutoff' };
  const statics = analyzeSources(await loadSources(root, rev, load));
  followRenames(prior);
  const history = fileHistory(prior, new Set(statics.keys()), { now: cutoff, halfLifeDays });
  const scored = scoreFiles(history, statics);

  // Map paths in later commits back to their names at the cutoff.
  const backToCutoff = new Map();
  const futureFixes = new Map();
  for (const c of [...future].reverse()) {
    const fix = isFixCommit(c.subject);
    for (const f of c.files) {
      if (f.from) backToCutoff.set(f.path, backToCutoff.get(f.from) ?? f.from);
      if (!fix) continue;
      const name = backToCutoff.get(f.path) ?? f.path;
      futureFixes.set(name, (futureFixes.get(name) || 0) + 1);
    }
  }
  return {
    skipped: false,
    cutoff,
    horizonDays,
    fixCommits: futureFixCommits.length,
    ...evaluateForecast(scored, futureFixes),
  };
}

/**
 * Repository-wide weather: the share of recent commits that were bug fixes.
 * Uses the last 90 days, or the last 50 commits if the repo is quiet.
 */
export function recentClimate(commits, now) {
  let recent = commits.filter((c) => now - c.ts <= 90 * DAY);
  if (recent.length < 20) recent = commits.slice(0, 50);
  const fixes = recent.filter((c) => isFixCommit(c.subject)).length;
  const ratio = recent.length ? fixes / recent.length : 0;
  // 40%+ of work being fixes is a storm; under 8% is a sunny day.
  const risk = Math.round(Math.min(1, Math.max(0, (ratio - 0.08) / 0.32)) * 100);
  return {
    commits: recent.length,
    fixes,
    fixRatio: ratio,
    days: recent.length ? Math.round((now - recent[recent.length - 1].ts) / DAY) : 0,
    weather: weatherFor(risk),
  };
}

/**
 * @param {string} repoPath
 * @param {{since?: string, maxFiles?: number, halfLifeDays?: number, backtest?: boolean, horizonDays?: number, onProgress?: (msg: string) => void}} opts
 */
export async function forecast(repoPath, opts = {}) {
  const {
    since,
    maxFiles = 8000,
    halfLifeDays = 180,
    horizonDays,
    includeTests = false,
    onProgress = () => {},
  } = opts;
  const started = Date.now();
  const root = repoRoot(repoPath);
  const head = headInfo(root);
  const now = head.ts; // analyse "as of" the latest commit, so old repos still make sense

  onProgress('Reading git history');
  const rawCommits = unifyAuthors((await readCommits(root, { since })).filter((c) => !isBot(c.author)));
  const commits = followRenames(structuredClone(rawCommits));

  onProgress('Analysing source files');
  const sources = await loadSources(root, 'HEAD', { maxFiles, includeTests });
  const statics = analyzeSources(sources);

  onProgress('Scoring files');
  const history = fileHistory(commits, new Set(statics.keys()), { now, halfLifeDays });
  const scored = scoreFiles(history, statics);
  for (const f of scored) f.reasons = explain(f, scored.length);

  const imports = new Map([...statics].map(([p, s]) => [p, s.imports]));
  const smallRepo = commits.length < 200;
  const coupling = temporalCoupling(commits, new Set(statics.keys()), imports, {
    minShared: smallRepo ? 2 : 4,
  });

  let skill = { skipped: true, reason: 'disabled' };
  if (opts.backtest !== false) {
    // Prefer a 6-month window; widen to a year when there are too few fixes to judge.
    for (const days of horizonDays ? [horizonDays] : [180, 365]) {
      onProgress(`Back-testing the forecast against the last ${days} days`);
      skill = await backtest(root, rawCommits, { now, horizonDays: days, maxFiles, includeTests, halfLifeDays });
      if (!skill.skipped && skill.filesWithFutureFixes >= 5) break;
    }
  }

  const languages = {};
  for (const f of scored) languages[f.language] = (languages[f.language] || 0) + f.loc;
  const weatherCounts = { storm: 0, rain: 0, cloudy: 0, fair: 0, sunny: 0 };
  for (const f of scored) weatherCounts[f.weather] += 1;
  const totalLoc = scored.reduce((s, f) => s + f.loc, 0);
  const stormyLoc = scored.filter((f) => f.risk >= 60).reduce((s, f) => s + f.loc, 0);
  const climate = recentClimate(commits, now);

  return {
    tool: { name: 'repo-forecast', version: VERSION, url: 'https://github.com/JoaoGamaa/repo-forecast' },
    repo: {
      name: path.basename(root).replace(/\.git$/, ''),
      head: head.sha,
      asOf: now,
      firstCommit: rawCommits.length ? rawCommits[rawCommits.length - 1].ts : null,
      since: since ?? null,
    },
    totals: {
      commits: commits.length,
      fixCommits: commits.filter((c) => isFixCommit(c.subject)).length,
      authors: new Set(commits.map((c) => c.author)).size,
      files: scored.length,
      loc: totalLoc,
      stormyLocShare: totalLoc ? stormyLoc / totalLoc : 0,
      languages,
      weatherCounts,
      climate,
    },
    files: scored,
    coupling,
    knowledge: knowledge(scored, commits, { now }),
    timeline: timeline(commits, { now }),
    skill,
    model: { halfLifeDays, includeTests },
    elapsedMs: Date.now() - started,
  };
}
