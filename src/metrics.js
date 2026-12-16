// Pure functions that turn commits + static metrics into a forecast.
// No I/O here, so everything is unit-testable.

const DAY = 86_400_000;

const FIX_RE =
  /\b(fix(e[sd])?|fixing|bug(s|fix)?|hotfix|regression|crash(es|ed)?|broken|repair(ed)?|resolve[sd]? #\d+|closes? #\d+)\b/i;
const NOT_FIX_RE = /\b(typos?|docs?|readme|lint(ing)?|formatting|changelog|comment)\b/i;

/** Does a commit subject describe a bug fix? */
export function isFixCommit(subject) {
  return FIX_RE.test(subject) && !NOT_FIX_RE.test(subject);
}

/** Exponential decay so that recent activity counts more. */
export function decay(ageMs, halfLifeDays) {
  return Math.pow(0.5, Math.max(0, ageMs) / (halfLifeDays * DAY));
}

/**
 * Percentile rank of every value in [0, 1]; ties share their average rank.
 * Zero values are pinned to 0 so "never changed" never looks risky.
 */
export function percentileRanks(values) {
  const n = values.length;
  const order = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const ranks = new Array(n).fill(0);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && order[j + 1][0] === order[i][0]) j++;
    const r = n === 1 ? 1 : (i + j) / 2 / (n - 1);
    for (let k = i; k <= j; k++) ranks[order[k][1]] = order[k][0] === 0 ? 0 : r;
    i = j + 1;
  }
  return ranks;
}

/**
 * Aggregate history per file.
 * @param {object[]} commits newest first, paths already following renames
 * @param {Set<string>} files files to keep (those that exist now)
 */
export function fileHistory(commits, files, { now, halfLifeDays = 180, months = 12 } = {}) {
  const stats = new Map();
  for (const f of files) {
    stats.set(f, {
      revisions: 0,
      weightedRevisions: 0,
      added: 0,
      deleted: 0,
      fixes: 0,
      weightedFixes: 0,
      authors: new Map(),
      firstChange: null,
      lastChange: null,
      monthly: new Array(months).fill(0),
    });
  }
  for (const c of commits) {
    const fix = isFixCommit(c.subject);
    const w = decay(now - c.ts, halfLifeDays);
    const monthIdx = months - 1 - Math.floor((now - c.ts) / (30.44 * DAY));
    for (const f of c.files) {
      const s = stats.get(f.path);
      if (!s) continue;
      s.revisions += 1;
      s.weightedRevisions += w;
      s.added += f.added;
      s.deleted += f.deleted;
      if (fix) {
        s.fixes += 1;
        s.weightedFixes += w;
      }
      const a = s.authors.get(c.author) || { commits: 0, lines: 0 };
      a.commits += 1;
      a.lines += f.added + f.deleted;
      s.authors.set(c.author, a);
      if (s.lastChange === null || c.ts > s.lastChange) s.lastChange = c.ts;
      if (s.firstChange === null || c.ts < s.firstChange) s.firstChange = c.ts;
      if (monthIdx >= 0 && monthIdx < months) s.monthly[monthIdx] += 1;
    }
  }
  return stats;
}

/** Share of a file's work done by its main author (by lines, then commits). */
export function ownership(authors) {
  let total = 0;
  let best = null;
  for (const [name, a] of authors) {
    const weight = a.lines || a.commits;
    total += weight;
    if (!best || weight > best.weight) best = { name, weight };
  }
  if (!best || total === 0) return { mainAuthor: null, share: 0, count: authors.size };
  return { mainAuthor: best.name, share: best.weight / total, count: authors.size };
}

export const WEIGHTS = { hotspot: 0.55, fixes: 0.3, diffusion: 0.15 };

export function weatherFor(risk) {
  if (risk >= 80) return { id: 'storm', icon: '⛈️', label: 'Thunderstorm' };
  if (risk >= 60) return { id: 'rain', icon: '🌧️', label: 'Rain' };
  if (risk >= 40) return { id: 'cloudy', icon: '⛅', label: 'Cloudy' };
  if (risk >= 20) return { id: 'fair', icon: '🌤️', label: 'Fair' };
  return { id: 'sunny', icon: '☀️', label: 'Sunny' };
}

