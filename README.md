# 🌦️ Repo Forecast

**A weather forecast for your codebase.** Repo Forecast reads a project's git history and predicts which files are most likely to need a bug fix next. Then it rewinds time and checks how good that prediction would have been.

```bash
npx github:JoaoGamaa/repo-forecast https://github.com/vuejs/core --open
```

One command, zero dependencies, and you get one self-contained HTML report that works offline.

**[Live example report for vuejs/core →](https://joaogamaa.github.io/repo-forecast/)** · [Flask](https://joaogamaa.github.io/repo-forecast/flask.html) · [Express](https://joaogamaa.github.io/repo-forecast/express.html)

![Report header: "Thunderstorm in vue-core", with storm cells and key numbers](docs/images/hero.jpg)

## Why

Every team has a few files where bugs keep coming back. Everyone "kind of knows" which ones they are, but nobody can show it. Code review time, refactoring budget and test effort get spread evenly, when most of the risk is concentrated in a handful of places.

Research on defect prediction has shown for years that **change history predicts bugs better than the code itself does**: files that are complex *and* change often (hotspots), that already needed fixes, and that many people touch without a clear owner are where the next bugs show up. Repo Forecast turns that research into a tool anyone can run in seconds, and it **proves its own accuracy on your repository** instead of asking you to trust it.

## What you get

| Section | What it tells you |
|---|---|
| **Today's weather** | How much of the recent work was bug fixing, from ☀️ Sunny to ⛈️ Thunderstorm. |
| **Weather map** | A zoomable treemap of every source file, sized by lines of code and coloured by storm risk, change rate, complexity or single ownership. |
| **Storm warnings** | The riskiest files, each with plain-language reasons ("Changes a lot: 125 commits, top 4%") and a 12-month activity sparkline. |
| **Forecast accuracy** | A back-test: the model is re-run as of 6 months ago and scored against the bug fixes that really happened afterwards. |
| **Hidden fronts** | Files that keep changing in the same commits **without importing each other**: coupling that lives only in someone's head. |
| **Knowledge** | Bus factor per folder and "knowledge islands": files one person wrote almost alone, flagged if that person has gone quiet. |
| **Activity** | Commits and bug fixes per week over the last year. |
| **All files** | A sortable, searchable table: the accessible view of the whole map. |

Click any file for a detail panel with its score breakdown, authors, monthly activity, coupled files and imports.

![Weather map treemap of vuejs/core](docs/images/map.jpg)

## Does it actually work?

Every report runs a back-test. We rewind the repository to a cutoff date, analyse only the code and history that existed then, and compare the predicted ranking with the bug-fix commits that landed afterwards.

| Repository | Files | Window | Top files that got a fix | Lift vs. average file | Fix work in riskiest 20% | AUC (ours) | AUC (file size only) |
|---|---:|---:|---:|---:|---:|---:|---:|
| vuejs/core | 332 | 180 days | **15 / 17** | 3.4× | 74% | **0.88** | 0.82 |
| expressjs/express | 58 | 365 days | 2 / 5 | 7.9× | 80% | **0.91** | 0.85 |
| pallets/flask | 49 | 365 days | 2 / 5 | 6.5× | 100% | **0.97** | 0.94 |

*AUC is the chance that a file which later got a bug fix was ranked above one that didn't (0.5 = coin flip, 1 = perfect). "File size only" is the classic naive baseline: bigger files have more bugs. Repo Forecast beats it on all three. Express and Flask are mature and get few fixes now, so their samples are small; the report shows hit counts next to the lift for that reason.*

![Back-test section of the report](docs/images/skill.jpg)

## How it works

```
git log --numstat ─┐
                   ├─► per-file history ─┐
git cat-file ──────┤                     ├─► risk score ─► HTML report
  (code at HEAD)   └─► static metrics ───┘        ▲
                                                  │
        same pipeline, as of 6 months ago ─► back-test
```

1. **History mining.** One streamed `git log --numstat -M` pass. Renames are followed, so a file keeps its history after `git mv`. Author aliases are merged (case, shared e-mail), and bot accounts like Dependabot are ignored.
2. **Static analysis, language-agnostic.** File contents are read in one `git cat-file --batch` process (no checkout needed, so it works on bare clones). Complexity is measured as **indentation complexity**: the sum of logical indentation levels, a proxy that tracks cyclomatic complexity in any language. Imports are resolved for JavaScript/TypeScript and Python to tell real dependencies apart from hidden coupling.
3. **Scoring.** Every signal is turned into a percentile rank inside the repository, so scores mean the same thing in a 50-file library and a 5,000-file monorepo:

   ```
   hotspot   = √(change-rank × complexity-rank)        change is time-decayed, half-life 180 days
   risk      = 0.55 × hotspot + 0.30 × fix-history-rank + 0.15 × (1 − ownership)
   ```

   Ownership is the share of the file's changed lines written by its main author. Low ownership is a known defect predictor (Bird et al., *Don't Touch My Code!*, Microsoft Research 2011). Bug-fix commits are detected from commit messages (`fix`, `bug`, `hotfix`, `closes #12`, conventional `fix(scope):`…) while ignoring typo and docs fixes.