/**
 * Score every file. Returns an array sorted by risk (highest first).
 * @param {Map<string, object>} history from fileHistory
 * @param {Map<string, object>} statics from analyzeSources
 */
export function scoreFiles(history, statics) {
  const paths = [...history.keys()].filter((p) => statics.has(p));
  const revs = paths.map((p) => history.get(p).weightedRevisions);
  const cx = paths.map((p) => statics.get(p).complexity);
  const fx = paths.map((p) => history.get(p).weightedFixes);
  const pRevs = percentileRanks(revs);
  const pCx = percentileRanks(cx);
  const pFx = percentileRanks(fx);
  const rawRevs = paths.map((p) => history.get(p).revisions);
  const pRawRevs = percentileRanks(rawRevs);

  return paths
    .map((p, i) => {
      const h = history.get(p);
      const s = statics.get(p);
      const own = ownership(h.authors);
      const hotspot = Math.sqrt(pRevs[i] * pCx[i]);
      // Many minor contributors and no clear owner correlates with defects
      // (Bird et al., "Don't Touch My Code!", Microsoft Research 2011).
      const diffusion = h.revisions >= 3 && own.count > 1 ? 1 - own.share : 0;
      const raw =
        WEIGHTS.hotspot * hotspot + WEIGHTS.fixes * pFx[i] + WEIGHTS.diffusion * diffusion;
      const risk = Math.round(100 * raw);
      return {
        path: p,
        language: s.language,
        loc: s.loc,
        complexity: s.complexity,
        meanIndent: Number(s.meanIndent.toFixed(2)),
        maxIndent: s.maxIndent,
        imports: s.imports,
        revisions: h.revisions,
        churn: h.added + h.deleted,
        fixes: h.fixes,
        authors: [...h.authors]
          .map(([name, a]) => ({ name, commits: a.commits, lines: a.lines }))
          .sort((a, b) => b.lines - a.lines || b.commits - a.commits),
        mainAuthor: own.mainAuthor,
        ownership: Number(own.share.toFixed(3)),
        lastChange: h.lastChange,
        firstChange: h.firstChange,
        monthly: h.monthly,
        components: {
          hotspot: Number(hotspot.toFixed(3)),
          fixes: Number(pFx[i].toFixed(3)),
          diffusion: Number(diffusion.toFixed(3)),
          churnRank: Number(pRawRevs[i].toFixed(3)),
          complexityRank: Number(pCx[i].toFixed(3)),
        },
        risk,
        weather: weatherFor(risk).id,
      };
    })
    .sort((a, b) => b.risk - a.risk || b.revisions - a.revisions || a.path.localeCompare(b.path));
}

/** Plain-language reasons behind a file's score, for the report. */
export function explain(file, totalFiles) {
  const reasons = [];
  const top = (rank) => `top ${Math.max(1, Math.round((1 - rank) * 100))}%`;
  if (file.components.churnRank >= 0.8 && file.revisions >= 5)
    reasons.push(`Changes a lot: ${file.revisions} commits (${top(file.components.churnRank)} of ${totalFiles} files)`);
  if (file.components.complexityRank >= 0.8 && file.loc >= 50)
    reasons.push(`Complex: ${file.loc} lines, nested up to ${file.maxIndent} levels (${top(file.components.complexityRank)})`);
  if (file.fixes > 0) reasons.push(`${file.fixes} bug-fix commit${file.fixes === 1 ? '' : 's'} touched it`);
  if (file.components.diffusion >= 0.5)
    reasons.push(`${file.authors.length} people edit it and no one owns more than ${Math.round(file.ownership * 100)}%`);
  if (!reasons.length) reasons.push('Stable: little change, little complexity');
  return reasons;
}

/**
 * Temporal coupling: files that keep changing in the same commits.
 * "Hidden" coupling = no import between them, which usually means a shared
 * assumption that the code does not make explicit.
 */
export function temporalCoupling(commits, files, imports, opts = {}) {
  const { maxChangeset = 30, minShared = 3, minDegree = 0.3, limit = 40 } = opts;
  const revs = new Map();
  const pairs = new Map();
  for (const c of commits) {
    const touched = [...new Set(c.files.map((f) => f.path).filter((p) => files.has(p)))].sort();
    for (const p of touched) revs.set(p, (revs.get(p) || 0) + 1);
    if (touched.length < 2 || touched.length > maxChangeset) continue;
    for (let i = 0; i < touched.length; i++) {
      for (let j = i + 1; j < touched.length; j++) {
        const key = `${touched[i]}\u0000${touched[j]}`;
        pairs.set(key, (pairs.get(key) || 0) + 1);
      }
    }
  }
  const linked = (a, b) => (imports.get(a) || []).includes(b) || (imports.get(b) || []).includes(a);
  const dir = (p) => p.slice(0, p.lastIndexOf('/') + 1);
  const out = [];
  for (const [key, shared] of pairs) {
    if (shared < minShared) continue;
    const [a, b] = key.split('\u0000');
    const degree = shared / ((revs.get(a) + revs.get(b)) / 2);
    if (degree < minDegree) continue;
    out.push({
      a,
      b,
      shared,
      degree: Number(degree.toFixed(3)),
      hidden: !linked(a, b),
      sameDir: dir(a) === dir(b),
    });
  }
  // Strength = how often x how tightly; hidden and cross-folder links are the
  // surprising ones, so they get a boost. Test/example pairs are expected.
  const expected = (p) => /(^|\/)(tests?|__tests__|spec|examples?|demos?)\/|\.(test|spec)\.|_test\./.test(p.a + ' ' + p.b);
  const strength = (p) =>
    p.shared * p.degree * (p.hidden ? 1.5 : 1) * (p.sameDir ? 1 : 1.3) * (expected(p) ? 0.3 : 1);
  for (const p of out) p.strength = Number(strength(p).toFixed(2));
  return out.sort((x, y) => y.strength - x.strength).slice(0, limit);
}

/** Minimum number of people who together did more than half of the work. */
export function busFactor(authorWeights) {
  const sorted = [...authorWeights].sort((a, b) => b - a);
  const total = sorted.reduce((s, x) => s + x, 0);
  if (!total) return 0;
  let acc = 0;
  for (let i = 0; i < sorted.length; i++) {
    acc += sorted[i];
    if (acc > total / 2) return i + 1;
  }
  return sorted.length;
}

/**
 * Knowledge map: bus factor per top-level folder and "knowledge islands",
 * files that only one person really knows, flagged if that person is gone.
 */
export function knowledge(scored, commits, { now, inactiveDays = 180 } = {}) {
  const lastSeen = new Map();
  const authorCommits = new Map();
  for (const c of commits) {
    if (!lastSeen.has(c.author) || c.ts > lastSeen.get(c.author)) lastSeen.set(c.author, c.ts);
    authorCommits.set(c.author, (authorCommits.get(c.author) || 0) + 1);
  }
  const isGone = (name) => name && now - (lastSeen.get(name) || 0) > inactiveDays * DAY;

  const folders = new Map();
  for (const f of scored) {
    const top = f.path.includes('/') ? f.path.split('/')[0] + '/' : '(root)';
    const entry = folders.get(top) || { folder: top, files: 0, loc: 0, authors: new Map() };
    entry.files += 1;
    entry.loc += f.loc;
    for (const a of f.authors) entry.authors.set(a.name, (entry.authors.get(a.name) || 0) + a.lines);
    folders.set(top, entry);
  }
  const folderList = [...folders.values()]
    .map((e) => {
      const ranked = [...e.authors].sort((a, b) => b[1] - a[1]);
      return {
        folder: e.folder,
        files: e.files,
        loc: e.loc,
        busFactor: busFactor(ranked.map(([, w]) => w)),
        topAuthors: ranked.slice(0, 3).map(([name]) => ({ name, gone: isGone(name) })),
      };
    })
    .sort((a, b) => b.loc - a.loc);

  const islands = scored
    .filter((f) => f.mainAuthor && f.ownership >= 0.8 && f.loc >= 40 && f.revisions >= 2)
    .map((f) => ({
      path: f.path,
      loc: f.loc,
      owner: f.mainAuthor,
      share: f.ownership,
      ownerGone: isGone(f.mainAuthor),
      risk: f.risk,
    }))
    .sort((a, b) => Number(b.ownerGone) - Number(a.ownerGone) || b.loc - a.loc)
    .slice(0, 25);

  const people = [...authorCommits]
    .map(([name, n]) => ({
      name,
      commits: n,
      lastSeen: lastSeen.get(name),
      active: !isGone(name),
    }))
    .sort((a, b) => b.commits - a.commits)
    .slice(0, 15);

  return {
    busFactor: busFactor([...authorCommits.values()]),
    folders: folderList,
    islands,
    people,
  };
}