4. **Temporal coupling.** Pairs of files that change in the same commit (ignoring sweeping commits over 30 files) with a coupling degree of at least 30%. A pair is "hidden" when neither file imports the other.
5. **Back-test.** The whole pipeline runs again on the tree and history as of the cutoff. Paths renamed after the cutoff are mapped back to their old names. Results: precision of the top-K, lift, share of later fix work captured by the riskiest 20%, and AUC compared with a size-only baseline.
6. **Report.** Data, CSS and a vanilla JS app are inlined into one HTML file. The treemap is a hand-written squarified layout in SVG. Light and dark themes, keyboard-closable panels, tooltips on every mark, and a full table view.

## Usage

Requires Node.js 18.17+ and git.

```bash
# run without installing
npx github:JoaoGamaa/repo-forecast            # the repo you're in
npx github:JoaoGamaa/repo-forecast ../my-app --open
npx github:JoaoGamaa/repo-forecast https://github.com/expressjs/express

# or clone it
git clone https://github.com/JoaoGamaa/repo-forecast && cd repo-forecast
node bin/repo-forecast.js /path/to/any/repo --open
```

| Option | Description |
|---|---|
| `-o, --out <file>` | HTML report path (default `repo-forecast.html`) |
| `--json <file>` | Also write the raw data as JSON, for CI or your own dashboards |
| `--since <date>` | Only use history after this date, e.g. `"2 years ago"` |
| `--horizon <days>` | Back-test window (default 180, widened to 365 when there are too few fixes) |
| `--include-tests` | Score test files too (excluded by default) |
| `--no-backtest` | Skip the accuracy back-test |
| `--top <n>` | Storm warnings printed in the terminal (default 5) |
| `--open` | Open the report when done |
| `-q, --quiet` | Only print errors |

Performance: vuejs/core (6,200 commits, 330 source files) takes about 4 seconds including the back-test.

## Development

```bash
npm test      # 25 tests: parsers, metrics, end-to-end on generated git repos, CLI
```

```
bin/repo-forecast.js    CLI: arguments, cloning URLs, terminal summary
src/git.js              streaming git log parser, renames, author merging, blob reader
src/analyze.js          language detection, indentation complexity, import resolution
src/metrics.js          scoring, coupling, ownership, timeline, AUC/back-test maths (pure)
src/forecast.js         orchestration and back-test
src/report.js           inlines everything into one HTML file
src/client/             report template, styles and app (no frameworks)
```

## Limits, honestly

- Bug fixes are found from commit messages. Teams that write "update stuff" for every commit will get weaker forecasts (the back-test will show it).
- Risk is relative to the rest of the repository: a "storm" is a file riskier than its neighbours, not an absolute bug count.
- Indentation complexity is a proxy. It is robust across languages but blind to things like long boolean expressions on one line.

## What's next

- A GitHub Action that comments on pull requests touching storm files ("this PR edits a ⛈️ file: consider an extra reviewer").
- Trend mode: compare two forecasts to see whether refactoring actually cleared the weather.
- Learn weights per repository from the back-test instead of using fixed ones.
- Link bug-fix commits to issue trackers for more precise labels.

## License

MIT