/** Weekly commit and bug-fix counts for the activity timeline. */
export function timeline(commits, { now, weeks = 52 } = {}) {
  const WEEK = 7 * DAY;
  const all = new Array(weeks).fill(0);
  const fixes = new Array(weeks).fill(0);
  for (const c of commits) {
    const idx = weeks - 1 - Math.floor((now - c.ts) / WEEK);
    if (idx < 0 || idx >= weeks) continue;
    all[idx] += 1;
    if (isFixCommit(c.subject)) fixes[idx] += 1;
  }
  return { weeks, commits: all, fixes };
}

/**
 * Area under the ROC curve: probability that a random positive file is
 * ranked above a random negative one. 0.5 = coin flip.
 */
export function auc(scores, labels) {
  const pos = labels.filter(Boolean).length;
  const neg = labels.length - pos;
  if (!pos || !neg) return null;
  const ranks = percentileRanksWithZeros(scores);
  let sum = 0;
  for (let i = 0; i < labels.length; i++) if (labels[i]) sum += ranks[i];
  return (sum - (pos * (pos + 1)) / 2) / (pos * neg);
}

// 1-based average ranks, ties averaged (Mann–Whitney U).
function percentileRanksWithZeros(values) {
  const order = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const ranks = new Array(values.length);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[order[k][1]] = r;
    i = j + 1;
  }
  return ranks;
}

/**
 * How well a ranking predicts future bug fixes.
 * @param {{risk: number, loc: number, path: string}[]} scored
 * @param {Map<string, number>} futureFixes path -> fix commits after cutoff
 */
export function evaluateForecast(scored, futureFixes) {
  const n = scored.length;
  const labels = scored.map((f) => (futureFixes.get(f.path) || 0) > 0);
  const positives = labels.filter(Boolean).length;
  const totalFixTouches = scored.reduce((s, f) => s + (futureFixes.get(f.path) || 0), 0);
  const byRisk = [...scored].sort((a, b) => b.risk - a.risk);
  const topK = Math.max(5, Math.min(20, Math.round(n * 0.05)));
  const top = byRisk.slice(0, topK);
  const hits = top.filter((f) => (futureFixes.get(f.path) || 0) > 0).length;
  const fifth = byRisk.slice(0, Math.max(1, Math.round(n * 0.2)));
  const captured = fifth.reduce((s, f) => s + (futureFixes.get(f.path) || 0), 0);
  const baseRate = n ? positives / n : 0;
  const precision = topK ? hits / Math.min(topK, n) : 0;
  return {
    files: n,
    filesWithFutureFixes: positives,
    baseRate,
    topK: Math.min(topK, n),
    hits,
    precision,
    lift: baseRate ? precision / baseRate : null,
    top20Capture: totalFixTouches ? captured / totalFixTouches : null,
    auc: auc(
      scored.map((f) => f.risk),
      labels,
    ),
    aucSizeOnly: auc(
      scored.map((f) => f.loc),
      labels,
    ),
    topFiles: top.map((f) => ({ path: f.path, risk: f.risk, futureFixes: futureFixes.get(f.path) || 0 })),
  };
}
